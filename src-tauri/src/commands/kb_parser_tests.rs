use super::*;
use std::io::Write;
fn package(entries: &[(&str, &str)]) -> Vec<u8> {
    let mut w = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    for (n, t) in entries {
        w.start_file(*n, zip::write::SimpleFileOptions::default())
            .unwrap();
        w.write_all(t.as_bytes()).unwrap();
    }
    w.finish().unwrap().into_inner()
}
const W: &str = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const X: &str = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const P: &str = "http://schemas.openxmlformats.org/presentationml/2006/main";
const A: &str = "http://schemas.openxmlformats.org/drawingml/2006/main";
const R: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const REL: &str = "http://schemas.openxmlformats.org/package/2006/relationships";
#[test]
fn ooxml_chinese_docx_paragraphs_and_boundaries() {
    let body=format!("<w:document xmlns:w='{W}' xmlns:evil='urn:evil'><w:body><w:p><w:r><w:t>中文知识库</w:t><evil:t>不得混入</evil:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>表格正文</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>");
    let b = package(&[
        ("[Content_Types].xml", "<Types/>"),
        ("word/document.xml", &body),
    ]);
    let p = ooxml(&b, "docx", &AtomicBool::new(false)).unwrap();
    assert_eq!(p.blocks.len(), 2);
    assert!(p.blocks[1].text.contains("表格正文"));
    assert!(!p.blocks[0].text.contains("不得混入"));
    assert_eq!(p.blocks[1].start, p.blocks[0].end);
    assert_eq!(p.blocks[0].locator["paragraphOrdinal"], 1);
    assert!(p.warning.contains("而非cell"));
}
#[test]
fn xlsx_shared_inline_formula_and_cell_location() {
    let workbook=format!("<workbook xmlns='{X}' xmlns:rr='{R}'><sheets><sheet name='中文表' rr:id='s1'/></sheets></workbook>");
    let rel=format!("<Relationships xmlns='{REL}'><Relationship Id='s1' Target='worksheets/sheet1.xml'/></Relationships>");
    let shared = format!("<sst xmlns='{X}'><si><t>知识内容</t></si></sst>");
    let sheet=format!("<worksheet xmlns='{X}'><sheetData><row><c r='A1' t='s'><v>0</v></c><c r='B2'><f>1+1</f><v>2</v></c><c r='C3' t='inlineStr'><is><t>内联中文</t></is></c></row></sheetData></worksheet>");
    let b = package(&[
        ("[Content_Types].xml", "<Types/>"),
        ("xl/workbook.xml", &workbook),
        ("xl/_rels/workbook.xml.rels", &rel),
        ("xl/sharedStrings.xml", &shared),
        ("xl/worksheets/sheet1.xml", &sheet),
    ]);
    let p = ooxml(&b, "xlsx", &AtomicBool::new(false)).unwrap();
    assert_eq!(p.blocks[0].locator["sheetName"], "中文表");
    assert_eq!(p.blocks[1].locator["cellRange"], "B2");
    assert!(p.blocks[1].text.contains("[cached] 2"));
    assert!(p.blocks[2].text.contains("内联中文"));
}
#[test]
fn pptx_preserves_relationship_order() {
    let presentation=format!("<p:presentation xmlns:p='{P}' xmlns:r='{R}'><p:sldIdLst><p:sldId r:id='second'/><p:sldId r:id='first'/></p:sldIdLst></p:presentation>");
    let rel=format!("<Relationships xmlns='{REL}'><Relationship Id='first' Target='slides/slide1.xml'/><Relationship Id='second' Target='slides/slide2.xml'/></Relationships>");
    let slide1=format!("<p:sld xmlns:p='{P}' xmlns:a='{A}'><p:sp><a:p><a:r><a:t>第一文件</a:t></a:r></a:p></p:sp></p:sld>");
    let slide2 = slide1.replace("第一文件", "演示顺序第一");
    let b = package(&[
        ("[Content_Types].xml", "<Types/>"),
        ("ppt/presentation.xml", &presentation),
        ("ppt/_rels/presentation.xml.rels", &rel),
        ("ppt/slides/slide1.xml", &slide1),
        ("ppt/slides/slide2.xml", &slide2),
    ]);
    let p = ooxml(&b, "pptx", &AtomicBool::new(false)).unwrap();
    assert!(p.blocks[0].text.contains("演示顺序第一"));
    assert_eq!(p.blocks[0].locator["slideOrdinal"], 1);
}
#[test]
fn hostile_xml_and_zip_are_rejected() {
    assert!(xml(b"<!DOCTYPE x [<!ENTITY e SYSTEM 'file:///private'>]><x/>").is_err());
    let b = package(&[("../evil.xml", "<evil/>")]);
    assert!(ooxml(&b, "docx", &AtomicBool::new(false)).is_err());
    assert!(pdf(b"%PDF-1.4 broken", &AtomicBool::new(false)).is_err());
}
#[test]
fn namespace_alias_and_foreign_text() {
    let root=xml(format!("<z:document xmlns:z='{W}'><z:p><z:t>可信</z:t><z:t xmlns:z='urn:foreign'>伪造</z:t></z:p></z:document>").as_bytes()).unwrap();
    assert_eq!(root.nodes("w", "p")[0].texts(), "可信");
}
// Fully synthetic PDF with Type0 font and ToUnicode mapping; no system/user font access.
pub(super) fn synthetic_pdf(text: bool) -> Vec<u8> {
    use lopdf::{dictionary, Document, Object, Stream};
    let mut doc = Document::with_version("1.4");
    let content = if text {
        "BT /F1 12 Tf 20 50 Td <00010002> Tj ET"
    } else {
        ""
    };
    let cmap=b"/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def /CMapName /Test def /CMapType 2 def 1 begincodespacerange <0000> <FFFF> endcodespacerange 2 beginbfchar <0001> <4E2D> <0002> <6587> endbfchar endcmap CMapName currentdict /CMap defineresource pop end end";
    doc.objects.insert(
        (1, 0),
        dictionary! {"Type"=>"Catalog","Pages"=>(2,0)}.into(),
    );
    doc.objects.insert(
        (2, 0),
        dictionary! {"Type"=>"Pages","Kids"=>vec![Object::Reference((3,0))],"Count"=>1}.into(),
    );
    doc.objects.insert((3,0),dictionary!{"Type"=>"Page","Parent"=>(2,0),"MediaBox"=>vec![0.into(),0.into(),200.into(),100.into()],"Resources"=>dictionary!{"Font"=>dictionary!{"F1"=>(5,0)}},"Contents"=>(4,0)}.into());
    doc.objects.insert(
        (4, 0),
        Stream::new(dictionary! {}, content.as_bytes().to_vec()).into(),
    );
    doc.objects.insert((5,0),dictionary!{"Type"=>"Font","Subtype"=>"Type0","BaseFont"=>"Test","Encoding"=>"Identity-H","DescendantFonts"=>vec![Object::Reference((6,0))],"ToUnicode"=>(7,0)}.into());
    doc.objects.insert((6,0),dictionary!{"Type"=>"Font","Subtype"=>"CIDFontType2","BaseFont"=>"Test","CIDSystemInfo"=>dictionary!{"Registry"=>Object::string_literal("Adobe"),"Ordering"=>Object::string_literal("Identity"),"Supplement"=>0},"DW"=>1000,"CIDToGIDMap"=>"Identity","FontDescriptor"=>(8,0)}.into());
    doc.objects
        .insert((7, 0), Stream::new(dictionary! {}, cmap.to_vec()).into());
    doc.objects.insert((8,0),dictionary!{"Type"=>"FontDescriptor","FontName"=>"Test","Flags"=>4,"FontBBox"=>vec![0.into(),(-200).into(),1000.into(),900.into()],"ItalicAngle"=>0,"Ascent"=>900,"Descent"=>-200,"CapHeight"=>700,"StemV"=>80}.into());
    doc.max_id = 8;
    doc.trailer.set("Root", (1, 0));
    let mut out = vec![];
    doc.save_to(&mut out).unwrap();
    out
}
#[test]
fn pdf_chinese_text_layer_and_page_locator() {
    let p = pdf(&synthetic_pdf(true), &AtomicBool::new(false)).unwrap();
    assert!(p.blocks[0].text.contains("中文"));
    assert_eq!(p.blocks[0].locator["pageOrdinal"], 1);
    assert_eq!(p.blocks[0].start, 0);
    assert_eq!(p.blocks[0].end, p.blocks[0].text.len() as u64);
    assert!(pdf(&synthetic_pdf(false), &AtomicBool::new(false))
        .unwrap()
        .blocks
        .is_empty());
}
pub(super) fn test_docx() -> Vec<u8> {
    package(&[("[Content_Types].xml","<Types/>"),("word/document.xml",&format!("<w:document xmlns:w='{W}'><w:body><w:p><w:r><w:t>中文知识库</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>表格正文</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>"))])
}
#[test]
fn pdf_two_pages_and_encrypted_document_are_truthful() {
    let mut doc = pdf_extract::Document::load_mem(&synthetic_pdf(true)).unwrap();
    let page = doc.get_object((3, 0)).unwrap().clone();
    let second = doc.add_object(page);
    let pages = doc.get_dictionary_mut((2, 0)).unwrap();
    pages.set(
        "Kids",
        vec![
            pdf_extract::Object::Reference((3, 0)),
            pdf_extract::Object::Reference(second),
        ],
    );
    pages.set("Count", 2);
    let mut bytes = vec![];
    doc.save_to(&mut bytes).unwrap();
    let p = pdf(&bytes, &AtomicBool::new(false)).unwrap();
    assert_eq!(p.blocks.len(), 2);
    assert_eq!(p.blocks[1].locator["pageOrdinal"], 2);
    assert_eq!(p.blocks[1].start, p.blocks[0].end);
    doc.trailer.set(
        "ID",
        vec![
            pdf_extract::Object::string_literal("synthetic-id"),
            pdf_extract::Object::string_literal("synthetic-id"),
        ],
    );
    let state = pdf_extract::EncryptionState::try_from(pdf_extract::EncryptionVersion::V1 {
        document: &doc,
        owner_password: "owner",
        user_password: "user",
        permissions: pdf_extract::Permissions::all(),
    })
    .unwrap();
    doc.encrypt(&state).unwrap();
    let mut encrypted = vec![];
    doc.save_to(&mut encrypted).unwrap();
    let p = pdf(&encrypted, &AtomicBool::new(false)).unwrap();
    assert_eq!(p.coverage, "unsupported");
    assert!(p.warning.contains("ENCRYPTED"));
    assert!(p.blocks.is_empty());
}
#[test]
fn pdf_image_only_has_no_text_and_no_ocr_claim() {
    let mut doc = pdf_extract::Document::load_mem(&synthetic_pdf(false)).unwrap();
    let image=doc.add_object(pdf_extract::Stream::new(pdf_extract::dictionary!{"Type"=>"XObject","Subtype"=>"Image","Width"=>1,"Height"=>1,"ColorSpace"=>"DeviceRGB","BitsPerComponent"=>8},vec![0,0,0]));
    let stream = doc.add_object(pdf_extract::Stream::new(
        pdf_extract::Dictionary::new(),
        b"q 100 0 0 100 0 0 cm /Scan Do Q".to_vec(),
    ));
    let page = doc.get_dictionary_mut((3, 0)).unwrap();
    page.set(
        "Resources",
        pdf_extract::dictionary! {"XObject"=>pdf_extract::dictionary!{"Scan"=>image}},
    );
    page.set("Contents", stream);
    let mut bytes = vec![];
    doc.save_to(&mut bytes).unwrap();
    let temp = std::env::temp_dir().join(format!("cr117-scan-{}.pdf", uuid::Uuid::new_v4()));
    std::fs::write(&temp, bytes).unwrap();
    let parsed = parse(
        &mut File::open(&temp).unwrap(),
        "scan.pdf",
        &AtomicBool::new(false),
    )
    .unwrap();
    std::fs::remove_file(&temp).unwrap();
    assert!(parsed.blocks.is_empty());
    assert_eq!(parsed.coverage, "metadata_only");
    assert!(parsed.warning.contains("未执行OCR"));
}
#[test]
fn zip_expansion_and_entry_limits_are_enforced() {
    let huge = "x".repeat(16 * 1024 * 1024 + 1);
    let bytes = package(&[
        ("[Content_Types].xml", "<Types/>"),
        ("word/document.xml", &huge),
    ]);
    assert!(ooxml(&bytes, "docx", &AtomicBool::new(false))
        .unwrap_err()
        .contains("PARSER_LIMIT"));
    let piece = "x".repeat(14 * 1024 * 1024);
    let bytes = package(&[
        ("a.bin", &piece),
        ("b.bin", &piece),
        ("c.bin", &piece),
        ("d.bin", &piece),
        ("e.bin", &piece),
    ]);
    assert!(ooxml(&bytes, "docx", &AtomicBool::new(false))
        .unwrap_err()
        .contains("PARSER_LIMIT"));
}
#[test]
fn xml_character_references_are_preserved_and_cancellation_propagates() {
    let body = format!("<w:p xmlns:w='{W}'><w:t>A&amp;B&#x4E2D;&#25991;</w:t></w:p>");
    assert_eq!(
        xml(body.as_bytes()).unwrap().nodes("w", "p")[0].texts(),
        "A&B中文"
    );
    assert_eq!(
        xml_cancel(body.as_bytes(), &AtomicBool::new(true)).unwrap_err(),
        "CANCELLED"
    );
    let bytes = test_docx();
    assert_eq!(
        ooxml(&bytes, "docx", &AtomicBool::new(true)).unwrap_err(),
        "CANCELLED"
    );
}
#[test]
fn cancelled_parse_is_not_publishable_metadata() {
    let temp = std::env::temp_dir().join(format!("cr117-parser-{}.pdf", uuid::Uuid::new_v4()));
    std::fs::write(&temp, synthetic_pdf(true)).unwrap();
    let result = parse(
        &mut File::open(&temp).unwrap(),
        "synthetic.pdf",
        &AtomicBool::new(true),
    );
    std::fs::remove_file(&temp).unwrap();
    assert_eq!(result.unwrap_err(), "CANCELLED");
}

// CR-142: OPC internal relationship targets are package URIs, not OS file paths.
#[test]
fn cr142_xlsx_package_root_relationship_reaches_public_parser() {
    let workbook = format!("<workbook xmlns='{X}' xmlns:r='{R}'><sheets><sheet name='原生证据' r:id='rId1'/></sheets></workbook>");
    let relations = format!("<Relationships xmlns='{REL}'><Relationship Id='rId1' Type='{R}/worksheet' Target='/xl/worksheets/sheet1.xml'/></Relationships>");
    let sheet = format!("<worksheet xmlns='{X}'><sheetData><row r='1'><c r='A1' t='inlineStr'><is><t>数据卡片是指保留原始单元格来源并明确口径的记录。</t></is></c></row></sheetData></worksheet>");
    let types = "<Types xmlns='http://schemas.openxmlformats.org/package/2006/content-types'><Default Extension='rels' ContentType='application/vnd.openxmlformats-package.relationships+xml'/><Default Extension='xml' ContentType='application/xml'/><Override PartName='/xl/workbook.xml' ContentType='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml'/><Override PartName='/xl/worksheets/sheet1.xml' ContentType='application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml'/></Types>";
    let root_rel = format!("<Relationships xmlns='{REL}'><Relationship Id='rId1' Type='{R}/officeDocument' Target='xl/workbook.xml'/></Relationships>");
    let bytes = package(&[
        ("[Content_Types].xml", types),
        ("_rels/.rels", &root_rel),
        ("xl/workbook.xml", &workbook),
        ("xl/_rels/workbook.xml.rels", &relations),
        ("xl/worksheets/sheet1.xml", &sheet),
    ]);
    let temp = std::env::temp_dir().join(format!("cr142-root-{}.xlsx", uuid::Uuid::new_v4()));
    std::fs::write(&temp, bytes).unwrap();
    let parsed = parse(
        &mut File::open(&temp).unwrap(),
        "root.xlsx",
        &AtomicBool::new(false),
    )
    .unwrap();
    std::fs::remove_file(&temp).unwrap();
    assert_eq!(parsed.coverage, "text_ready", "{}", parsed.warning);
    assert_eq!(parsed.blocks.len(), 1);
    assert!(parsed.blocks[0]
        .text
        .contains("数据卡片是指保留原始单元格来源"));
    assert_eq!(
        parsed.blocks[0].locator["partUri"],
        "xl/worksheets/sheet1.xml"
    );
    assert_eq!(parsed.blocks[0].locator["sheetName"], "原生证据");
    assert_eq!(parsed.blocks[0].locator["cellRange"], "A1");
}
#[test]
fn cr142_internal_targets_normalize_relative_and_package_root_uris() {
    for (base, value, expected) in [
        (
            "xl/workbook.xml",
            "worksheets/sheet1.xml",
            "xl/worksheets/sheet1.xml",
        ),
        (
            "xl/workbook.xml",
            "/xl/worksheets/sheet1.xml",
            "xl/worksheets/sheet1.xml",
        ),
        (
            "xl/workbook.xml",
            "./worksheets/../worksheets/sheet1.xml",
            "xl/worksheets/sheet1.xml",
        ),
        (
            "ppt/presentation.xml",
            "/ppt/slides/slide1.xml",
            "ppt/slides/slide1.xml",
        ),
        (
            "xl/worksheets/sheet1.xml",
            "../sharedStrings.xml",
            "xl/sharedStrings.xml",
        ),
        (
            "xl/workbook.xml",
            "/xl/worksheets/../sharedStrings.xml",
            "xl/sharedStrings.xml",
        ),
    ] {
        assert_eq!(target(base, value).unwrap(), expected, "{base} -> {value}");
    }
}
#[test]
fn cr142_internal_targets_reject_external_empty_and_root_escape() {
    for value in [
        "",
        " ",
        "/",
        ".",
        "..",
        "/..",
        "/../secret.xml",
        "../../secret.xml",
        "//server/share.xml",
        "///xl/worksheets/sheet1.xml",
        "http://example.invalid/evil.xml",
        "https://example.invalid/evil.xml",
        "file:///secret.xml",
        "C:/secret.xml",
        "C:\\secret.xml",
        "xl\\worksheets\\sheet1.xml",
        "\0",
        "worksheets//sheet1.xml",
        "worksheets/",
        " /xl/worksheets/sheet1.xml",
    ] {
        assert!(
            target("xl/workbook.xml", value).is_err(),
            "must reject {value:?}"
        );
    }
}
#[test]
fn cr142_external_relationships_are_not_resolved_or_loaded() {
    let relation = format!("<Relationships xmlns='{REL}'><Relationship Id='internal' Target='/xl/worksheets/sheet1.xml'/><Relationship Id='remote' TargetMode='External' Target='https://example.invalid/private.xml'/><Relationship Id='local' TargetMode='External' Target='file:///private.xml'/></Relationships>");
    let mut parts = BTreeMap::new();
    parts.insert("xl/_rels/workbook.xml.rels".into(), relation.into_bytes());
    let resolved = relations(&parts, "xl/workbook.xml", &AtomicBool::new(false)).unwrap();
    assert_eq!(resolved.len(), 1);
    assert_eq!(resolved["internal"], "xl/worksheets/sheet1.xml");
    assert!(!resolved.contains_key("remote") && !resolved.contains_key("local"));
}
#[test]
fn cr142_package_root_relationship_never_reads_outside_zip() {
    let workbook = format!("<workbook xmlns='{X}' xmlns:r='{R}'><sheets><sheet name='合成' r:id='rId1'/></sheets></workbook>");
    let relation = format!("<Relationships xmlns='{REL}'><Relationship Id='rId1' Target='/outside-sheet.xml'/></Relationships>");
    let bytes = package(&[
        ("[Content_Types].xml", "<Types/>"),
        ("xl/workbook.xml", &workbook),
        ("xl/_rels/workbook.xml.rels", &relation),
    ]);
    let error = ooxml(&bytes, "xlsx", &AtomicBool::new(false)).unwrap_err();
    assert!(error.contains("缺少outside-sheet.xml"), "{error}");
}
