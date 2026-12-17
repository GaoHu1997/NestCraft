#[test]
fn cr142_ole_preview_dependency_dropped_by_kernel_is_restored_exactly() {
    let d = Dir::new();
    let src = d.p("source.docx");
    let offline = d.p("offline.docx");
    let draft = d.p("draft.docx");
    let output = d.p("restored.docx");
    let mut p = ole_host("docx");
    let b =
        p.0.iter_mut()
            .find(|(n, _)| n == "word/document.xml")
            .unwrap();
    b.1=String::from_utf8(b.1.clone()).unwrap().replace("<w:object>",r#"<w:object xmlns:v="urn:schemas-microsoft-com:vml"><v:shape><v:imagedata r:id="preview1"/></v:shape>"#).into_bytes();
    let b =
        p.0.iter_mut()
            .find(|(n, _)| n == "word/_rels/document.xml.rels")
            .unwrap();
    b.1=String::from_utf8(b.1.clone()).unwrap().replace("</Relationships>",&format!(r#"<Relationship Id="preview1" Type="{REL}image" Target="media/object.png"/></Relationships>"#)).into_bytes();
    let image = b"synthetic non-executable preview bytes";
    p.put("word/media/object.png", image);
    p.declaration("word/media/object.png", "image/png");
    std::fs::write(&src, p.bytes()).unwrap();
    let plan = chart_links::prepare(&src, &offline, "docx").unwrap();
    let mut p = unpack(&offline);
    p.0.retain(|(n, _)| n != "word/media/object.png");
    p.put(
        "word/_rels/document.xml.rels",
        r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>"#,
    );
    std::fs::write(&draft, p.bytes()).unwrap();
    chart_links::restore(&plan, &draft, &output, "docx").unwrap();
    let p = unpack(&output);
    assert!(p
        .0
        .iter()
        .any(|(n, b)| n.starts_with("word/media/nestcraft-ole-") && b == image));
    check(&p.bytes(), "docx").unwrap();
}
#[test]
fn cr142_ole_and_cached_external_chart_combine_without_lost_declarations() {
    let d = Dir::new();
    let src = d.p("source.pptx");
    let offline = d.p("offline.pptx");
    let output = d.p("restored.pptx");
    let mut p = ole_host("pptx");
    let chart = cached_external_chart(
        "https://example.invalid/inert.xlsx",
        "oleObject",
        "External",
        true,
    );
    for (n, b) in chart.0 {
        if n.starts_with("ppt/charts/") {
            p.put(&n, b);
        }
    }
    std::fs::write(&src, p.bytes()).unwrap();
    let plan = chart_links::prepare(&src, &offline, "pptx").unwrap();
    let off = unpack(&offline);
    assert!(off
        .0
        .iter()
        .all(|(_, b)| !String::from_utf8_lossy(b).contains("example.invalid")));
    chart_links::restore(&plan, &offline, &output, "pptx").unwrap();
    let p = unpack(&output);
    assert!(p
        .0
        .iter()
        .any(|(_, b)| String::from_utf8_lossy(b).contains("example.invalid")));
    assert!(p
        .0
        .iter()
        .any(|(n, b)| n == "ppt/embeddings/oleObject1.bin" && b == &cfb(2)));
}

use super::*;
#[test]
fn cr142_word_restore_inherited_and_existing_run_namespaces_are_not_duplicated() {
    let w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
    for own in [false, true] {
        let d = Dir::new();
        let source = d.p("source.docx");
        let offline = d.p("offline.docx");
        let restored = d.p("restored.docx");
        let mut p = ole_host("docx");
        let b =
            p.0.iter_mut()
                .find(|(n, _)| n == "word/document.xml")
                .unwrap();
        let mut text=String::from_utf8(b.1.clone()).unwrap().replacen("xmlns:w=", "xmlns:v=\"urn:schemas-microsoft-com:vml\" xmlns:w=",1).replace("<w:object>",r#"<w:object xmlns:v="urn:schemas-microsoft-com:vml"><v:shape style="width:96pt;height:48pt"/>"#);
        if own {
            text = text.replace("<w:r><w:object", &format!("<w:r xmlns:w=\"{w}\"><w:object"));
        }
        b.1 = text.into_bytes();
        let original = p.bytes();
        std::fs::write(&source, &original).unwrap();
        let plan = chart_links::prepare(&source, &offline, "docx").unwrap();
        chart_links::restore(&plan, &offline, &restored, "docx").unwrap();
        let actual = unpack(&restored);
        check(&actual.bytes(), "docx").unwrap();
        assert!(actual
            .0
            .iter()
            .any(|(_, b)| String::from_utf8_lossy(b).contains("width:96pt;height:48pt")));
        let name = "word/embeddings/oleObject1.bin";
        assert_eq!(
            actual.0.iter().find(|(n, _)| n == name).unwrap().1,
            p.0.iter().find(|(n, _)| n == name).unwrap().1
        );
        assert_eq!(std::fs::read(source).unwrap(), original);
    }
}

#[test]
#[ignore = "requires isolated CR142_OLE_NATIVE runtime and synthetic fixtures; never a compile-time requirement"]
fn cr142_small_word_ole_native_roundtrip_keeps_original_fragment() {
    let root =
        std::path::PathBuf::from(std::env::var("CR142_OLE_NATIVE").expect("isolated runtime root"));
    let source = root.join("small-source.docx");
    let offline = root.join("small-offline.docx");
    let native = root.join("small-Editor.bin");
    let saved = root.join("small-kernel-saved.docx");
    let restored = root.join("small-restored.docx");
    let mut p = unpack(&root.join("host.docx"));
    let document =
        p.0.iter_mut()
            .find(|(n, _)| n == "word/document.xml")
            .unwrap();
    document.1=String::from_utf8(document.1.clone()).unwrap().replace("<w:object>",r#"<w:object xmlns:v="urn:schemas-microsoft-com:vml"><v:shape style="width:96pt;height:48pt"/>"#).into_bytes();
    let original = p.bytes();
    std::fs::write(&source, &original).unwrap();
    let plan = chart_links::prepare(&source, &offline, "docx").unwrap();
    let convert = |input: &Path, output: &Path, format: u32, label: &str| {
        let temp = root.join(format!("small-temp-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir(&temp).unwrap();
        let params = root.join(format!("small-{label}.xml"));
        let esc = |p: &Path| p.to_str().unwrap().replace('&', "&amp;");
        std::fs::write(&params,format!("<TaskQueueDataConvert><m_sFileFrom>{}</m_sFileFrom><m_sFileTo>{}</m_sFileTo><m_nFormatTo>{format}</m_nFormatTo><m_sTempDir>{}</m_sTempDir><m_sAllFontsPath>{}</m_sAllFontsPath><m_bDontSaveAdditional>true</m_bDontSaveAdditional></TaskQueueDataConvert>",esc(input),esc(output),esc(&temp),esc(&root.join("converter/AllFonts.js")))).unwrap();
        let result = std::process::Command::new(root.join("converter/x2t.exe"))
            .arg(params)
            .current_dir(root.join("converter"))
            .output()
            .unwrap();
        eprintln!(
            "small native {label} exit={} bytes={}",
            result.status,
            std::fs::metadata(output).map(|m| m.len()).unwrap_or(0)
        );
        assert!(result.status.success());
    };
    convert(&offline, &native, 8193, "open");
    convert(&native, &saved, 65, "save");
    chart_links::restore(&plan, &saved, &restored, "docx").unwrap();
    let actual = unpack(&restored);
    assert!(actual
        .0
        .iter()
        .any(|(_, b)| String::from_utf8_lossy(b).contains("width:96pt;height:48pt")));
    let ole = "word/embeddings/oleObject1.bin";
    assert_eq!(
        actual.0.iter().find(|(n, _)| n == ole).unwrap().1,
        p.0.iter().find(|(n, _)| n == ole).unwrap().1
    );
    let reopened = root.join("small-reopened.docx");
    chart_links::prepare(&restored, &reopened, "docx").unwrap();
    convert(&reopened, &root.join("small-Reopened.bin"), 8193, "reopen");
    assert_eq!(std::fs::read(source).unwrap(), original);
}

#[test]
fn cr142_small_word_ole_remains_readable_without_changing_original_size() {
    let d = Dir::new();
    let source = d.p("small.docx");
    let offline = d.p("offline.docx");
    let restored = d.p("restored.docx");
    let mut p = ole_host("docx");
    let part =
        p.0.iter_mut()
            .find(|(n, _)| n == "word/document.xml")
            .unwrap();
    part.1=String::from_utf8(part.1.clone()).unwrap().replace("<w:object>",r#"<w:object xmlns:v="urn:schemas-microsoft-com:vml"><v:shape style="width:96pt;height:48pt"/>"#).into_bytes();
    let original = p.bytes();
    std::fs::write(&source, &original).unwrap();
    check(&original, "docx").unwrap();
    let plan = chart_links::prepare(&source, &offline, "docx").unwrap();
    chart_links::restore(&plan, &offline, &restored, "docx").unwrap();
    let p = unpack(&restored);
    assert!(p
        .0
        .iter()
        .any(|(_, b)| String::from_utf8_lossy(b).contains("width:96pt;height:48pt")));
    assert_eq!(std::fs::read(source).unwrap(), original);
}
#[test]
fn cr142_forged_bookmark_namespace_cannot_restore_original_object() {
    let d = Dir::new();
    let source = d.p("source.docx");
    let offline = d.p("offline.docx");
    let draft = d.p("draft.docx");
    let restored = d.p("restored.docx");
    std::fs::write(&source, ole_host("docx").bytes()).unwrap();
    let plan = chart_links::prepare(&source, &offline, "docx").unwrap();
    let mut p = unpack(&offline);
    let part =
        p.0.iter_mut()
            .find(|(n, _)| n == "word/document.xml")
            .unwrap();
    part.1 = String::from_utf8(part.1.clone())
        .unwrap()
        .replace(
            "<w:bookmarkStart ",
            "<f:bookmarkStart xmlns:f=\"urn:forged\" ",
        )
        .replace("<w:bookmarkEnd ", "<f:bookmarkEnd xmlns:f=\"urn:forged\" ")
        .into_bytes();
    std::fs::write(&draft, p.bytes()).unwrap();
    assert!(
        chart_links::restore(&plan, &draft, &restored, "docx").is_err(),
        "foreign-namespace bookmark must not be a restore boundary"
    );
}

#[test]
fn cr142_inert_object_flag_is_false_for_plain_and_cache_true_for_ole_and_nested() {
    let d = Dir::new();
    let source = d.p("source.docx");
    let output = d.p("offline.docx");
    std::fs::write(&source, Package::new("docx").bytes()).unwrap();
    assert!(!chart_links::prepare(&source, &output, "docx")
        .unwrap()
        .has_inert_objects());
    std::fs::write(&source, ole_host("docx").bytes()).unwrap();
    assert!(chart_links::prepare(&source, &output, "docx")
        .unwrap()
        .has_inert_objects());
    let mut nested = Package::new("docx");
    nested.put("word/embeddings/nested.docx", ole_host("docx").bytes());
    nested.declaration(
        "word/embeddings/nested.docx",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    );
    std::fs::write(&source, nested.bytes()).unwrap();
    assert!(chart_links::prepare(&source, &output, "docx")
        .unwrap()
        .has_inert_objects());
    std::fs::write(
        &source,
        cached_external_chart(
            "https://example.invalid/inert.xlsx",
            "oleObject",
            "External",
            true,
        )
        .bytes(),
    )
    .unwrap();
    let plan = chart_links::prepare(&source, &output, "pptx").unwrap();
    assert!(!plan.is_empty());
    assert!(!plan.has_inert_objects());
}
struct Dir(std::path::PathBuf);
impl Dir {
    fn new() -> Self {
        let d = std::env::temp_dir().join(format!("nestcraft-cr142-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&d).unwrap();
        Self(d)
    }
    fn p(&self, n: &str) -> std::path::PathBuf {
        self.0.join(n)
    }
}
impl Drop for Dir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}
fn compound(stream: &str, data: &[u8]) -> Vec<u8> {
    let mut c = cfb::CompoundFile::create(Cursor::new(Vec::new())).unwrap();
    c.create_stream(stream).unwrap().write_all(data).unwrap();
    c.into_inner().into_inner()
}
#[test]
fn cr142_ole_full_stream_reads_and_corrupt_sector_chains_reject() {
    let valid = cfb(2);
    openxml_parts::validate_ole(&valid).unwrap();
    let sector = 1usize << u16::from_le_bytes(valid[30..32].try_into().unwrap());
    for (at, data) in [(48, 0x7fff_ffffu32), (44, 0xffff_fffeu32)] {
        let mut b = valid.clone();
        b[at..at + 4].copy_from_slice(&data.to_le_bytes());
        assert!(openxml_parts::validate_ole(&b).is_err());
    }
    let fat = u32::from_le_bytes(valid[76..80].try_into().unwrap()) as usize;
    let mut b = valid.clone();
    let dir = u32::from_le_bytes(valid[48..52].try_into().unwrap());
    let at = (fat + 1) * sector + dir as usize * 4;
    b[at..at + 4].copy_from_slice(&dir.to_le_bytes());
    assert!(openxml_parts::validate_ole(&b).is_err());
    let mut b = valid.clone();
    let dir = (u32::from_le_bytes(b[48..52].try_into().unwrap()) as usize + 1) * sector;
    b[dir + 128..dir + 130].copy_from_slice(&2u16.to_le_bytes());
    assert!(openxml_parts::validate_ole(&b).is_err());
    let mut b = valid.clone();
    b.truncate(b.len() - sector);
    assert!(openxml_parts::validate_ole(&b).is_err());
    assert!(openxml_parts::validate_ole(&vec![0; 4096]).is_err());
}
#[test]
fn cr142_ole_unknown_macro_external_and_encrypted_streams_reject() {
    for stream in [
        "/VBA",
        "/_VBA_PROJECT",
        "/Macros",
        "/ActiveX",
        "/Ole10Native",
        "/EncryptionInfo",
        "/UnknownObject",
    ] {
        let mut c = cfb::CompoundFile::open(Cursor::new(cfb(2))).unwrap();
        c.create_stream(stream)
            .unwrap()
            .write_all(b"inert test marker")
            .unwrap();
        assert!(
            openxml_parts::validate_ole(&c.into_inner().into_inner()).is_err(),
            "{stream}"
        );
    }
    let external = [
        0x09, 0x08, 0x04, 0x00, 0x00, 0x06, 0x05, 0x00, 0xae, 0x01, 0x00, 0x00, 0x0a, 0x00, 0x00,
        0x00,
    ];
    assert!(openxml_parts::validate_ole(&compound("/Workbook", &external)).is_err());
    let word = {
        let mut b = vec![0; 32];
        b[..2].copy_from_slice(&[0xec, 0xa5]);
        b
    };
    openxml_parts::validate_ole(&compound("/WordDocument", &word)).unwrap();
}
#[test]
fn cr142_ole_requires_matching_types_internal_relationships_and_positions() {
    let good = ole_host("docx");
    check(&good.bytes(), "docx").unwrap();
    for change in 0..6 {
        let mut p = ole_host("docx");
        match change {
            0 => {
                p.0.retain(|(n, _)| n != "word/_rels/document.xml.rels");
            }
            1 => {
                p.put("word/_rels/document.xml.rels",format!(r#"<Relationships><Relationship Id="ole1" Type="{REL}oleObject" Target="http://example.invalid/object" TargetMode="External"/></Relationships>"#));
            }
            2 => {
                p.put("word/_rels/document.xml.rels",format!(r#"<Relationships><Relationship Id="ole1" Type="{REL}image" Target="embeddings/oleObject1.bin"/></Relationships>"#));
            }
            3 => {
                let b =
                    p.0.iter_mut()
                        .find(|(n, _)| n == "[Content_Types].xml")
                        .unwrap();
                b.1 = String::from_utf8(b.1.clone())
                    .unwrap()
                    .replace(
                        "application/vnd.openxmlformats-officedocument.oleObject",
                        "image/png",
                    )
                    .into_bytes();
            }
            4 => {
                p.put("word/document.xml", b"<document/>");
            }
            _ => {
                p.put("word/activeX/activeX1.bin", b"inert");
            }
        }
        assert!(check(&p.bytes(), "docx").is_err(), "case {change}");
    }
}
#[test]
fn cr142_ole_lost_duplicated_or_changed_hidden_identity_keeps_draft() {
    for format in ["docx", "pptx", "xlsx"] {
        let d = Dir::new();
        let src = d.p("source.zip");
        let offline = d.p("offline.zip");
        let draft = d.p("draft.zip");
        let output = d.p("restored.zip");
        let original = ole_host(format).bytes();
        std::fs::write(&src, &original).unwrap();
        let plan = chart_links::prepare(&src, &offline, format).unwrap();
        for mode in 0..3 {
            let mut p = unpack(&offline);
            let index =
                p.0.iter()
                    .position(|(_, b)| String::from_utf8_lossy(b).contains("NCOLE_"))
                    .unwrap();
            let text = String::from_utf8(p.0[index].1.clone()).unwrap();
            if mode == 0 {
                p.0[index].1 = text.replace("NCOLE_", "Removed_").into_bytes();
            } else if mode == 1 {
                let (_, bytes) = p.0[index].clone();
                p.put("customXml/duplicate.xml", bytes);
            } else {
                p.0[index].1 = text
                    .replace("嵌入式对象 · 暂不支持预览", "Changed object label")
                    .into_bytes();
            }
            let bytes = p.bytes();
            std::fs::write(&draft, &bytes).unwrap();
            let error = chart_links::restore(&plan, &draft, &output, format).unwrap_err();
            assert!(error.contains("原件未覆盖"), "{format} {mode}: {error}");
            assert_eq!(std::fs::read(&draft).unwrap(), bytes);
            assert_eq!(std::fs::read(&src).unwrap(), original);
            assert!(!output.exists());
        }
    }
}
#[test]
fn cr142_ole_word_split_text_preserves_hidden_bookmark_mapping() {
    let d = Dir::new();
    let src = d.p("source.docx");
    let offline = d.p("offline.docx");
    let draft = d.p("draft.docx");
    let output = d.p("restored.docx");
    std::fs::write(&src, ole_host("docx").bytes()).unwrap();
    let plan = chart_links::prepare(&src, &offline, "docx").unwrap();
    let mut p = unpack(&offline);
    let b =
        p.0.iter_mut()
            .find(|(n, _)| n == "word/document.xml")
            .unwrap();
    b.1 = String::from_utf8(b.1.clone())
        .unwrap()
        .replace(
            "嵌入式对象 · 暂不支持预览",
            "嵌入式对象</w:t></w:r><w:r><w:t> · 暂不支持预览",
        )
        .into_bytes();
    std::fs::write(&draft, p.bytes()).unwrap();
    chart_links::restore(&plan, &draft, &output, "docx").unwrap();
}
#[test]
fn cr142_ole_two_objects_same_source_restore_once_each() {
    let d = Dir::new();
    let src = d.p("source.docx");
    let offline = d.p("offline.docx");
    let output = d.p("restored.docx");
    let mut p = ole_host("docx");
    let b =
        p.0.iter_mut()
            .find(|(n, _)| n == "word/document.xml")
            .unwrap();
    let text = String::from_utf8(b.1.clone()).unwrap();
    let start = text.find("<w:r><w:object>").unwrap();
    let end = text[start..].find("</w:r>").unwrap() + start + 6;
    let second = text[start..end].replace("ole1", "ole2");
    b.1 = text
        .replace("<w:sectPr/>", &format!("<w:p>{second}</w:p><w:sectPr/>"))
        .into_bytes();
    let b =
        p.0.iter_mut()
            .find(|(n, _)| n == "word/_rels/document.xml.rels")
            .unwrap();
    b.1=String::from_utf8(b.1.clone()).unwrap().replace("</Relationships>",&format!(r#"<Relationship Id="ole2" Type="{REL}oleObject" Target="embeddings/oleObject2.bin"/></Relationships>"#)).into_bytes();
    p.put("word/embeddings/oleObject2.bin", cfb(2));
    p.declaration(
        "word/embeddings/oleObject2.bin",
        "application/vnd.openxmlformats-officedocument.oleObject",
    );
    std::fs::write(&src, p.bytes()).unwrap();
    let plan = chart_links::prepare(&src, &offline, "docx").unwrap();
    chart_links::restore(&plan, &offline, &output, "docx").unwrap();
    let restored = unpack(&output);
    assert_eq!(
        restored
            .0
            .iter()
            .filter(|(n, _)| n.contains("/embeddings/"))
            .count(),
        2
    );
}
#[test]
fn cr142_ole_excel_placeholder_keeps_existing_anchor_cell() {
    let d = Dir::new();
    let src = d.p("source.xlsx");
    let offline = d.p("offline.xlsx");
    let mut p = ole_host("xlsx");
    let b =
        p.0.iter_mut()
            .find(|(n, _)| n == "xl/worksheets/sheet1.xml")
            .unwrap();
    b.1=String::from_utf8(b.1.clone()).unwrap().replace("</sheetData>",r#"<row r="3"><c r="B3" t="inlineStr"><is><t>KEEP EXISTING CELL</t></is></c></row></sheetData>"#).into_bytes();
    std::fs::write(&src, p.bytes()).unwrap();
    chart_links::prepare(&src, &offline, "xlsx").unwrap();
    let p = unpack(&offline);
    assert!(p
        .0
        .iter()
        .any(|(_, b)| String::from_utf8_lossy(b).contains("KEEP EXISTING CELL")));
    assert!(p.0.iter().any(|(n, b)| n.starts_with("xl/drawings/")
        && String::from_utf8_lossy(b).contains("嵌入式对象 · 暂不支持预览")));
}
