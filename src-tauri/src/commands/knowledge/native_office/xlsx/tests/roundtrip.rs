use std::collections::BTreeMap;
use std::io::{Cursor, Read, Write};

use knowledge_xlsx::{Edit, Value, Workbook};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

const CONTENT_TYPES: &str = r#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>"#;

const ROOT_RELS: &str = r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rThumb" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/thumbnail" Target="docProps/thumbnail.png"/></Relationships>"#;

const WORKBOOK: &str = r#"<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="数据总览" sheetId="1" r:id="rId1"/><sheet name="明细" sheetId="2" r:id="rId2"/></sheets></workbook>"#;

const WORKBOOK_RELS: &str = r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="strings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/><Relationship Id="custom" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXml" Target="../customXml/item1.xml"/></Relationships>"#;

const THUMBNAIL: &[u8] = &[
    137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0,
    0, 0, 144, 119, 83, 222, 0, 0, 0, 12, 73, 68, 65, 84, 120, 156, 99, 224, 117, 40, 2, 0, 1, 29,
    0, 192, 217, 29, 144, 252, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
];

const STYLES: &str = r#"<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="1"><fill><patternFill patternType="none"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/><xf numFmtId="0" fontId="0" fillId="0" borderId="0" applyAlignment="1"><alignment horizontal="center"/></xf></cellXfs></styleSheet>"#;

fn sheet_xml(locked: bool) -> String {
    let protection = if locked {
        "<sheetProtection sheet=\"1\" objects=\"1\" scenarios=\"1\"/>"
    } else {
        ""
    };
    format!(
        "<worksheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\"><dimension ref=\"A1:C2\"/><sheetViews><sheetView workbookViewId=\"0\"/></sheetViews><sheetData><row r=\"1\"><c r=\"A1\" t=\"inlineStr\"><is><t>初始标题</t></is></c><c r=\"B1\" s=\"1\"><v>12</v></c><c r=\"C1\"><f>SUM(B1:B2)</f><v>42</v></c></row><row r=\"2\"><c r=\"A2\" t=\"inlineStr\"><is><t>第二行</t></is></c><c r=\"B2\"><v>30</v></c><c r=\"C2\" t=\"inlineStr\"><is><t>保留文本</t></is></c></row></sheetData>{protection}</worksheet>"
    )
}

fn fixture(locked: bool) -> Vec<u8> {
    let cursor = Cursor::new(Vec::new());
    let mut archive = ZipWriter::new(cursor);
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    let first_sheet = sheet_xml(locked);
    for (name, value) in [
        ("[Content_Types].xml", CONTENT_TYPES.as_bytes()),
        ("_rels/.rels", ROOT_RELS.as_bytes()),
        ("xl/workbook.xml", WORKBOOK.as_bytes()),
        ("xl/_rels/workbook.xml.rels", WORKBOOK_RELS.as_bytes()),
        ("xl/styles.xml", STYLES.as_bytes()),
        ("xl/worksheets/sheet1.xml", first_sheet.as_bytes()),
        (
            "xl/worksheets/sheet2.xml",
            r#"<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:A1"/><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c></row></sheetData></worksheet>"#.as_bytes(),
        ),
        ("xl/sharedStrings.xml", r#"<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="1" uniqueCount="1"><si><r><t>第二</t></r><r><t>张表</t></r></si></sst>"#.as_bytes()),
        ("customXml/item1.xml", r#"<record xmlns="urn:local:fixture"><revision>仅用于验证保留</revision></record>"#.as_bytes()),
        ("docProps/thumbnail.png", THUMBNAIL),
    ] {
        archive.start_file(name, options).unwrap();
        archive.write_all(value).unwrap();
    }
    archive.finish().unwrap().into_inner()
}

fn read_package(bytes: &[u8]) -> BTreeMap<String, Vec<u8>> {
    let mut archive = ZipArchive::new(Cursor::new(bytes)).unwrap();
    (0..archive.len())
        .map(|index| {
            let mut entry = archive.by_index(index).unwrap();
            let mut data = Vec::new();
            entry.read_to_end(&mut data).unwrap();
            (entry.name().to_owned(), data)
        })
        .collect()
}

fn cell_fragment(xml: &str, address: &str) -> String {
    let marker = format!("<c r=\"{address}\"");
    let start = xml.find(&marker).unwrap();
    let end = xml[start..]
        .find("</c>")
        .map(|offset| start + offset + "</c>".len())
        .unwrap_or_else(|| start + xml[start..].find('>').unwrap() + 1);
    xml[start..end].to_owned()
}

#[test]
fn opens_sheet_order_and_reads_typed_cells_styles_and_formula_cache() {
    let workbook = Workbook::open(Cursor::new(fixture(false))).unwrap();
    let sheets = workbook.sheets();

    assert_eq!(
        sheets
            .iter()
            .map(|sheet| sheet.name.as_str())
            .collect::<Vec<_>>(),
        ["数据总览", "明细"]
    );

    let cells = workbook.window(0, 1, 1, 2, 3).unwrap();
    let at = |address: &str| cells.iter().find(|cell| cell.address == address).unwrap();
    assert_eq!(at("A1").value, "初始标题");
    assert_eq!(at("B1").value, "12");
    assert_eq!(at("B1").style, Some(1));
    assert_eq!(at("C1").formula.as_deref(), Some("SUM(B1:B2)"));
    assert_eq!(at("C1").value, "42");
    assert_eq!(workbook.window(1, 1, 1, 1, 1).unwrap()[0].value, "第二张表");
}

#[test]
fn saves_changed_cell_reopens_and_keeps_other_fragments_and_unknown_parts() {
    let source = fixture(false);
    let mut original_parts = read_package(&source);
    let source_sheet =
        String::from_utf8(original_parts.remove("xl/worksheets/sheet1.xml").unwrap()).unwrap();
    let untouched_cell = cell_fragment(&source_sheet, "B1");
    let book = Workbook::open(Cursor::new(source)).unwrap();

    let output = book
        .save(
            &[Edit {
                sheet: 0,
                address: "A1".into(),
                value: Value::Text("已修改标题".into()),
            }],
            Cursor::new(Vec::new()),
        )
        .unwrap()
        .into_inner();
    let reopened = Workbook::open(Cursor::new(output.clone())).unwrap();

    let first = reopened.window(0, 1, 1, 1, 3).unwrap();
    assert_eq!(
        first
            .iter()
            .find(|cell| cell.address == "A1")
            .unwrap()
            .value,
        "已修改标题"
    );
    assert_eq!(
        first
            .iter()
            .find(|cell| cell.address == "B1")
            .unwrap()
            .value,
        "12"
    );
    let formula = first.iter().find(|cell| cell.address == "C1").unwrap();
    assert_eq!(formula.formula.as_deref(), Some("SUM(B1:B2)"));
    assert_eq!(formula.value, "42");

    let mut saved_parts = read_package(&output);
    let saved_sheet =
        String::from_utf8(saved_parts.remove("xl/worksheets/sheet1.xml").unwrap()).unwrap();
    assert_eq!(cell_fragment(&saved_sheet, "B1"), untouched_cell);
    assert_eq!(saved_parts, original_parts);
}

#[test]
fn rejects_out_of_bounds_windows_and_edits_to_protected_sheet() {
    let workbook = Workbook::open(Cursor::new(fixture(false))).unwrap();
    assert!(workbook.window(0, 3, 1, 1, 1).is_err());

    let protected = Workbook::open(Cursor::new(fixture(true))).unwrap();
    assert!(protected
        .save(
            &[Edit {
                sheet: 0,
                address: "A1".into(),
                value: Value::Text("不得写入".into()),
            }],
            Cursor::new(Vec::new()),
        )
        .is_err());
}

#[test]
#[ignore = "需要本轮生成的 CR150_XLSX_FIXTURE"]
fn large_workbook_round_trips_without_writing_the_source() {
    let input = std::env::var_os("CR150_XLSX_FIXTURE").expect("缺少本轮 XLSX 样件路径");
    let source = std::fs::File::open(input).unwrap();
    let book = Workbook::open(source).unwrap();
    assert_eq!(book.sheets().len(), 3);
    for sheet in book.sheets() {
        assert_eq!((sheet.row_count, sheet.column_count), (64_001, 12));
    }
    let header = book.window(0, 1, 1, 2, 12).unwrap();
    assert_eq!(header.len(), 24);
    let at = |address: &str| header.iter().find(|cell| cell.address == address).unwrap();
    assert_eq!(at("A1").value, "KB-CR150-XLSX-001 | Synthetic records");
    assert_eq!(at("A2").value, "ST-1-000001");
    let saved = book
        .save(
            &[Edit {
                sheet: 0,
                address: "A2".into(),
                value: Value::Text("拷贝内修改 <A2> & ok".into()),
            }],
            Cursor::new(Vec::new()),
        )
        .unwrap();
    drop(book);
    let reopened = Workbook::open(Cursor::new(saved.into_inner())).unwrap();
    assert_eq!(
        reopened.window(0, 2, 1, 1, 1).unwrap()[0].value,
        "拷贝内修改 <A2> & ok"
    );
    assert_eq!(
        reopened.window(2, 64_001, 1, 1, 1).unwrap()[0].value,
        "ST-3-064000"
    );
}

#[test]
#[ignore = "需要本轮生成的 CR150_XLSX_FIXTURE，用于记录真实窗口读取延迟"]
fn large_workbook_window_latency() {
    let input = std::env::var_os("CR150_XLSX_FIXTURE").expect("缺少本轮 XLSX 样件路径");
    let source = std::fs::File::open(input).unwrap();
    let book = Workbook::open(source).unwrap();
    for (label, top, height) in [("first", 1, 10), ("deep", 63_992, 10), ("last", 64_001, 1)] {
        let started = std::time::Instant::now();
        let cells = book.window(0, top, 1, height, 10).unwrap();
        assert!(!cells.is_empty());
        println!("{label} window: {:?}", started.elapsed());
    }
}
