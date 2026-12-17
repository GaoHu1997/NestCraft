//! CR-117: bounded, deterministic PDF text / OOXML canonical extraction. No network or execution.
use quick_xml::{events::Event, Reader};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::File,
    io::{Read, Seek, SeekFrom},
    sync::atomic::{AtomicBool, Ordering},
};
pub const VERSION: &str = "canonical-pdf-ooxml-v1";
const INPUT: u64 = 32 * 1024 * 1024;
const EXPANDED: u64 = 64 * 1024 * 1024;
const MAX_NODES: usize = 200_000;
#[derive(Debug)]
pub struct Block {
    pub text: String,
    pub start: u64,
    pub end: u64,
    pub ordinal: usize,
    pub locator: Value,
}
#[derive(Debug)]
pub struct Parsed {
    pub blocks: Vec<Block>,
    pub coverage: String,
    pub warning: String,
}
impl Parsed {
    fn empty(coverage: &str, warning: &str) -> Self {
        Self {
            blocks: vec![],
            coverage: coverage.into(),
            warning: warning.into(),
        }
    }
    fn append(&mut self, text: String, mut locator: Value) -> Result<(), String> {
        if text.trim().is_empty() {
            return Ok(());
        }
        let text = if text.ends_with('\n') {
            text
        } else {
            format!("{text}\n")
        };
        let start = self.blocks.last().map(|b| b.end).unwrap_or(0);
        if start + text.len() as u64 > EXPANDED {
            return Err("PARSER_LIMIT: canonical正文超过64MiB".into());
        }
        let pieces = crate::commands::kb_index::chunk_content(&text, false, "")?;
        for piece in pieces {
            let ordinal = self.blocks.len();
            if ordinal >= MAX_NODES {
                return Err("PARSER_LIMIT: 正文片段数量超过上限".into());
            }
            locator["schemaVersion"] = json!(1);
            self.blocks.push(Block {
                text: piece.text,
                start: start + piece.start_byte as u64,
                end: start + piece.end_byte as u64,
                ordinal,
                locator: locator.clone(),
            });
        }
        Ok(())
    }
}
pub fn supported(path: &str) -> bool {
    matches!(
        path.rsplit('.')
            .next()
            .unwrap_or("")
            .to_ascii_lowercase()
            .as_str(),
        "pdf" | "docx" | "pptx" | "xlsx"
    )
}
pub fn parse(file: &mut File, path: &str, cancel: &AtomicBool) -> Result<Parsed, String> {
    if cancel.load(Ordering::Acquire) {
        return Err("CANCELLED".into());
    }
    if file.metadata().map_err(|_| "SOURCE_UNAVAILABLE")?.len() > INPUT {
        return Ok(Parsed::empty(
            "unsupported",
            "PARSER_LIMIT: 结构化原件超过32MiB",
        ));
    }
    file.seek(SeekFrom::Start(0))
        .map_err(|_| "SOURCE_UNAVAILABLE")?;
    let mut bytes = Vec::new();
    file.take(INPUT + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "SOURCE_UNAVAILABLE")?;
    if bytes.len() as u64 > INPUT {
        return Err("SOURCE_CHANGED".into());
    }
    let ext = path.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        if ext == "pdf" {
            pdf(&bytes, cancel)
        } else {
            ooxml(&bytes, &ext, cancel)
        }
    }));
    if cancel.load(Ordering::Acquire) {
        return Err("CANCELLED".into());
    }
    match result {
        Ok(Ok(mut p)) => {
            if p.blocks.is_empty() && p.coverage == "text_ready" {
                p.coverage = "metadata_only".into();
                p.warning = "没有可提取文本层；未执行OCR".into();
            }
            Ok(p)
        }
        Ok(Err(e)) if e == "CANCELLED" => Err(e),
        Ok(Err(e)) => Ok(Parsed::empty("failed", &e)),
        Err(_) => Ok(Parsed::empty("failed", "PARSER_FAILED: 解析器拒绝损坏结构")),
    }
}
fn pdf(bytes: &[u8], cancel: &AtomicBool) -> Result<Parsed, String> {
    let doc = match pdf_extract::Document::load_mem(bytes) {
        Ok(doc) => doc,
        Err(pdf_extract::Error::InvalidPassword | pdf_extract::Error::Decryption(_)) => {
            return Ok(Parsed::empty(
                "unsupported",
                "ENCRYPTED: PDF需要密码，不自动解密",
            ))
        }
        Err(_) => return Err("CORRUPT: PDF结构无法解析".into()),
    };
    if doc.is_encrypted() || doc.was_encrypted() {
        return Ok(Parsed::empty(
            "unsupported",
            "ENCRYPTED: PDF需要密码，不自动解密",
        ));
    }
    let pages = doc.get_pages();
    if pages.len() > 10_000 {
        return Err("PARSER_LIMIT: PDF页数超过10000".into());
    }
    let mut parsed = Parsed::empty("text_ready", "PDF文本按内容流顺序；无版面坐标、未执行OCR");
    for page in pages.keys() {
        if cancel.load(Ordering::Acquire) {
            return Err("CANCELLED".into());
        }
        let mut text = String::new();
        pdf_extract::output_doc_page(
            &doc,
            &mut pdf_extract::PlainTextOutput::new(&mut text),
            *page,
        )
        .map_err(|_| "PDF_TEXT_FAILED: 文本层或字体映射不可解析")?;
        parsed.append(
            text,
            json!({"kind":"pdf-page","precision":"page","pageOrdinal":page}),
        )?;
    }
    Ok(parsed)
}
#[derive(Default, Debug)]
struct Node {
    ns: String,
    name: String,
    attrs: BTreeMap<String, String>,
    text: String,
    children: Vec<Node>,
}
fn namespace(uri: &str) -> &str {
    match uri {
        "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
        | "http://purl.oclc.org/ooxml/wordprocessingml/main" => "w",
        "http://schemas.openxmlformats.org/presentationml/2006/main"
        | "http://purl.oclc.org/ooxml/presentationml/main" => "p",
        "http://schemas.openxmlformats.org/drawingml/2006/main"
        | "http://purl.oclc.org/ooxml/drawingml/main" => "a",
        "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
        | "http://purl.oclc.org/ooxml/spreadsheetml/main" => "x",
        "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
        | "http://purl.oclc.org/ooxml/officeDocument/relationships" => "r",
        "http://schemas.openxmlformats.org/package/2006/relationships" => "rel",
        _ => "unknown",
    }
}
impl Node {
    fn attr(&self, key: &str) -> &str {
        self.attrs.get(key).map(String::as_str).unwrap_or("")
    }
    fn all<'a>(&'a self, ns: &str, name: &str, out: &mut Vec<&'a Node>) {
        if self.ns == ns && self.name == name {
            out.push(self);
        }
        for n in &self.children {
            n.all(ns, name, out);
        }
    }
    fn nodes(&self, ns: &str, name: &str) -> Vec<&Node> {
        let mut out = vec![];
        self.all(ns, name, &mut out);
        out
    }
    fn texts(&self) -> String {
        if matches!(self.ns.as_str(), "w" | "a" | "x")
            && matches!(self.name.as_str(), "t" | "v" | "f")
        {
            return self.text.clone();
        }
        let mut out = String::new();
        for child in &self.children {
            out.push_str(&child.texts());
            if matches!(child.ns.as_str(), "w" | "a") {
                match child.name.as_str() {
                    "p" | "br" => out.push('\n'),
                    "tab" => out.push('\t'),
                    _ => {}
                }
            }
        }
        out
    }
}
fn node(
    e: &quick_xml::events::BytesStart<'_>,
    inherited: &BTreeMap<String, String>,
) -> Result<(Node, BTreeMap<String, String>), String> {
    let mut scope = inherited.clone();
    let mut raw = vec![];
    for a in e.attributes() {
        let a = a.map_err(|_| "XML_ATTRIBUTE")?;
        let key = String::from_utf8_lossy(a.key.as_ref()).into_owned();
        let value = quick_xml::escape::unescape(&String::from_utf8_lossy(&a.value))
            .map_err(|_| "XML_ESCAPE")?
            .into_owned();
        if key == "xmlns" {
            scope.insert(String::new(), value);
        } else if let Some(prefix) = key.strip_prefix("xmlns:") {
            scope.insert(prefix.into(), value);
        } else {
            raw.push((key, value));
        }
    }
    let qname = String::from_utf8_lossy(e.name().as_ref()).into_owned();
    let (prefix, name) = qname.split_once(':').unwrap_or(("", &qname));
    let ns = namespace(scope.get(prefix).map(String::as_str).unwrap_or("")).to_string();
    let mut attrs = BTreeMap::new();
    for (key, value) in raw {
        if let Some((prefix, local)) = key.split_once(':') {
            if namespace(scope.get(prefix).map(String::as_str).unwrap_or("")) == "r" {
                attrs.insert(format!("r:{local}"), value);
            }
        } else {
            attrs.insert(key, value);
        }
    }
    Ok((
        Node {
            ns,
            name: name.into(),
            attrs,
            ..Default::default()
        },
        scope,
    ))
}
fn xml(bytes: &[u8]) -> Result<Node, String> {
    xml_impl(bytes, None)
}
fn xml_cancel(bytes: &[u8], cancel: &AtomicBool) -> Result<Node, String> {
    xml_impl(bytes, Some(cancel))
}
fn xml_impl(bytes: &[u8], cancel: Option<&AtomicBool>) -> Result<Node, String> {
    let mut reader = Reader::from_reader(bytes);
    let mut stack = vec![(Node::default(), BTreeMap::new())];
    let mut count = 0;
    loop {
        if cancel.is_some_and(|c| c.load(Ordering::Acquire)) {
            return Err("CANCELLED".into());
        }
        match reader.read_event().map_err(|_| "CORRUPT: XML结构无效")? {
            Event::Start(e) => {
                count += 1;
                if count > MAX_NODES || stack.len() > 64 {
                    return Err("PARSER_LIMIT: XML节点/深度超限".into());
                }
                stack.push(node(&e, &stack.last().unwrap().1)?);
            }
            Event::Empty(e) => {
                count += 1;
                if count > MAX_NODES {
                    return Err("PARSER_LIMIT".into());
                }
                let n = node(&e, &stack.last().unwrap().1)?.0;
                stack.last_mut().unwrap().0.children.push(n);
            }
            Event::End(_) => {
                if stack.len() < 2 {
                    return Err("XML_STACK".into());
                }
                let n = stack.pop().unwrap().0;
                stack.last_mut().unwrap().0.children.push(n);
            }
            Event::Text(e) => {
                let raw = e.decode().map_err(|_| "XML_ENCODING")?;
                let text = quick_xml::escape::unescape(&raw).map_err(|_| "XML_ESCAPE")?;
                stack.last_mut().unwrap().0.text.push_str(&text);
            }
            Event::CData(e) => stack
                .last_mut()
                .unwrap()
                .0
                .text
                .push_str(&e.decode().map_err(|_| "XML_ENCODING")?),
            Event::GeneralRef(e) => {
                let raw = e.decode().map_err(|_| "XML_ENCODING")?;
                let entity = format!("&{raw};");
                let decoded = quick_xml::escape::unescape(&entity).map_err(|_| "XML_ESCAPE")?;
                stack.last_mut().unwrap().0.text.push_str(&decoded);
            }
            Event::DocType(_) => return Err("RESTRICTED: XML DTD/实体声明被拒绝".into()),
            Event::Eof => break,
            _ => {}
        }
    }
    if stack.len() != 1 {
        return Err("XML_UNCLOSED".into());
    }
    Ok(stack.pop().unwrap().0)
}
fn part(parts: &BTreeMap<String, Vec<u8>>, name: &str) -> Result<Node, String> {
    xml(parts
        .get(name)
        .ok_or_else(|| format!("CORRUPT: 缺少{name}"))?)
}
fn part_cancel(
    parts: &BTreeMap<String, Vec<u8>>,
    name: &str,
    cancel: &AtomicBool,
) -> Result<Node, String> {
    xml_cancel(
        parts
            .get(name)
            .ok_or_else(|| format!("CORRUPT: 缺少{name}"))?,
        cancel,
    )
}
fn target(base: &str, value: &str) -> Result<String, String> {
    // Relationship targets are OPC package URIs. A single leading slash is the
    // package root, never an OS path; the normalized name only indexes `parts`.
    if value.is_empty()
        || value.contains(['\\', ':', '\0', '?', '#'])
        || value.chars().any(|c| c.is_whitespace() || c.is_control())
        || value.starts_with("//")
    {
        return Err("RESTRICTED: 外部或无效部件路径".into());
    }
    let rooted = value.starts_with('/');
    let relative = if rooted { &value[1..] } else { value };
    if relative.is_empty()
        || relative.split('/').any(|s| s.is_empty())
        || matches!(relative.rsplit('/').next(), Some("." | ".."))
    {
        return Err("RESTRICTED: 无效部件路径".into());
    }
    let mut bits: Vec<&str> = if rooted {
        vec![]
    } else {
        let mut dir = base
            .split('/')
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>();
        dir.pop();
        dir
    };
    for bit in relative.split('/') {
        match bit {
            "." => {}
            ".." => {
                bits.pop().ok_or("RESTRICTED: 部件越界")?;
            }
            x => bits.push(x),
        }
    }
    if bits.is_empty() {
        return Err("RESTRICTED: 无效部件路径".into());
    }
    Ok(bits.join("/"))
}
fn relations(
    parts: &BTreeMap<String, Vec<u8>>,
    base: &str,
    cancel: &AtomicBool,
) -> Result<BTreeMap<String, String>, String> {
    let (dir, name) = base.rsplit_once('/').ok_or("OOXML_PART")?;
    let rel = format!("{dir}/_rels/{name}.rels");
    let mut out = BTreeMap::new();
    if let Some(bytes) = parts.get(&rel) {
        for r in xml_cancel(bytes, cancel)?.nodes("rel", "Relationship") {
            if cancel.load(Ordering::Acquire) {
                return Err("CANCELLED".into());
            }
            if r.attr("TargetMode") == "External" {
                continue;
            }
            out.insert(r.attr("Id").into(), target(base, r.attr("Target"))?);
        }
    }
    Ok(out)
}
fn ooxml(bytes: &[u8], ext: &str, cancel: &AtomicBool) -> Result<Parsed, String> {
    let mut zip = zip::ZipArchive::new(std::io::Cursor::new(bytes))
        .map_err(|_| "CORRUPT: OOXML容器无效或已加密")?;
    if zip.len() > 10_000 {
        return Err("PARSER_LIMIT: ZIP条目超限".into());
    }
    let mut parts = BTreeMap::new();
    let mut seen = BTreeSet::new();
    let mut declared = 0u64;
    let mut actual = 0u64;
    for i in 0..zip.len() {
        if cancel.load(Ordering::Acquire) {
            return Err("CANCELLED".into());
        }
        let mut f = zip.by_index(i).map_err(|_| "CORRUPT: ZIP条目")?;
        let name = f.name().to_string();
        if name.contains(['\\', ':', '\0'])
            || name.starts_with('/')
            || name.split('/').any(|s| s == "..")
            || !seen.insert(name.clone())
        {
            return Err("RESTRICTED: ZIP路径或重复条目".into());
        }
        declared = declared.checked_add(f.size()).ok_or("PARSER_LIMIT")?;
        if declared > EXPANDED || f.size() > 16 * 1024 * 1024 {
            return Err("PARSER_LIMIT: ZIP展开超限".into());
        }
        let keep = name.ends_with(".xml") || name.ends_with(".rels");
        let mut b = vec![];
        let mut entry = 0u64;
        let mut buf = [0u8; 8192];
        loop {
            if cancel.load(Ordering::Acquire) {
                return Err("CANCELLED".into());
            }
            let n = f.read(&mut buf).map_err(|_| "ZIP_READ")?;
            if n == 0 {
                break;
            }
            actual = actual.checked_add(n as u64).ok_or("PARSER_LIMIT")?;
            entry += n as u64;
            if actual > EXPANDED || entry > 16 * 1024 * 1024 {
                return Err("PARSER_LIMIT: ZIP实际解压字节超限".into());
            }
            if keep {
                b.extend_from_slice(&buf[..n]);
            }
        }
        if keep {
            parts.insert(name, b);
        }
    }
    if !parts.contains_key("[Content_Types].xml") {
        return Err("CORRUPT: 缺少OOXML内容类型".into());
    }
    let mut parsed = Parsed::empty("text_ready", "仅正文结构；不执行宏、外链或公式重计算");
    match ext {
        "docx" => {
            let root = part_cancel(&parts, "word/document.xml", cancel)?;
            parsed.warning="DOCX仅主正文；表格展开为段落，定位为paragraph而非cell；不含页眉页脚、批注和修订语义".into();
            for (i, p) in root.nodes("w", "p").into_iter().enumerate() {
                if cancel.load(Ordering::Acquire) {
                    return Err("CANCELLED".into());
                }
                parsed.append(p.texts(),json!({"kind":"docx-paragraph","precision":"paragraph","partUri":"word/document.xml","paragraphOrdinal":i+1}))?;
            }
        }
        "pptx" => {
            let base = "ppt/presentation.xml";
            let root = part_cancel(&parts, base, cancel)?;
            let rel = relations(&parts, base, cancel)?;
            for (i, id) in root.nodes("p", "sldId").into_iter().enumerate() {
                let path = rel.get(id.attr("r:id")).ok_or("CORRUPT: 幻灯片关系缺失")?;
                let slide = part_cancel(&parts, path, cancel)?;
                for (j, shape) in slide.nodes("p", "sp").into_iter().enumerate() {
                    if cancel.load(Ordering::Acquire) {
                        return Err("CANCELLED".into());
                    }
                    parsed.append(shape.texts(),json!({"kind":"pptx-shape","precision":"shape","slideOrdinal":i+1,"shapeOrdinal":j+1,"partUri":path}))?;
                }
                for (j, table) in slide.nodes("a", "tbl").into_iter().enumerate() {
                    if cancel.load(Ordering::Acquire) {
                        return Err("CANCELLED".into());
                    }
                    parsed.append(table.texts(),json!({"kind":"pptx-table","precision":"table","slideOrdinal":i+1,"tableOrdinal":j+1,"partUri":path}))?;
                }
            }
        }
        "xlsx" => {
            let strings = if let Some(b) = parts.get("xl/sharedStrings.xml") {
                xml_cancel(b, cancel)?
                    .nodes("x", "si")
                    .iter()
                    .map(|s| s.texts())
                    .collect::<Vec<_>>()
            } else {
                vec![]
            };
            let base = "xl/workbook.xml";
            let workbook = part_cancel(&parts, base, cancel)?;
            let rel = relations(&parts, base, cancel)?;
            for (i, sheet) in workbook.nodes("x", "sheet").into_iter().enumerate() {
                let path = rel
                    .get(sheet.attr("r:id"))
                    .ok_or("CORRUPT: 工作表关系缺失")?;
                let root = part_cancel(&parts, path, cancel)?;
                for cell in root.nodes("x", "c") {
                    if cancel.load(Ordering::Acquire) {
                        return Err("CANCELLED".into());
                    }
                    let kind = cell.attr("t");
                    let v = cell
                        .nodes("x", "v")
                        .first()
                        .map(|v| v.text.clone())
                        .unwrap_or_default();
                    let formula = cell
                        .nodes("x", "f")
                        .first()
                        .map(|v| v.text.clone())
                        .unwrap_or_default();
                    let mut text = if kind == "s" {
                        strings
                            .get(
                                v.parse::<usize>()
                                    .map_err(|_| "CORRUPT: sharedString索引")?,
                            )
                            .ok_or("CORRUPT: sharedString越界")?
                            .clone()
                    } else if kind == "inlineStr" {
                        cell.nodes("x", "is")
                            .first()
                            .map(|n| n.texts())
                            .unwrap_or_default()
                    } else {
                        v
                    };
                    if !formula.is_empty() {
                        text = format!("={formula}\t[cached] {text}");
                    }
                    parsed.append(text,json!({"kind":"xlsx-cell","precision":"cell","sheetOrdinal":i+1,"sheetName":sheet.attr("name"),"cellRange":cell.attr("r"),"partUri":path,"formulaRecalculated":false}))?;
                }
            }
        }
        _ => return Ok(Parsed::empty("unsupported", "未知结构化格式")),
    }
    Ok(parsed)
}
#[cfg(test)]
pub(super) fn test_pdf(text: bool) -> Vec<u8> {
    tests::synthetic_pdf(text)
}
#[cfg(test)]
pub(super) fn test_docx() -> Vec<u8> {
    tests::test_docx()
}
#[cfg(test)]
#[path = "kb_parser_tests.rs"]
mod tests;
