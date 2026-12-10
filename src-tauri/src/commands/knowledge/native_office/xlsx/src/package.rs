use std::io::{Read, Seek};

use quick_xml::{events::Event, Reader};
use roxmltree::{Document, Node};
use zip::ZipArchive;

use crate::{address, invalid, Result, SheetInfo, MAX_COLUMN, MAX_ROW, XML_LIMIT};

const PACKAGE_REL_NS: &str = "http://schemas.openxmlformats.org/package/2006/relationships";
const SPREADSHEET_NS: &str = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const OFFICE_REL_NS: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const MAX_METADATA_XML: u64 = 16 * 1024 * 1024;
const MIN_COMPRESSED_RATIO_FLOOR: u64 = 1024 * 1024;

#[derive(Debug)]
pub(super) struct Metadata {
    pub sheets: Vec<SheetInfo>,
    pub shared: Option<String>,
    pub active: usize,
    pub signed: bool,
}

struct Relationship {
    kind: String,
    target: String,
    external: bool,
}

fn xml_bytes<R: Read + Seek>(archive: &mut ZipArchive<R>, name: &str) -> Result<Vec<u8>> {
    let entry = archive.by_name(name)?;
    let size = entry.size();
    let compressed = entry.compressed_size();
    if size > MAX_METADATA_XML
        || size
            > compressed
                .saturating_mul(512)
                .max(MIN_COMPRESSED_RATIO_FLOOR)
    {
        return Err(invalid(format!(
            "Office 元数据部件超过安全展开限制：{name}"
        )));
    }
    let mut output = Vec::with_capacity(size as usize);
    entry.take(MAX_METADATA_XML + 1).read_to_end(&mut output)?;
    if output.len() as u64 != size || output.len() as u64 > MAX_METADATA_XML {
        return Err(invalid(format!("Office 元数据部件长度不一致：{name}")));
    }
    Ok(output)
}

fn parse_xml<'a>(bytes: &'a [u8], label: &str) -> Result<Document<'a>> {
    let text = std::str::from_utf8(bytes)
        .map_err(|_| invalid(format!("Office XML 不是 UTF-8：{label}")))?;
    if text.contains("<!DOCTYPE") || text.contains("<!ENTITY") {
        return Err(invalid(format!(
            "Office XML 不允许 DTD 或自定义实体：{label}"
        )));
    }
    Document::parse(text).map_err(|error| invalid(format!("Office XML 无效（{label}）：{error}")))
}

fn child<'a, 'input>(
    node: Node<'a, 'input>,
    namespace: &str,
    name: &str,
) -> Option<Node<'a, 'input>> {
    node.children().find(|item| {
        item.is_element()
            && item.tag_name().namespace() == Some(namespace)
            && item.tag_name().name() == name
    })
}

fn resolve_target(source: &str, target: &str) -> Result<String> {
    if target.is_empty()
        || target.contains(['\\', '\0', '%', '?', '#', ':'])
        || target.starts_with("//")
    {
        return Err(invalid("Office 包关系目标不是受支持的本地部件"));
    }
    let mut parts: Vec<&str> = if target.starts_with('/') {
        Vec::new()
    } else {
        source.split('/').filter(|part| !part.is_empty()).collect()
    };
    if !target.starts_with('/') {
        parts.pop();
    }
    for part in target.trim_start_matches('/').split('/') {
        match part {
            "" | "." => return Err(invalid("Office 包关系含空路径段或点段")),
            ".." => {
                if parts.pop().is_none() {
                    return Err(invalid("Office 包关系越过包根目录"));
                }
            }
            value => parts.push(value),
        }
    }
    if parts.is_empty() {
        return Err(invalid("Office 包关系目标为空"));
    }
    Ok(parts.join("/"))
}

fn relationship_part(source: &str) -> String {
    let slash = source.rfind('/').map_or(0, |index| index + 1);
    format!("{}_rels/{}.rels", &source[..slash], &source[slash..])
}

fn relationship_source(part: &str) -> Result<String> {
    let (directory, name) = part
        .rsplit_once("_rels/")
        .ok_or_else(|| invalid("Office 关系部件路径无效"))?;
    let name = name
        .strip_suffix(".rels")
        .ok_or_else(|| invalid("Office 关系部件扩展名无效"))?;
    if name.is_empty() || name.contains('/') {
        return Err(invalid("Office 关系部件路径无效"));
    }
    Ok(format!("{directory}{name}"))
}

fn relationships(
    bytes: &[u8],
    label: &str,
    source: &str,
) -> Result<std::collections::HashMap<String, Relationship>> {
    let document = parse_xml(bytes, label)?;
    let root = document.root_element();
    if root.tag_name().namespace() != Some(PACKAGE_REL_NS)
        || root.tag_name().name() != "Relationships"
    {
        return Err(invalid(format!("Office 关系部件根节点无效：{label}")));
    }
    let mut output = std::collections::HashMap::new();
    for node in root.children().filter(|node| node.is_element()) {
        if node.tag_name().namespace() != Some(PACKAGE_REL_NS)
            || node.tag_name().name() != "Relationship"
        {
            return Err(invalid(format!("Office 关系部件含未知元素：{label}")));
        }
        let id = node
            .attribute("Id")
            .filter(|value| !value.is_empty())
            .ok_or_else(|| invalid("Office 关系缺少 Id"))?;
        let kind = node
            .attribute("Type")
            .filter(|value| !value.is_empty())
            .ok_or_else(|| invalid("Office 关系缺少 Type"))?;
        let target = node
            .attribute("Target")
            .ok_or_else(|| invalid("Office 关系缺少 Target"))?;
        let external = node
            .attribute("TargetMode")
            .is_some_and(|mode| mode.eq_ignore_ascii_case("External"));
        let resolved = if external {
            String::new()
        } else {
            resolve_target(source, target)?
        };
        if output
            .insert(
                id.to_owned(),
                Relationship {
                    kind: kind.to_owned(),
                    target: resolved,
                    external,
                },
            )
            .is_some()
        {
            return Err(invalid("Office 关系 Id 重复"));
        }
    }
    Ok(output)
}

fn cell_reference(value: &str) -> Result<(u32, u32)> {
    let normalized = value.replace('$', "");
    address(&normalized)
}

fn dimension(value: &str) -> Result<(u32, u32)> {
    let mut endpoints = value.split(':');
    let first = cell_reference(endpoints.next().unwrap_or_default())?;
    let last = match endpoints.next() {
        Some(value) => cell_reference(value)?,
        None => first,
    };
    if endpoints.next().is_some() || first.0 > last.0 || first.1 > last.1 {
        return Err(invalid("工作表维度范围无效"));
    }
    Ok((last.0, last.1))
}

fn local_name(name: &[u8]) -> &[u8] {
    name.rsplit(|byte| *byte == b':').next().unwrap_or(name)
}

fn xml_attribute<R: Read>(
    element: &quick_xml::events::BytesStart<'_>,
    key: &[u8],
    reader: &Reader<R>,
) -> Result<Option<String>> {
    for item in element.attributes().with_checks(true) {
        let item = item.map_err(|error| invalid(format!("工作表 XML 属性无效：{error}")))?;
        if local_name(item.key.as_ref()) == key {
            return item
                .decode_and_unescape_value(reader.decoder())
                .map(|value| Some(value.into_owned()))
                .map_err(|error| invalid(format!("工作表 XML 属性值无效：{error}")));
        }
    }
    Ok(None)
}

struct SheetExtent {
    rows: u32,
    columns: u32,
    dimension_known: bool,
}

fn worksheet_extent<R: Read + Seek>(
    archive: &mut ZipArchive<R>,
    name: &str,
) -> Result<SheetExtent> {
    let entry = archive.by_name(name)?;
    if entry.size() > XML_LIMIT
        || entry.size()
            > entry
                .compressed_size()
                .saturating_mul(512)
                .max(MIN_COMPRESSED_RATIO_FLOOR)
    {
        return Err(invalid(format!("工作表 XML 超过安全展开限制：{name}")));
    }
    let mut reader = Reader::from_reader(std::io::BufReader::new(entry.take(XML_LIMIT + 1)));
    reader.config_mut().trim_text(true);
    let mut rows = 0;
    let mut columns = 0;
    let mut dimension_known = false;
    let mut buffer = Vec::new();
    loop {
        let event = reader
            .read_event_into(&mut buffer)
            .map_err(|error| invalid(format!("工作表 XML 无效（{name}）：{error}")))?;
        if reader.buffer_position() > XML_LIMIT {
            return Err(invalid(format!("工作表 XML 超过安全读取上限：{name}")));
        }
        match event {
            Event::Start(element) | Event::Empty(element) => {
                match local_name(element.name().as_ref()) {
                    b"dimension" => {
                        if dimension_known {
                            return Err(invalid("工作表含重复 dimension 元素"));
                        }
                        let value = xml_attribute(&element, b"ref", &reader)?
                            .ok_or_else(|| invalid("工作表 dimension 缺少 ref"))?;
                        (rows, columns) = dimension(&value)?;
                        dimension_known = true;
                        return Ok(SheetExtent {
                            rows,
                            columns,
                            dimension_known,
                        });
                    }
                    b"c" if !dimension_known => {
                        if let Some(reference) = xml_attribute(&element, b"r", &reader)? {
                            let (row, column) = cell_reference(&reference)?;
                            rows = rows.max(row);
                            columns = columns.max(column);
                        }
                    }
                    _ => (),
                }
            }
            Event::DocType(_) => return Err(invalid("工作表 XML 不允许 DocType")),
            Event::Eof => break,
            _ => (),
        }
        buffer.clear();
    }
    if rows == 0 || columns == 0 {
        rows = rows.max(1);
        columns = columns.max(1);
        dimension_known = false;
    }
    if rows > MAX_ROW || columns > MAX_COLUMN {
        return Err(invalid("工作表维度超过 Excel 允许范围"));
    }
    Ok(SheetExtent {
        rows,
        columns,
        dimension_known,
    })
}

fn validate_relationship_parts<R: Read + Seek>(archive: &mut ZipArchive<R>) -> Result<()> {
    let mut paths = Vec::new();
    for index in 0..archive.len() {
        let name = archive.by_index(index)?.name().to_owned();
        if name.ends_with(".rels") {
            paths.push(name);
        }
    }
    for path in paths {
        let source = if path == "_rels/.rels" {
            String::new()
        } else {
            relationship_source(&path)?
        };
        let bytes = xml_bytes(archive, &path)?;
        for relation in relationships(&bytes, &path, &source)?.values() {
            if relation.external {
                continue;
            }
            if archive.by_name(&relation.target).is_err() {
                return Err(invalid(format!(
                    "Office 包关系目标部件不存在：{} -> {}",
                    path, relation.target
                )));
            }
        }
    }
    Ok(())
}

pub(super) fn metadata<R: Read + Seek>(archive: &mut ZipArchive<R>) -> Result<Metadata> {
    let content_types = xml_bytes(archive, "[Content_Types].xml")?;
    let content_types = std::str::from_utf8(&content_types)
        .map_err(|_| invalid("Office 内容类型表不是 UTF-8"))?;
    if content_types.contains("<!DOCTYPE") || content_types.contains("<!ENTITY") {
        return Err(invalid("Office 内容类型表不允许 DTD 或自定义实体"));
    }
    if content_types.contains("macroEnabled")
        || content_types.contains("vbaProject")
        || content_types.contains("activeX")
    {
        return Err(invalid("内置 Excel 不支持宏或活动组件"));
    }
    let mut names = Vec::new();
    for index in 0..archive.len() {
        names.push(archive.by_index(index)?.name().to_owned());
    }
    if names.iter().any(|name| {
        name.starts_with('/')
            || name.contains('\\')
            || name.split('/').any(|part| part == "..")
            || name.contains('\0')
    }) {
        return Err(invalid("Office 包含非法部件路径"));
    }
    let signed = names
        .iter()
        .any(|name| name.to_ascii_lowercase().starts_with("_xmlsignatures/"));
    validate_relationship_parts(archive)?;
    let root_rels = xml_bytes(archive, "_rels/.rels")?;
    let root_relationships = relationships(&root_rels, "_rels/.rels", "")?;
    let mut workbook_relations = root_relationships
        .values()
        .filter(|rel| rel.kind.ends_with("/officeDocument"));
    let workbook_rel = workbook_relations
        .next()
        .ok_or_else(|| invalid("Excel 包缺少 officeDocument 关系"))?;
    if workbook_relations.next().is_some() {
        return Err(invalid("Excel 包含多个 officeDocument 关系"));
    }
    let workbook_path = workbook_rel.target.clone();
    let workbook_xml = xml_bytes(archive, &workbook_path)?;
    let workbook = parse_xml(&workbook_xml, &workbook_path)?;
    let workbook_root = workbook.root_element();
    if workbook_root.tag_name().namespace() != Some(SPREADSHEET_NS)
        || workbook_root.tag_name().name() != "workbook"
    {
        return Err(invalid("Excel 工作簿根节点无效"));
    }
    let rel_path = relationship_part(&workbook_path);
    let rels_xml = xml_bytes(archive, &rel_path)?;
    let rels = relationships(&rels_xml, &rel_path, &workbook_path)?;
    let sheet_container = child(workbook_root, SPREADSHEET_NS, "sheets")
        .ok_or_else(|| invalid("Excel 工作簿缺少工作表目录"))?;
    let mut sheets = Vec::new();
    let mut seen_names = std::collections::HashSet::new();
    let mut seen_sheet_ids = std::collections::HashSet::new();
    let mut seen_targets = std::collections::HashSet::new();
    for sheet in sheet_container.children().filter(|node| node.is_element()) {
        if sheet.tag_name().namespace() != Some(SPREADSHEET_NS)
            || sheet.tag_name().name() != "sheet"
        {
            return Err(invalid("Excel 工作表目录含未知元素"));
        }
        let name = sheet
            .attribute("name")
            .filter(|value| !value.is_empty())
            .ok_or_else(|| invalid("Excel 工作表名称缺失"))?
            .to_owned();
        if !seen_names.insert(name.to_lowercase()) {
            return Err(invalid("Excel 工作表名称重复"));
        }
        let sheet_id = sheet
            .attribute("sheetId")
            .ok_or_else(|| invalid("Excel 工作表 sheetId 缺失"))?
            .parse::<u32>()
            .ok()
            .filter(|value| *value > 0)
            .ok_or_else(|| invalid("Excel 工作表 sheetId 无效"))?;
        if !seen_sheet_ids.insert(sheet_id) {
            return Err(invalid("Excel 工作表 sheetId 重复"));
        }
        let hidden = match sheet.attribute("state") {
            None | Some("visible") => false,
            Some("hidden" | "veryHidden") => true,
            Some(_) => return Err(invalid("Excel 工作表 state 无效")),
        };
        let id = sheet
            .attribute((OFFICE_REL_NS, "id"))
            .ok_or_else(|| invalid("Excel 工作表关系 id 缺失"))?;
        let relation = rels
            .get(id)
            .ok_or_else(|| invalid("Excel 工作表关系不存在"))?;
        if relation.external || !relation.kind.ends_with("/worksheet") {
            return Err(invalid("Excel 工作表关系类型无效"));
        }
        if !seen_targets.insert(relation.target.clone()) {
            return Err(invalid("Excel 工作表重复引用同一部件"));
        }
        let extent = worksheet_extent(archive, &relation.target)?;
        sheets.push(SheetInfo {
            name,
            row_count: extent.rows,
            column_count: extent.columns,
            dimension_known: extent.dimension_known,
            hidden,
            part: relation.target.clone(),
        });
    }
    if sheets.is_empty() {
        return Err(invalid("Excel 工作簿没有工作表"));
    }

    let mut shared_relations = rels
        .values()
        .filter(|rel| rel.kind.ends_with("/sharedStrings"));
    let shared = match shared_relations.next() {
        Some(rel) if !rel.external => Some(rel.target.clone()),
        Some(_) => return Err(invalid("Excel 共享字符串关系不能指向外部")),
        None => None,
    };
    if shared_relations.next().is_some() {
        return Err(invalid("Excel 包含多个 sharedStrings 关系"));
    }
    let active = child(workbook_root, SPREADSHEET_NS, "bookViews")
        .and_then(|views| child(views, SPREADSHEET_NS, "workbookView"))
        .and_then(|view| view.attribute("activeTab"))
        .map(|value| {
            value
                .parse::<usize>()
                .map_err(|_| invalid("Excel 当前工作表索引无效"))
        })
        .transpose()?
        .unwrap_or(0);
    if active >= sheets.len() {
        return Err(invalid("Excel 当前工作表索引超出范围"));
    }
    Ok(Metadata {
        sheets,
        shared,
        active,
        signed,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;
    use zip::{write::SimpleFileOptions, ZipWriter};

    fn fixture(
        root_target: &str,
        workbook: &str,
        rels: &str,
        sheets: &[(&str, &str)],
    ) -> ZipArchive<Cursor<Vec<u8>>> {
        let cursor = Cursor::new(Vec::new());
        let mut writer = ZipWriter::new(cursor);
        let options = SimpleFileOptions::default();
        for (name, value) in [
            (
                "[Content_Types].xml",
                "<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default Extension=\"xml\" ContentType=\"application/xml\"/><Override PartName=\"/xl/workbook.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml\"/></Types>".to_owned(),
            ),
            ("_rels/.rels", format!("<Relationships xmlns=\"{PACKAGE_REL_NS}\"><Relationship Id=\"root\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"{root_target}\"/></Relationships>")),
            ("xl/workbook.xml", workbook.to_owned()),
            ("xl/_rels/workbook.xml.rels", rels.to_owned()),
        ] {
            writer.start_file(name, options).unwrap();
            std::io::Write::write_all(&mut writer, value.as_bytes()).unwrap();
        }
        for (name, value) in sheets {
            writer.start_file(*name, options).unwrap();
            std::io::Write::write_all(&mut writer, value.as_bytes()).unwrap();
        }
        ZipArchive::new(writer.finish().unwrap()).unwrap()
    }

    #[test]
    fn resolves_relationship_order_and_sheet_state() {
        let workbook = format!("<workbook xmlns=\"{SPREADSHEET_NS}\" xmlns:r=\"{OFFICE_REL_NS}\"><bookViews><workbookView activeTab=\"0\"/></bookViews><sheets><sheet name=\"Hidden\" sheetId=\"1\" state=\"veryHidden\" r:id=\"s1\"/><sheet name=\"Visible\" sheetId=\"2\" r:id=\"s2\"/></sheets></workbook>");
        let rels = format!("<Relationships xmlns=\"{PACKAGE_REL_NS}\"><Relationship Id=\"s2\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet\" Target=\"worksheets/sheet2.xml\"/><Relationship Id=\"s1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet\" Target=\"worksheets/sheet1.xml\"/><Relationship Id=\"shared\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings\" Target=\"sharedStrings.xml\"/></Relationships>");
        let sheet1 = format!("<worksheet xmlns=\"{SPREADSHEET_NS}\"><dimension ref=\"A1:B2\"/><sheetData/></worksheet>");
        let sheet2 = format!("<worksheet xmlns=\"{SPREADSHEET_NS}\"><dimension ref=\"$A$1:$D$1048576\"/><sheetData><row r=\"1\"><c r=\"A1\"/></row></sheetData></worksheet>");
        let mut archive = fixture(
            "xl/workbook.xml",
            &workbook,
            &rels,
            &[
                ("xl/worksheets/sheet1.xml", &sheet1),
                ("xl/worksheets/sheet2.xml", &sheet2),
                ("xl/sharedStrings.xml", "<sst/>"),
                (
                    "xl/worksheets/_rels/sheet1.xml.rels",
                    &format!("<Relationships xmlns=\"{PACKAGE_REL_NS}\"/>"),
                ),
            ],
        );
        let metadata = metadata(&mut archive).unwrap();
        assert_eq!(metadata.active, 0);
        assert_eq!(
            metadata
                .sheets
                .iter()
                .map(|sheet| sheet.name.as_str())
                .collect::<Vec<_>>(),
            ["Hidden", "Visible"]
        );
        assert!(metadata.sheets[0].hidden);
        assert_eq!(
            (
                metadata.sheets[1].row_count,
                metadata.sheets[1].column_count
            ),
            (MAX_ROW, 4)
        );
        assert!(metadata.sheets[1].dimension_known);
        assert_eq!(metadata.shared.as_deref(), Some("xl/sharedStrings.xml"));
    }

    #[test]
    fn rejects_duplicate_relationships_and_path_escape() {
        let duplicated = format!("<Relationships xmlns=\"{PACKAGE_REL_NS}\"><Relationship Id=\"x\" Type=\"worksheet\" Target=\"worksheets/sheet1.xml\"/><Relationship Id=\"x\" Type=\"worksheet\" Target=\"worksheets/sheet2.xml\"/></Relationships>");
        assert!(relationships(duplicated.as_bytes(), "test", "xl/workbook.xml").is_err());
        assert!(resolve_target("", "../../outside.xml").is_err());
        assert!(resolve_target("xl/workbook.xml", "worksheets/%2e%2e/evil.xml").is_err());
    }

    #[test]
    fn parses_dimensions_without_blocking_protected_sheet_reading() {
        let workbook = format!("<workbook xmlns=\"{SPREADSHEET_NS}\" xmlns:r=\"{OFFICE_REL_NS}\"><sheets><sheet name=\"Data\" sheetId=\"1\" r:id=\"s1\"/></sheets></workbook>");
        let rels = format!("<Relationships xmlns=\"{PACKAGE_REL_NS}\"><Relationship Id=\"s1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet\" Target=\"worksheets/sheet1.xml\"/></Relationships>");
        let sheet = format!("<worksheet xmlns=\"{SPREADSHEET_NS}\"><dimension ref=\"A1:C9\"/><sheetData/><sheetProtection sheet=\"1\"/></worksheet>");
        let mut archive = fixture(
            "xl/workbook.xml",
            &workbook,
            &rels,
            &[("xl/worksheets/sheet1.xml", &sheet)],
        );
        let metadata = metadata(&mut archive).unwrap();
        assert_eq!(metadata.sheets[0].name, "Data");
        assert_eq!(
            (
                metadata.sheets[0].row_count,
                metadata.sheets[0].column_count
            ),
            (9, 3)
        );
        assert_eq!(
            dimension("$A$1:$XFD$1048576").unwrap(),
            (MAX_ROW, MAX_COLUMN)
        );
    }

    #[test]
    fn keeps_external_hyperlinks_but_rejects_external_workbook_parts() {
        let xml = format!("<Relationships xmlns=\"{PACKAGE_REL_NS}\"><Relationship Id=\"x\" Type=\"worksheet\" Target=\"https://example.invalid/sheet.xml\" TargetMode=\"External\"/></Relationships>");
        let parsed = relationships(xml.as_bytes(), "test", "xl/workbook.xml").unwrap();
        assert!(parsed["x"].external);
        assert!(parsed["x"].target.is_empty());
    }

    #[test]
    fn preserves_external_hyperlinks_in_nested_relationship_parts() {
        let workbook = format!("<workbook xmlns=\"{SPREADSHEET_NS}\" xmlns:r=\"{OFFICE_REL_NS}\"><sheets><sheet name=\"Data\" sheetId=\"1\" r:id=\"s1\"/></sheets></workbook>");
        let rels = format!("<Relationships xmlns=\"{PACKAGE_REL_NS}\"><Relationship Id=\"s1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet\" Target=\"worksheets/sheet1.xml\"/></Relationships>");
        let sheet = format!(
            "<worksheet xmlns=\"{SPREADSHEET_NS}\"><dimension ref=\"A1\"/><sheetData/></worksheet>"
        );
        let external = format!("<Relationships xmlns=\"{PACKAGE_REL_NS}\"><Relationship Id=\"external\" Type=\"hyperlink\" Target=\"https://example.invalid\" TargetMode=\"External\"/></Relationships>");
        let mut archive = fixture(
            "xl/workbook.xml",
            &workbook,
            &rels,
            &[
                ("xl/worksheets/sheet1.xml", &sheet),
                ("xl/worksheets/_rels/sheet1.xml.rels", &external),
            ],
        );
        assert!(metadata(&mut archive).is_ok());
    }

    #[test]
    fn rejects_macro_enabled_content_types() {
        let workbook = format!("<workbook xmlns=\"{SPREADSHEET_NS}\" xmlns:r=\"{OFFICE_REL_NS}\"><sheets><sheet name=\"Data\" sheetId=\"1\" r:id=\"s1\"/></sheets></workbook>");
        let rels = format!("<Relationships xmlns=\"{PACKAGE_REL_NS}\"><Relationship Id=\"s1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet\" Target=\"worksheets/sheet1.xml\"/></Relationships>");
        let sheet = format!("<worksheet xmlns=\"{SPREADSHEET_NS}\"><dimension ref=\"A1\"/><sheetData/></worksheet>");
        let mut archive = fixture(
            "xl/workbook.xml",
            &workbook,
            &rels,
            &[("xl/worksheets/sheet1.xml", &sheet)],
        );
        let mut bytes = Vec::new();
        let mut writer = ZipWriter::new(Cursor::new(&mut bytes));
        writer.start_file("[Content_Types].xml", SimpleFileOptions::default()).unwrap();
        std::io::Write::write_all(
            &mut writer,
            b"<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Override PartName=\"/xl/workbook.xml\" ContentType=\"application/vnd.ms-excel.sheet.macroEnabled.main+xml\"/></Types>",
        ).unwrap();
        for index in 0..archive.len() {
            let mut entry = archive.by_index(index).unwrap();
            if entry.name() == "[Content_Types].xml" { continue; }
            writer.start_file(entry.name(), SimpleFileOptions::default()).unwrap();
            std::io::copy(&mut entry, &mut writer).unwrap();
        }
        writer.finish().unwrap();
        let mut archive = ZipArchive::new(Cursor::new(bytes)).unwrap();
        assert!(metadata(&mut archive).unwrap_err().to_string().contains("宏"));
    }
}
