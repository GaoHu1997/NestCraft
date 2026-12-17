//! BUG-022 v3：真实ZIP结构的嵌入包回归，不启动Office或读取用户文件。
use super::*;
use std::io::{Cursor, Write};
#[path = "kb_office_ole_tests.rs"]
mod ole_tests;

const REL: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/";
const XLSX: &str = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

struct Package(Vec<(String, Vec<u8>)>);
impl Package {
    fn new(format: &str) -> Self {
        let (main, kind, body) = match format {
            "docx" => (
                "word/document.xml",
                "wordprocessingml.document",
                "<document/>",
            ),
            "pptx" => (
                "ppt/presentation.xml",
                "presentationml.presentation",
                "<presentation/>",
            ),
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
        let types = self
            .0
            .iter_mut()
            .find(|(name, _)| name == "[Content_Types].xml")
            .unwrap();
        types.1 = String::from_utf8(types.1.clone())
            .unwrap()
            .replace(
                "</Types>",
                &format!(r#"<Override PartName="/{name}" ContentType="{kind}"/></Types>"#),
            )
            .into_bytes();
    }
    fn bytes(&self) -> Vec<u8> {
        let mut archive = zip::ZipWriter::new(Cursor::new(Vec::new()));
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Stored);
        for (name, data) in &self.0 {
            archive.start_file(name, options).unwrap();
            archive.write_all(data).unwrap();
        }
        archive.finish().unwrap().into_inner()
    }
}

fn check(bytes: &[u8], format: &str) -> Result<(), String> {
    let path = std::env::temp_dir().join(format!(
        "nestcraft-bug022-test-{}.zip",
        uuid::Uuid::new_v4()
    ));
    std::fs::write(&path, bytes).unwrap();
    let result = super::check_office(&mut File::open(&path).unwrap(), format);
    std::fs::remove_file(path).unwrap();
    result
}

fn chart_host(format: &str, workbook: &[u8]) -> Package {
    let root = match format {
        "docx" => "word",
        "pptx" => "ppt",
        _ => "xl",
    };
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
    for (format, kind) in [
        ("docx", "wordprocessingml.document"),
        ("pptx", "presentationml.presentation"),
        ("xlsx", "spreadsheetml.sheet"),
    ] {
        let mut host = Package::new("docx");
        let name = format!("word/embeddings/sample.{format}");
        host.put(&name, Package::new(format).bytes());
        host.declaration(
            &name,
            &format!("application/vnd.openxmlformats-officedocument.{kind}"),
        );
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
    let at = corrupt
        .windows(11)
        .position(|v| v == b"<workbook/>")
        .unwrap();
    corrupt[at + 1] = b'W'; // 保持XML合法，仅CRC错误。
    assert!(check(&chart_host("pptx", &corrupt).bytes(), "pptx").is_err());
    assert!(check(
        &chart_host("pptx", &Package::new("docx").bytes()).bytes(),
        "pptx"
    )
    .is_err());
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
        if depth <= 2 {
            result.unwrap();
        } else if depth == 12 {
            assert!(result.unwrap_err().contains("RESTRICTED"));
        }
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
    host.put(
        "ppt/embeddings/_rels/missing.xlsx.rels",
        b"<Relationships/>",
    );
    assert!(check(&host.bytes(), "pptx").is_err());
}

#[test]
fn bug022_vml_shadow_switch_in_saved_workbook_is_not_an_event() {
    let part = "xl/drawings/vmlDrawing1.vml";
    let mut workbook = Package::new("xlsx");
    workbook.declaration(
        part,
        "application/vnd.openxmlformats-officedocument.vmlDrawing",
    );
    let graphic = |namespace, attribute| {
        format!(r#"<xml xmlns:v="{namespace}"><v:shape><v:shadow {attribute}/></v:shape></xml>"#)
    };
    let vml = "urn:schemas-microsoft-com:vml";
    workbook.put(part, graphic(vml, r#"on="t""#));
    check(&chart_host("pptx", &workbook.bytes()).bytes(), "pptx").unwrap();
    for (namespace, attribute) in [
        (vml, r#"onclick="text""#),
        (vml, r#"on="not-a-boolean""#),
        ("urn:another-namespace", r#"on="t""#),
    ] {
        workbook.put(part, graphic(namespace, attribute));
        assert!(check(&chart_host("pptx", &workbook.bytes()).bytes(), "pptx").is_err());
    }
}

#[test]
#[ignore = "需要通过BUG022_SAVED_FIXTURE指定真实隔离Office保存输出"]
fn bug022_optional_native_saved_fixture_regression() {
    // 可复查真实内核输出，不把环境中不存在的文件假装成已验证样件。
    let path = std::env::var("BUG022_SAVED_FIXTURE").expect("需要真实保存输出路径");
    super::check_office(&mut File::open(path).unwrap(), "pptx").unwrap();
}

fn cached_external_chart(target: &str, kind: &str, mode: &str, cached: bool) -> Package {
    let mut host = Package::new("pptx");
    let cache = if cached {
        r#"<c:chart><c:plotArea><c:barChart><c:ser><c:val><c:numRef><c:f>Sheet1!$B$2:$B$3</c:f><c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="2"/><c:pt idx="0"><c:v>12</c:v></c:pt><c:pt idx="1"><c:v>34</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser></c:barChart></c:plotArea></c:chart>"#
    } else {
        ""
    };
    host.put("ppt/charts/chart2.xml", format!(r#"<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">{cache}<c:externalData r:id="rId1"><c:autoUpdate val="1"/></c:externalData></c:chartSpace>"#));
    host.put("ppt/charts/_rels/chart2.xml.rels", format!(r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="{REL}{kind}" Target="{target}" TargetMode="{mode}"/></Relationships>"#));
    host
}

#[test]
fn bug022_cached_external_chart_sources_are_not_executed() {
    for target in [
        "file:///C:/missing/book.xlsx",
        "https://example.invalid/book.xlsx",
        "file://server/share/book.xlsx",
        "../book.xlsx",
    ] {
        for kind in ["oleObject", "package"] {
            check(
                &cached_external_chart(target, kind, "External", true).bytes(),
                "pptx",
            )
            .unwrap();
        }
    }
}

#[test]
fn bug022_external_chart_exceptions_require_cache_type_and_real_reference() {
    check(
        &cached_external_chart("file:///C:/missing.xlsx", "oleObject", "External", true).bytes(),
        "pptx",
    )
    .unwrap();
    for (kind, mode, cache) in [
        ("oleObject", "External", false),
        ("image", "External", true),
        ("oleObject", "Maybe", true),
    ] {
        assert!(check(
            &cached_external_chart("file:///C:/missing.xlsx", kind, mode, cache).bytes(),
            "pptx"
        )
        .is_err());
    }
    let mut host = cached_external_chart("file:///C:/missing.xlsx", "oleObject", "External", true);
    host.put("ppt/charts/_rels/chart2.xml.rels", format!(r#"<Relationships><Relationship Id="unreferenced" Type="{REL}oleObject" Target="file:///C:/missing.xlsx" TargetMode="External"/></Relationships>"#));
    assert!(check(&host.bytes(), "pptx").is_err());
}

#[test]
fn bug022_excel_error_cache_values_are_normal_chart_gaps() {
    for token in [
        "#N/A", "#DIV/0!", "#VALUE!", "#REF!", "#NAME?", "#NUM!", "#NULL!", "",
    ] {
        let mut host =
            cached_external_chart("file:///C:/missing.xlsx", "oleObject", "External", true);
        let chart = host
            .0
            .iter_mut()
            .find(|(name, _)| name == "ppt/charts/chart2.xml")
            .unwrap();
        chart.1 = String::from_utf8(chart.1.clone())
            .unwrap()
            .replace("<c:v>12</c:v>", &format!("<c:v>{token}</c:v>"))
            .into_bytes();
        check(&host.bytes(), "pptx").unwrap();
    }
}

#[test]
fn bug022_offline_copy_and_save_preserve_external_connection() {
    let directory =
        std::env::temp_dir().join(format!("nestcraft-offline-test-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&directory).unwrap();
    let source = directory.join("source.pptx");
    let offline = directory.join("offline.pptx");
    let restored = directory.join("restored.pptx");
    let bytes =
        cached_external_chart("file:///C:/missing.xlsx", "oleObject", "External", true).bytes();
    std::fs::write(&source, &bytes).unwrap();
    let plan = chart_links::prepare(&source, &offline, "pptx").unwrap();
    assert!(!plan.is_empty());
    assert_eq!(std::fs::read(&source).unwrap(), bytes);
    let mut zip = zip::ZipArchive::new(File::open(&offline).unwrap()).unwrap();
    for name in ["ppt/charts/chart2.xml", "ppt/charts/_rels/chart2.xml.rels"] {
        let mut content = String::new();
        zip.by_name(name)
            .unwrap()
            .read_to_string(&mut content)
            .unwrap();
        assert!(
            !content.contains("externalData")
                && !content.contains("missing.xlsx")
                && !content.contains("External"),
            "{content}"
        );
    }
    drop(zip);
    chart_links::restore(&plan, &offline, &restored, "pptx").unwrap();
    let mut zip = zip::ZipArchive::new(File::open(&restored).unwrap()).unwrap();
    let mut chart = String::new();
    zip.by_name("ppt/charts/chart2.xml")
        .unwrap()
        .read_to_string(&mut chart)
        .unwrap();
    let mut relation = String::new();
    zip.by_name("ppt/charts/_rels/chart2.xml.rels")
        .unwrap()
        .read_to_string(&mut relation)
        .unwrap();
    assert!(
        chart.contains("externalData")
            && chart.contains("<c:v>12</c:v>")
            && chart.contains("<c:v>34</c:v>")
    );
    assert!(relation.contains("file:///C:/missing.xlsx") && relation.contains("External"));
    drop(zip);
    let second = directory.join("second.pptx");
    let plan2 = chart_links::prepare(&restored, &second, "pptx").unwrap();
    assert!(!plan2.is_empty());
    for file in [source, offline, restored, second] {
        std::fs::remove_file(file).unwrap();
    }
    std::fs::remove_dir(directory).unwrap();
}

#[test]
fn bug022_offline_save_conflict_keeps_edited_copy() {
    let directory =
        std::env::temp_dir().join(format!("nestcraft-offline-test-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&directory).unwrap();
    let source = directory.join("source.pptx");
    let offline = directory.join("offline.pptx");
    let output = directory.join("output.pptx");
    let host = cached_external_chart("file:///C:/missing.xlsx", "oleObject", "External", true);
    std::fs::write(&source, host.bytes()).unwrap();
    let plan = chart_links::prepare(&source, &offline, "pptx").unwrap();
    let changed = Package::new("pptx").bytes();
    std::fs::write(&offline, &changed).unwrap();
    assert!(chart_links::restore(&plan, &offline, &output, "pptx")
        .unwrap_err()
        .contains("原件未覆盖"));
    assert_eq!(std::fs::read(&offline).unwrap(), changed);
    assert!(!output.exists());
    for file in [source, offline] {
        std::fs::remove_file(file).unwrap();
    }
    std::fs::remove_dir(directory).unwrap();
}

#[test]
fn bug022_saved_missing_points_and_duplicate_charts_keep_their_own_links() {
    let directory = std::env::temp_dir().join(format!("nestcraft-gap-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&directory).unwrap();
    let source = directory.join("source.pptx");
    let offline = directory.join("offline.pptx");
    let saved = directory.join("saved.pptx");
    let restored = directory.join("restored.pptx");
    let mut host = cached_external_chart("file:///C:/first.xlsx", "oleObject", "External", true);
    let chart = host
        .0
        .iter()
        .find(|(name, _)| name == "ppt/charts/chart2.xml")
        .unwrap()
        .1
        .clone();
    let chart = String::from_utf8(chart)
        .unwrap()
        .replace("<c:v>12</c:v>", "<c:v>#N/A</c:v>");
    for number in [1, 2] {
        host.put(&format!("ppt/charts/chart{number}.xml"), &chart);
        host.put(&format!("ppt/charts/_rels/chart{number}.xml.rels"), format!(
            r#"<Relationships><Relationship Id="rId1" Type="{REL}oleObject" Target="file:///C:/book{number}.xlsx" TargetMode="External"/></Relationships>"#
        ));
    }
    let slide = |swap: bool| {
        let mut xml = String::from(
            r#"<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:cSld><p:spTree>"#,
        );
        for number in [1, 2] {
            let relation = if swap { 3 - number } else { number };
            xml.push_str(&format!(r#"<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr name="same-name"/></p:nvGraphicFramePr><p:xfrm><a:off x="{}" y="200"/><a:ext cx="1000" cy="800"/></p:xfrm><a:graphic><a:graphicData><c:chart r:id="rChart{relation}"/></a:graphicData></a:graphic></p:graphicFrame>"#, number * 100));
        }
        xml.push_str("</p:spTree></p:cSld></p:sld>");
        xml
    };
    host.put("ppt/slides/slide1.xml", slide(false));
    host.put("ppt/slides/_rels/slide1.xml.rels", format!(r#"<Relationships><Relationship Id="rChart1" Type="{REL}chart" Target="../charts/chart1.xml"/><Relationship Id="rChart2" Type="{REL}chart" Target="../charts/chart2.xml"/></Relationships>"#));
    std::fs::write(&source, host.bytes()).unwrap();
    let plan = chart_links::prepare(&source, &offline, "pptx").unwrap();
    let mut archive = zip::ZipArchive::new(File::open(&offline).unwrap()).unwrap();
    let mut edited = Package(Vec::new());
    for index in 0..archive.len() {
        let mut entry = archive.by_index(index).unwrap();
        let name = entry.name().to_string();
        let mut data = Vec::new();
        entry.read_to_end(&mut data).unwrap();
        if name.starts_with("ppt/charts/") && name.ends_with(".xml") {
            data = String::from_utf8(data)
                .unwrap()
                .replace(
                    "<c:pt idx=\"0\"><c:v>#N/A</c:v></c:pt>",
                    "<c:pt idx=\"0\"/>",
                )
                .into_bytes();
        }
        edited.put(&name, data);
    }
    drop(archive);
    edited.put("ppt/slides/slide1.xml", slide(true));
    std::fs::write(&saved, edited.bytes()).unwrap();
    chart_links::restore(&plan, &saved, &restored, "pptx").unwrap();
    let mut archive = zip::ZipArchive::new(File::open(&restored).unwrap()).unwrap();
    for number in [1, 2] {
        let mut relations = String::new();
        archive
            .by_name(&format!("ppt/charts/_rels/chart{number}.xml.rels"))
            .unwrap()
            .read_to_string(&mut relations)
            .unwrap();
        assert!(relations.contains(&format!("file:///C:/book{}.xlsx", 3 - number)));
        let mut chart = String::new();
        archive
            .by_name(&format!("ppt/charts/chart{number}.xml"))
            .unwrap()
            .read_to_string(&mut chart)
            .unwrap();
        assert!(chart.contains("<c:v>#N/A</c:v>"));
    }
    drop(archive);
    let no_positions: Vec<_> = edited
        .0
        .iter()
        .filter(|(name, _)| !name.starts_with("ppt/slides/"))
        .cloned()
        .collect();
    std::fs::write(&saved, Package(no_positions).bytes()).unwrap();
    assert!(chart_links::restore(&plan, &saved, &restored, "pptx")
        .unwrap_err()
        .contains("原件未覆盖"));
    edited.put("ppt/slides/slide1.xml", slide(true));
    for (name, bytes) in &mut edited.0 {
        if name.starts_with("ppt/charts/") && name.ends_with(".xml") {
            *bytes = String::from_utf8(bytes.clone())
                .unwrap()
                .replace("<c:v>34</c:v>", "<c:v>35</c:v>")
                .into_bytes();
        }
    }
    std::fs::write(&saved, edited.bytes()).unwrap();
    assert!(chart_links::restore(&plan, &saved, &restored, "pptx")
        .unwrap_err()
        .contains("原件未覆盖"));
    for file in [source, offline, saved, restored] {
        std::fs::remove_file(file).unwrap();
    }
    std::fs::remove_dir(directory).unwrap();
}

#[test]
#[ignore = "需要BUG022_USER_SNAPSHOT指定失败会话只读快照，仅在隔离副本复核"]
fn bug022_user_external_chart_snapshot_is_offline_compatible() {
    let source = std::env::var("BUG022_USER_SNAPSHOT").expect("只读会话快照");
    let offline = openxml_parts::EmbeddedTemp::new().unwrap();
    let plan = chart_links::prepare(Path::new(&source), offline.path(), "pptx").unwrap();
    assert!(!plan.is_empty());
    super::check_office(&mut File::open(offline.path()).unwrap(), "pptx").unwrap();
}

#[test]
fn bug022_embedded_workbook_external_formulas_use_values_and_restore_original() {
    let mut book = Package::new("xlsx");
    book.put("xl/workbook.xml",br#"<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><externalReferences><externalReference r:id="rLink"/></externalReferences></workbook>"#);
    book.put("xl/_rels/workbook.xml.rels",format!(r#"<Relationships><Relationship Id="rLink" Type="{REL}externalLink" Target="externalLinks/externalLink1.xml"/></Relationships>"#));
    book.put("xl/externalLinks/externalLink1.xml",br#"<externalLink xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><externalBook r:id="rPath"><sheetNames><sheetName val="Sheet1"/></sheetNames></externalBook></externalLink>"#);
    book.put("xl/externalLinks/_rels/externalLink1.xml.rels",format!(r#"<Relationships><Relationship Id="rPath" Type="{REL}externalLinkPath" Target="file:///C:/never-open.xlsx" TargetMode="External"/></Relationships>"#));
    book.put("xl/worksheets/sheet1.xml",br#"<worksheet><sheetData><row r="1"><c r="A1"><f>[1]Sheet1!A1</f><v>12</v></c></row></sheetData></worksheet>"#);
    let original_book = book.bytes();
    let mut host = chart_host("pptx", &original_book);
    let cached = cached_external_chart("file:///C:/unused.xlsx", "oleObject", "External", true);
    let chart = cached
        .0
        .iter()
        .find(|(name, _)| name == "ppt/charts/chart2.xml")
        .unwrap();
    host.put(
        "ppt/charts/chart1.xml",
        String::from_utf8(chart.1.clone())
            .unwrap()
            .replace("rId1", "rData"),
    );
    check(&host.bytes(), "pptx").unwrap();
    let directory = std::env::temp_dir().join(format!("nestcraft-nested-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&directory).unwrap();
    let source = directory.join("source.pptx");
    let offline = directory.join("offline.pptx");
    let restored = directory.join("restored.pptx");
    std::fs::write(&source, host.bytes()).unwrap();
    let plan = chart_links::prepare(&source, &offline, "pptx").unwrap();
    assert!(!plan.is_empty());
    let path = "ppt/embeddings/Microsoft_Office_Excel_2007____.xlsx";
    let mut zip = zip::ZipArchive::new(File::open(&offline).unwrap()).unwrap();
    let mut bytes = Vec::new();
    zip.by_name(path).unwrap().read_to_end(&mut bytes).unwrap();
    drop(zip);
    let mut nested = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
    assert!(!nested
        .file_names()
        .any(|name| name.contains("externalLink")));
    let mut sheet = String::new();
    nested
        .by_name("xl/worksheets/sheet1.xml")
        .unwrap()
        .read_to_string(&mut sheet)
        .unwrap();
    assert!(!sheet.contains("<f>") && sheet.contains("<v>12</v>"));
    drop(nested);
    chart_links::restore(&plan, &offline, &restored, "pptx").unwrap();
    let mut zip = zip::ZipArchive::new(File::open(&restored).unwrap()).unwrap();
    let mut actual = Vec::new();
    zip.by_name(path).unwrap().read_to_end(&mut actual).unwrap();
    drop(zip);
    assert_eq!(actual, original_book);
    for file in [source, offline, restored] {
        std::fs::remove_file(file).unwrap();
    }
    std::fs::remove_dir(directory).unwrap();
}

/// CR-142 第 3 条：合法 CFB 结构的 OLE 对象构造器（512 字节头 + 若干扇区）。

#[test]
#[ignore = "CR142_OLE_NATIVE指向隔离转换器与合成样件目录；仅测试内核转换，不代表桌面签名保存"]
fn cr142_ole_native_roundtrip() {
    let dir = std::path::PathBuf::from(std::env::var("CR142_OLE_NATIVE").unwrap());
    let converter = dir.join("converter/x2t.exe");
    assert!(converter.is_file());
    for (format, root, bin_format, file_format) in [
        ("docx", "word", 8193, 65),
        ("pptx", "ppt", 8195, 129),
        ("xlsx", "xl", 8194, 257),
    ] {
        let host = dir.join(format!("host.{format}"));
        let mut p = unpack(&host);
        p.put(&format!("{root}/embeddings/oleObject1.bin"), cfb(2));
        std::fs::write(&host, p.bytes()).unwrap();
        let before = std::fs::read(&host).unwrap();
        let offline = dir.join(format!("offline.{format}"));
        let plan = chart_links::prepare(&host, &offline, format).unwrap();
        let bin = dir.join(format!("Editor-{format}.bin"));
        let saved = dir.join(format!("kernel-saved.{format}"));
        for (stage, input, output, ft) in [
            ("open", offline.as_path(), bin.as_path(), bin_format),
            ("save", bin.as_path(), saved.as_path(), file_format),
        ] {
            let params = dir.join(format!("params-{format}-{stage}.xml"));
            let temp = dir.join(format!("temp-{}", uuid::Uuid::new_v4().simple()));
            std::fs::create_dir(&temp).unwrap();
            let esc = |p: &Path| {
                p.to_str()
                    .unwrap()
                    .replace('&', "&amp;")
                    .replace('<', "&lt;")
            };
            std::fs::write(&params,format!("<TaskQueueDataConvert><m_sFileFrom>{}</m_sFileFrom><m_sFileTo>{}</m_sFileTo><m_nFormatTo>{ft}</m_nFormatTo><m_sFontDir>{}</m_sFontDir><m_sAllFontsPath>{}</m_sAllFontsPath><m_sTempDir>{}</m_sTempDir><m_bDontSaveAdditional>true</m_bDontSaveAdditional></TaskQueueDataConvert>",esc(input),esc(output),esc(&dir.join("fonts")),esc(&dir.join("converter/AllFonts.js")),esc(&temp))).unwrap();
            let result = std::process::Command::new(&converter)
                .arg(&params)
                .current_dir(dir.join("converter"))
                .env("TEMP", dir.join("temp"))
                .env("TMP", dir.join("temp"))
                .output()
                .unwrap();
            eprintln!(
                "native {format} {stage} status={} bytes={}",
                result.status,
                std::fs::metadata(output).map(|m| m.len()).unwrap_or(0)
            );
            assert!(
                result.status.success(),
                "{}",
                String::from_utf8_lossy(&result.stderr)
            );
            assert!(output.is_file());
        }
        let restored = dir.join(format!("restored.{format}"));
        chart_links::restore(&plan, &saved, &restored, format).unwrap();
        let restored_package = unpack(&restored);
        assert_eq!(
            restored_package
                .0
                .iter()
                .find(|(n, _)| n == &format!("{root}/embeddings/oleObject1.bin"))
                .unwrap()
                .1,
            cfb(2)
        );
        let reopened = dir.join(format!("reopened.{format}"));
        chart_links::prepare(&restored, &reopened, format).unwrap();
        assert_eq!(std::fs::read(&host).unwrap(), before);
        let reopen_bin = dir.join(format!("Reopened-{format}.bin"));
        let params = dir.join(format!("params-{format}-reopen.xml"));
        let esc = |p: &Path| {
            p.to_str()
                .unwrap()
                .replace('&', "&amp;")
                .replace('<', "&lt;")
        };
        let temp = dir.join(format!("reopen-temp-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir(&temp).unwrap();
        let original_params =
            std::fs::read_to_string(dir.join(format!("params-{format}-open.xml"))).unwrap();
        let mut xml = original_params
            .replace(&esc(&offline), &esc(&reopened))
            .replace(&esc(&bin), &esc(&reopen_bin));
        let start = xml.find("<m_sTempDir>").unwrap() + 12;
        let end = xml[start..].find("</m_sTempDir>").unwrap() + start;
        xml.replace_range(start..end, &esc(&temp));
        std::fs::write(&params, xml).unwrap();
        let result = std::process::Command::new(&converter)
            .arg(params)
            .current_dir(dir.join("converter"))
            .output()
            .unwrap();
        eprintln!(
            "native {format} reopen status={} bytes={}",
            result.status,
            std::fs::metadata(&reopen_bin).map(|m| m.len()).unwrap_or(0)
        );
        assert!(result.status.success());
        assert!(reopen_bin.is_file());
    }
}

fn cfb(_sectors: usize) -> Vec<u8> {
    let mut object = cfb::CompoundFile::create(Cursor::new(Vec::new())).unwrap();
    let biff = [
        0x09, 0x08, 0x08, 0x00, 0x00, 0x06, 0x05, 0x00, 0xbb, 0x0d, 0xcc, 0x07, 0x0a, 0x00, 0x00,
        0x00,
    ];
    object
        .create_stream("/Workbook")
        .unwrap()
        .write_all(&biff)
        .unwrap();
    object.into_inner().into_inner()
}
fn ole_host(format: &str) -> Package {
    let mut host = Package::new(format);
    let (root, source, body, target) = match format {
        "docx" => (
            "word",
            "word/document.xml",
            r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:r><w:t>before</w:t></w:r><w:r><w:object><o:OLEObject Type="Embed" ProgID="Excel.Sheet.8" r:id="ole1"/></w:object></w:r><w:r><w:t>after</w:t></w:r></w:p><w:sectPr/></w:body></w:document>"#,
            "embeddings/oleObject1.bin",
        ),
        "pptx" => (
            "ppt",
            "ppt/slides/slide1.xml",
            r#"<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:cSld><p:spTree><p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="2" name="Object"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="100" y="200"/><a:ext cx="3000000" cy="900000"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/presentationml/2006/ole"><p:oleObj r:id="ole1" progId="Excel.Sheet.8"><p:embed/></p:oleObj></a:graphicData></a:graphic></p:graphicFrame></p:spTree></p:cSld></p:sld>"#,
            "../embeddings/oleObject1.bin",
        ),
        _ => (
            "xl",
            "xl/worksheets/sheet1.xml",
            r#"<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>before</t></is></c></row></sheetData><oleObjects><oleObject progId="Excel.Sheet.8" shapeId="2" r:id="ole1"><objectPr><anchor><from><col>1</col><colOff>0</colOff><row>2</row><rowOff>0</rowOff></from><to><col>4</col><colOff>0</colOff><row>5</row><rowOff>0</rowOff></to></anchor></objectPr></oleObject></oleObjects></worksheet>"#,
            "../embeddings/oleObject1.bin",
        ),
    };
    let name = format!("{root}/embeddings/oleObject1.bin");
    host.put(&name, cfb(2));
    host.declaration(
        &name,
        "application/vnd.openxmlformats-officedocument.oleObject",
    );
    host.put(source, body);
    let (parent, file) = source.rsplit_once('/').unwrap();
    host.put(&format!("{parent}/_rels/{file}.rels"),format!(r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="ole1" Type="{REL}oleObject" Target="{target}"/></Relationships>"#));
    host
}
#[test]
fn cr142_ole_objects_open_in_all_three_formats() {
    for format in ["docx", "pptx", "xlsx"] {
        check(&ole_host(format).bytes(), format).unwrap();
    }
}
#[test]
fn cr142_disguised_ole_is_still_rejected() {
    for (format, root) in [("docx", "word"), ("pptx", "ppt"), ("xlsx", "xl")] {
        let mut host = ole_host(format);
        host.put(
            &format!("{root}/embeddings/oleObject1.bin"),
            b"not compound",
        );
        assert!(check(&host.bytes(), format).unwrap_err().contains("OLE"));
    }
}
#[test]
fn cr142_macro_with_ole_is_still_rejected() {
    let mut host = ole_host("docx");
    host.put("word/vbaProject.bin", b"macro");
    assert!(check(&host.bytes(), "docx").unwrap_err().contains("宏"));
}
fn unpack(path: &Path) -> Package {
    let mut zip = zip::ZipArchive::new(File::open(path).unwrap()).unwrap();
    let mut p = Package(Vec::new());
    for i in 0..zip.len() {
        let mut f = zip.by_index(i).unwrap();
        let mut data = Vec::new();
        f.read_to_end(&mut data).unwrap();
        p.put(f.name(), data);
    }
    p
}
#[test]
fn cr142_ole_is_deactivated_for_kernel_and_restored_on_save() {
    for (format, root) in [("docx", "word"), ("pptx", "ppt"), ("xlsx", "xl")] {
        let host = ole_host(format);
        let dir = std::env::temp_dir().join(format!("nestcraft-ole-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&dir).unwrap();
        let source = dir.join(format!("source.{format}"));
        let offline = dir.join(format!("offline.{format}"));
        let saved = dir.join(format!("saved.{format}"));
        let restored = dir.join(format!("restored.{format}"));
        let original = host.bytes();
        std::fs::write(&source, &original).unwrap();
        let plan = chart_links::prepare(&source, &offline, format).unwrap();
        assert!(!plan.is_empty());
        let mut edited = unpack(&offline);
        assert!(!edited
            .0
            .iter()
            .any(|(n, _)| n == &format!("{root}/embeddings/oleObject1.bin")));
        assert!(edited
            .0
            .iter()
            .any(|(_, b)| String::from_utf8_lossy(b).contains("嵌入式对象 · 暂不支持预览")));
        for (_, b) in &edited.0 {
            assert!(
                !String::from_utf8_lossy(b).contains(r#"progId="Excel"#)
                    && !String::from_utf8_lossy(b).contains(r#"ProgID="Excel"#)
            );
        }
        for (_, b) in &mut edited.0 {
            *b = String::from_utf8_lossy(b)
                .replace(">before<", ">edited body<")
                .into_bytes();
        }
        std::fs::write(&saved, edited.bytes()).unwrap();
        chart_links::restore(&plan, &saved, &restored, format).unwrap();
        let restored_package = unpack(&restored);
        assert_eq!(
            restored_package
                .0
                .iter()
                .find(|(n, _)| n == &format!("{root}/embeddings/oleObject1.bin"))
                .unwrap()
                .1,
            cfb(2)
        );
        if format != "pptx" {
            assert!(restored_package
                .0
                .iter()
                .any(|(_, b)| String::from_utf8_lossy(b).contains("edited body")));
        }
        check(&std::fs::read(&restored).unwrap(), format).unwrap();
        assert_eq!(std::fs::read(&source).unwrap(), original);
        let second = dir.join(format!("second.{format}"));
        assert!(!chart_links::prepare(&restored, &second, format)
            .unwrap()
            .is_empty());
        for f in [source, offline, saved, restored, second] {
            std::fs::remove_file(f).unwrap();
        }
        std::fs::remove_dir(dir).unwrap();
    }
}
