//! BUG-022 v3：真实ZIP结构的嵌入包回归，不启动Office或读取用户文件。
use super::*;
use std::io::{Cursor, Write};

const REL: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/";
const XLSX: &str = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

struct Package(Vec<(String, Vec<u8>)>);
impl Package {
    fn new(format: &str) -> Self {
        let (main, kind, body) = match format {
            "docx" => ("word/document.xml", "wordprocessingml.document", "<document/>"),
            "pptx" => ("ppt/presentation.xml", "presentationml.presentation", "<presentation/>"),
            _ => ("xl/workbook.xml", "spreadsheetml.sheet", "<workbook/>"),
        };
        Self(vec![
            ("[Content_Types].xml".into(), format!(r#"<Types><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/{main}" ContentType="application/vnd.openxmlformats-officedocument.{kind}.main+xml"/></Types>"#).into_bytes()),
            ("_rels/.rels".into(), format!(r#"<Relationships><Relationship Id="root" Type="{REL}officeDocument" Target="{main}"/></Relationships>"#).into_bytes()),
            (main.into(), body.as_bytes().to_vec()),
        ])
    }
    fn put(&mut self, name: &str, data: impl AsRef<[u8]>) {
        self.0.retain(|(n, _)| n != name);
        self.0.push((name.into(), data.as_ref().to_vec()));
    }
    fn declaration(&mut self, name: &str, kind: &str) {
        let types = self.0.iter_mut().find(|(name, _)| name == "[Content_Types].xml").unwrap();
        types.1 = String::from_utf8(types.1.clone()).unwrap().replace("</Types>", &format!(r#"<Override PartName="/{name}" ContentType="{kind}"/></Types>"#)).into_bytes();
    }
    fn bytes(&self) -> Vec<u8> {
        let mut archive = zip::ZipWriter::new(Cursor::new(Vec::new()));
        let options = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
        for (name, data) in &self.0 {
            archive.start_file(name, options).unwrap();
            archive.write_all(data).unwrap();
        }
        archive.finish().unwrap().into_inner()
    }
}

fn check(bytes: &[u8], format: &str) -> Result<(), String> {
    let path = std::env::temp_dir().join(format!("nestcraft-bug022-test-{}.zip", uuid::Uuid::new_v4()));
    std::fs::write(&path, bytes).unwrap();
    let result = super::check_office(&mut File::open(&path).unwrap(), format);
    std::fs::remove_file(path).unwrap();
    result
}

fn chart_host(format: &str, workbook: &[u8]) -> Package {
    let root = match format { "docx" => "word", "pptx" => "ppt", _ => "xl" };
    let mut host = Package::new(format);
    let name = format!("{root}/embeddings/Microsoft_Office_Excel_2007____.xlsx");
    host.put(&name, workbook);
    host.declaration(&name, XLSX);
    host.put(&format!("{root}/charts/chart1.xml"), br#"<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><c:externalData r:id="rData"><c:autoUpdate val="0"/></c:externalData></c:chartSpace>"#);
    host.put(&format!("{root}/charts/_rels/chart1.xml.rels"), format!(r#"<Relationships><Relationship Id="rData" Type="{REL}package" Target="../embeddings/Microsoft_Office_Excel_2007____.xlsx"/></Relationships>"#));
    host
}

#[test]
fn bug022_empty_embedding_directories_are_not_objects() {
    for (format, root) in [("docx", "word"), ("pptx", "ppt"), ("xlsx", "xl")] {
        let mut host = Package::new(format);
        host.put(&format!("{root}/embeddings/"), b"");
        check(&host.bytes(), format).unwrap();
        host.put(&format!("{root}/embeddings/"), b"hidden data");
        assert!(check(&host.bytes(), format).is_err());
    }
}

#[test]
fn bug022_internal_chart_workbooks_open_in_all_three_formats() {
    let book = Package::new("xlsx").bytes();
    for format in ["docx", "pptx", "xlsx"] {
        check(&chart_host(format, &book).bytes(), format).unwrap();
    }
}

#[test]
fn bug022_nested_office_packages_share_validation() {
    for (format, kind) in [("docx", "wordprocessingml.document"), ("pptx", "presentationml.presentation"), ("xlsx", "spreadsheetml.sheet")] {
        let mut host = Package::new("docx");
        let name = format!("word/embeddings/sample.{format}");
        host.put(&name, Package::new(format).bytes());
        host.declaration(&name, &format!("application/vnd.openxmlformats-officedocument.{kind}"));
        check(&host.bytes(), "docx").unwrap();
        host.put(&name, b"not an Office package");
        assert!(check(&host.bytes(), "docx").is_err());
    }
}

#[test]
fn bug022_nested_active_content_and_corruption_stay_restricted() {
    let good = Package::new("xlsx").bytes();
    // 正例保证本测试不会因外层仍全部拦截而伪通过。
    check(&chart_host("pptx", &good).bytes(), "pptx").unwrap();
    for (name, data) in [
        ("xl/vbaProject.bin", b"macro".as_slice()),
        ("xl/activeX/activeX1.bin", b"control"),
        ("xl/embeddings/oleObject1.bin", b"OLE"),
        ("../outside.xml", b"<outside/>"),
        ("xl/evil.xml", b"<!DOCTYPE x [<!ENTITY e SYSTEM 'file:///secret'>]><x>&e;</x>"),
        ("xl/_rels/external.xml.rels", b"<Relationships><Relationship Id='e' Target='https://example.invalid/data' TargetMode='External'/></Relationships>"),
    ] {
        let mut book = Package::new("xlsx"); book.put(name, data);
        let error = check(&chart_host("pptx", &book.bytes()).bytes(), "pptx").unwrap_err();
        assert!(error.contains("RESTRICTED") && error.contains("Microsoft_Office_Excel_2007"), "{name}: {error}");
    }
    let mut corrupt = good.clone();
    let at = corrupt.windows(11).position(|v| v == b"<workbook/>").unwrap();
    corrupt[at + 1] = b'W'; // 保持XML合法，仅CRC错误。
    assert!(check(&chart_host("pptx", &corrupt).bytes(), "pptx").is_err());
    assert!(check(&chart_host("pptx", &Package::new("docx").bytes()).bytes(), "pptx").is_err());
}

#[test]
fn bug022_chart_relationships_require_checked_internal_workbooks() {
    let book = Package::new("xlsx").bytes();
    check(&chart_host("pptx", &book).bytes(), "pptx").unwrap();
    for relation in [
        "<Relationships/>",
        "<Relationships><Relationship Id='rData' Type='wrong' Target='../embeddings/Microsoft_Office_Excel_2007____.xlsx'/></Relationships>",
        "<Relationships><Relationship Id='rData' Type='package' Target='https://example.invalid/book.xlsx' TargetMode='External'/></Relationships>",
        "<Relationships><Relationship Id='rData' Type='package' Target='../embeddings/'/></Relationships>",
    ] {
        let mut host = chart_host("pptx", &book);
        host.put("ppt/charts/_rels/chart1.xml.rels", relation);
        assert!(check(&host.bytes(), "pptx").is_err(), "{relation}");
    }
    let mut host = chart_host("pptx", &book);
    host.0.iter_mut().find(|(name, _)| name == "[Content_Types].xml").unwrap().1 = format!(r#"<Types><Override PartName="/ppt/embeddings/Microsoft_Office_Excel_2007____.xlsx" ContentType="application/octet-stream"/></Types>"#).into_bytes();
    assert!(check(&host.bytes(), "pptx").is_err());
    let mut book = Package::new("xlsx");
    book.put("[Content_Types].xml", b"<Types/>");
    assert!(check(&chart_host("pptx", &book.bytes()).bytes(), "pptx").is_err());
}

#[test]
fn bug022_embedded_ole_references_require_valid_packages() {
    let mut host = chart_host("docx", &Package::new("xlsx").bytes());
    host.put("word/document.xml", br#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><o:OLEObject Type="Embed" ProgID="Excel.Sheet.12" r:id="rBook"/></w:document>"#);
    host.put("word/_rels/document.xml.rels", format!(r#"<Relationships><Relationship Id="rBook" Type="{REL}oleObject" Target="embeddings/Microsoft_Office_Excel_2007____.xlsx"/></Relationships>"#));
    check(&host.bytes(), "docx").unwrap();
    host.put("word/_rels/document.xml.rels", b"<Relationships/>");
    assert!(check(&host.bytes(), "docx").is_err());
}

#[test]
fn bug022_recursive_packages_have_a_depth_budget() {
    let mut bytes = Package::new("xlsx").bytes();
    for depth in 1..=12 {
        bytes = chart_host("xlsx", &bytes).bytes();
        let result = check(&bytes, "xlsx");
        if depth <= 2 { result.unwrap(); }
        else if depth == 12 { assert!(result.unwrap_err().contains("RESTRICTED")); }
    }
}

#[test]
fn bug022_office_save_relationship_sidecars_are_validated() {
    // 真实ONLYOFFICE签名保存会新增此关系部件，即使该关系集合为空。
    let mut host = chart_host("pptx", &Package::new("xlsx").bytes());
    let name = "ppt/embeddings/_rels/Microsoft_Office_Excel_2007____.xlsx.rels";
    host.put(name, b"<Relationships/>");
    check(&host.bytes(), "pptx").unwrap();
    host.put(name, b"<Relationships><Relationship Id='x' Target='https://example.invalid' TargetMode='External'/></Relationships>");
    assert!(check(&host.bytes(), "pptx").is_err());
    host.put(name, b"<Relationships/>");
    host.put("ppt/embeddings/_rels/missing.xlsx.rels", b"<Relationships/>");
    assert!(check(&host.bytes(), "pptx").is_err());
}

#[test]
#[ignore = "需要通过BUG022_SAVED_FIXTURE指定真实隔离Office保存输出"]
fn bug022_optional_native_saved_fixture_regression() {
    // 可复查真实内核输出，不把环境中不存在的文件假装成已验证样件。
    let path = std::env::var("BUG022_SAVED_FIXTURE").expect("需要真实保存输出路径");
    super::check_office(&mut File::open(path).unwrap(), "pptx").unwrap();
}
