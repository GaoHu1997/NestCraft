//! Isolated verifier for the actual production cache/parser/range/permission paths.
use super::*;
use serde_json::{json, Value};
use std::sync::atomic::AtomicUsize;

static CONVERTER_STARTS: AtomicUsize = AtomicUsize::new(0);
pub(super) fn record_converter_start() { CONVERTER_STARTS.fetch_add(1, Ordering::Relaxed); }

struct Fixture { root: PathBuf, conn: Connection, owner: String }
impl Fixture {
    fn new() -> Result<Self, String> {
        let root = fs::canonicalize(std::env::temp_dir()).map_err(|e| e.to_string())?.join(crate::models::new_id("cr109-isolated"));
        fs::create_dir(&root).map_err(|e| e.to_string())?;
        let conn = Connection::open_in_memory().map_err(|e| e.to_string())?;
        conn.execute_batch("CREATE TABLE knowledge_library(id TEXT PRIMARY KEY,enabled INTEGER,sourceKind TEXT,sourceRef TEXT); CREATE TABLE knowledge_note_index(libraryId TEXT,noteId TEXT,relativeUri TEXT,title TEXT);").map_err(|e| e.to_string())?;
        conn.execute("INSERT INTO knowledge_library VALUES('lib',1,'managed-directory',?1)", [root.to_str().ok_or("path")?]).map_err(|e| e.to_string())?;
        Ok(Self { root, conn, owner: crate::models::new_id("cr109-owner") })
    }
    fn add(&self, name: &str, bytes: &[u8]) -> Result<String, String> {
        fs::write(self.root.join(name), bytes).map_err(|e| e.to_string())?;
        let id = files::file_id(name);
        self.conn.execute("INSERT INTO knowledge_note_index VALUES('lib',?1,?2,?2)", rusqlite::params![id, name]).map_err(|e| e.to_string())?; Ok(id)
    }
    fn open(&self, note: &str) -> Result<(Arc<Slot>, Preview), String> {
        let slot = begin(&self.owner, "lib", &crate::models::new_id("request"))?;
        match prepare(&self.conn, &slot, note, None, Some(&self.root.join("cache"))) {
            Ok(p) => Ok((slot, p)), Err(e) => { finish_failed(&slot); Err(e) }
        }
    }
    fn window(&self, p: &Preview, sheet: usize, row: u32, col: u32) -> Result<tables::Window, String> {
        sheet_window(&self.conn, &self.owner, "lib", &p.preview_id, &p.source_revision, sheet, row, 16, col, 16)
    }
}
impl Drop for Fixture { fn drop(&mut self) { close_window(&self.owner); let _ = fs::remove_dir_all(&self.root); } }
fn ensure(ok: bool, message: &str) -> Result<(), String> { if ok { Ok(()) } else { Err(format!("ASSERT: {message}")) } }
fn zipped(entries: &[(&str, &[u8])]) -> Result<Vec<u8>, String> {
    use zip::write::SimpleFileOptions;
    let mut out = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    for (name, data) in entries { out.start_file(*name, SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored)).map_err(|e| e.to_string())?; out.write_all(data).map_err(|e| e.to_string())?; }
    Ok(out.finish().map_err(|e| e.to_string())?.into_inner())
}
fn xlsx() -> Result<Vec<u8>, String> {
    zipped(&[
        ("[Content_Types].xml", br#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>"#),
        ("_rels/.rels", br#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>"#),
        ("xl/workbook.xml", br#"<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Data" sheetId="1" r:id="rId1"/><sheet name="Other" sheetId="2" r:id="rId2"/></sheets><definedNames><definedName name="_xlnm.Print_Area" localSheetId="0">Data!$A$1:$B$2</definedName></definedNames></workbook>"#),
        ("xl/_rels/workbook.xml.rels", br#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>"#),
        ("xl/styles.xml", br#"<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="1"><font><b/></font></fonts><fills count="1"><fill><patternFill patternType="none"/></fill></fills><borders count="1"><border/></borders><cellXfs count="2"><xf fontId="0" numFmtId="0"/><xf fontId="0" numFmtId="10"/></cellXfs></styleSheet>"#),
        ("xl/worksheets/sheet1.xml", br#"<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:H2050"/><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>CR109-FIRST</t></is></c></row><row r="2"><c r="B2" s="1"><v>0.375</v></c></row><row r="3"><c r="D3"><f>1+2</f></c></row><row r="1024"><c r="C1024" t="inlineStr"><is><t>CR109-MIDDLE</t></is></c></row><row r="2050"><c r="H2050" t="inlineStr"><is><t>CR109-OUTSIDE-PRINT-LAST</t></is></c></row></sheetData><mergeCells count="1"><mergeCell ref="A1:B1"/></mergeCells></worksheet>"#),
        ("xl/worksheets/sheet2.xml", br#"<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>CR109-SECOND-SHEET</t></is></c></row></sheetData></worksheet>"#),
    ])
}
fn pdf() -> Vec<u8> {
    let stream = "BT /F1 20 Tf 60 740 Td (CR109 REAL PDF FIRST PAGE) Tj 0 -50 Td (Read-only local preview) Tj ET";
    let objects = ["<< /Type /Catalog /Pages 2 0 R >>".into(), "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>".into(),
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".into(), format!("<< /Length {} >>\nstream\n{stream}\nendstream", stream.len())];
    let mut out = "%PDF-1.4\n".to_string(); let mut positions = vec![0];
    for (n, object) in objects.iter().enumerate() { positions.push(out.len()); out += &format!("{} 0 obj\n{object}\nendobj\n", n + 1); }
    let start = out.len(); out += "xref\n0 6\n0000000000 65535 f \n";
    for pos in positions.iter().skip(1) { out += &format!("{pos:010} 00000 n \n"); }
    out += &format!("trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n{start}\n%%EOF\n"); out.into_bytes()
}
pub fn run(output: &Path) -> Result<Value, String> {
    fs::create_dir_all(output).map_err(|e| e.to_string())?;
    let f = Fixture::new()?; let mut checks: Vec<Value> = vec![];
    let csv = "\u{feff}name,quoted,multiline,literal\r\n张三,\"a,b\",\"line1\nline2\",=1+1\r\nlast,\"say \"\"Hi\"\"\",end,@SUM\r\n".as_bytes().to_vec();
    let csv_id = f.add("source.csv", &csv)?; let xlsx_bytes = xlsx()?; let xlsx_id = f.add("source.xlsx", &xlsx_bytes)?;
    let pdf_bytes = pdf(); let pdf_id = f.add("source.pdf", &pdf_bytes)?;
    let mut samples = vec![];
    for (name, note, original) in [("csv", &csv_id, &csv), ("xlsx", &xlsx_id, &xlsx_bytes), ("pdf", &pdf_id, &pdf_bytes)] {
        let mut timings = vec![];
        for round in 0..11 {
            let start = Instant::now(); let (slot, p) = f.open(note)?;
            if name != "pdf" {
                let first = f.window(&p, 0, 0, 0)?;
                if name == "csv" { ensure(first.cells.iter().any(|c| c.text == "张三") && first.cells.iter().any(|c| c.text == "a,b") && first.cells.iter().any(|c| c.text == "line1\nline2") && first.cells.iter().any(|c| c.text == "=1+1") && first.cells.iter().any(|c| c.text == "say \"Hi\""), "CSV BOM/UTF8/quotes/newlines/literal")?; }
                else {
                    ensure(p.sheets.len() == 2 && p.sheets[0].rows == 2050 && p.sheets[0].columns == 8 && p.sheets[0].merges == vec![[0,0,0,1]], "actual sheets/dimensions/merge")?;
                    ensure(first.cells.iter().any(|c| c.text == "37.50%") && first.cells.iter().any(|c| c.formula_missing), "percentage and absent formula cache")?;
                    ensure(f.window(&p, 0, 1023, 0)?.cells.iter().any(|c| c.text == "CR109-MIDDLE"), "middle row")?;
                    ensure(f.window(&p, 0, 2049, 0)?.cells.iter().any(|c| c.text == "CR109-OUTSIDE-PRINT-LAST"), "outside print range")?;
                    ensure(f.window(&p, 1, 0, 0)?.cells.iter().any(|c| c.text == "CR109-SECOND-SHEET"), "second sheet")?;
                }
                ensure(sheet_window(&f.conn,"wrong","lib",&p.preview_id,&p.source_revision,0,0,1,0,1).is_err(), "window scope")?;
                ensure(sheet_window(&f.conn,&f.owner,"lib",&p.preview_id,"wrong",0,0,1,0,1).is_err(), "window revision")?;
                ensure(sheet_window(&f.conn,&f.owner,"lib",&p.preview_id,&p.source_revision,0,0,129,0,1).is_err(), "window budget")?;
                if round > 0 { ensure(p.cache_disposition == "hit", "persistent hit after lease close")?; }
            } else { ensure(!p.converted && p.cache_disposition == "direct", "PDF never converts")?; read_range(&f.conn,&f.owner,"lib",&p.preview_id,&p.source_revision,"0",100)?; }
            timings.push(json!({"round":round,"milliseconds":start.elapsed().as_secs_f64()*1000.0,"cache":p.cache_disposition}));
            if round == 0 {
                let mut item = json!({"name":name,"preview":p,"originalSha256":cache::hash_bytes(original)});
                if name != "pdf" {
                    let held = slot.document.lock().map_err(|_| "busy")?; let doc = held.as_ref().ok_or("closed")?;
                    let dest = output.join(name); fs::create_dir_all(&dest).map_err(|e| e.to_string())?;
                    for entry in fs::read_dir(&doc.output_root.as_ref().ok_or("root")?.path).map_err(|e| e.to_string())? { let entry = entry.map_err(|e| e.to_string())?; fs::copy(entry.path(),dest.join(entry.file_name())).map_err(|e| e.to_string())?; }
                    drop(held);
                    item["firstWindow"] = serde_json::to_value(f.window(&p,0,0,0)?).map_err(|e|e.to_string())?;
                }
                samples.push(item);
            }
            close(&f.owner,"lib",&slot.request)?;
            ensure(fs::read(f.root.join(format!("source.{name}"))).map_err(|e| e.to_string())? == *original, "original unchanged")?;
        }
        checks.push(json!({"name":name,"passed":true,"backendTimings":timings,"timingBoundary":"Rust open + asserted cell windows/byte read; NOT click-to-pixels"}));
    }
    // Revoke while a lease exists, then close it; a persistent cache is not an access bypass.
    let (slot,p) = f.open(&csv_id)?;
    f.conn.execute("UPDATE knowledge_library SET enabled=0",[]).map_err(|e|e.to_string())?;
    ensure(f.window(&p,0,0,0).is_err(),"revoked library")?; close(&f.owner,"lib",&slot.request)?;
    f.conn.execute("UPDATE knowledge_library SET enabled=1",[]).map_err(|e|e.to_string())?;
    let (_,p) = f.open(&csv_id)?; let old = p.source_revision; close_window(&f.owner);
    let modified = fs::metadata(f.root.join("source.csv")).map_err(|e|e.to_string())?.modified().map_err(|e|e.to_string())?;
    let replacement = String::from_utf8(csv.clone()).unwrap().replace("last", "LAST");
    fs::write(f.root.join("source.csv"), replacement).map_err(|e|e.to_string())?;
    File::options().write(true).open(f.root.join("source.csv")).map_err(|e|e.to_string())?.set_times(fs::FileTimes::new().set_modified(modified)).map_err(|e|e.to_string())?;
    let (_,p) = f.open(&csv_id)?; ensure(old != p.source_revision && p.cache_disposition == "prepared", "same-size and mtime modification")?; close_window(&f.owner);
    // Detect a corrupt block, poison its manifest generation, then rebuild on reopen.
    let (slot,p) = f.open(&xlsx_id)?;
    let cache_path = slot.document.lock().map_err(|_|"busy")?.as_ref().unwrap().output_root.as_ref().unwrap().path.clone();
    fs::write(cache_path.join("block-0-0.json"),b"corrupt").map_err(|e|e.to_string())?;
    ensure(f.window(&p,0,0,0).is_err(),"corrupt block fails closed")?; close_window(&f.owner);
    let (_,p) = f.open(&xlsx_id)?; ensure(p.cache_disposition == "prepared" && f.window(&p,0,0,0)?.cells.iter().any(|c|c.text=="CR109-FIRST"),"corrupt block rebuild")?; close_window(&f.owner);
    checks.push(json!({"name":"revocation/same-size-mtime/corruption/original-protection","passed":true}));
    fs::write(output.join("source.pdf"),pdf_bytes).map_err(|e|e.to_string())?;
    fs::write(output.join("source.xlsx"),xlsx_bytes).map_err(|e|e.to_string())?;
    fs::write(output.join("source.csv"),csv).map_err(|e|e.to_string())?;
    let report=json!({"date":chrono::Utc::now().to_rfc3339(),"realBackend":true,"checks":checks,"samples":samples,"officeAvailable":soffice(None).is_ok(),"notVerified":["actual Tauri/WebView2 click-to-pixels", "cold Office <=1000ms", "full format/size performance matrix"]});
    fs::write(output.join("backend-report.json"),serde_json::to_vec_pretty(&report).unwrap()).map_err(|e|e.to_string())?; Ok(report)
}

/// Call from two separate processes with the same isolated directory to prove restart reuse.
pub fn office_probe(output: &Path, fixtures: &Path, reopen: bool) -> Result<Value, String> {
    let root = output.join("office-restart-source");
    if !reopen { fs::create_dir(&root).map_err(|e| e.to_string())?; }
    let root = fs::canonicalize(root).map_err(|e|e.to_string())?;
    let conn = Connection::open_in_memory().map_err(|e|e.to_string())?;
    conn.execute_batch("CREATE TABLE knowledge_library(id TEXT PRIMARY KEY,enabled INTEGER,sourceKind TEXT,sourceRef TEXT); CREATE TABLE knowledge_note_index(libraryId TEXT,noteId TEXT,relativeUri TEXT,title TEXT);").map_err(|e|e.to_string())?;
    conn.execute("INSERT INTO knowledge_library VALUES('lib',1,'managed-directory',?1)",[root.to_str().ok_or("path")?]).map_err(|e|e.to_string())?;
    let owner = crate::models::new_id("office-test"); let mut formats = vec![];
    for (format, path) in [("docx", "01-产品与定位/NestCraft-产品白皮书.docx"), ("pptx", "07-参考资料/NestCraft-产品介绍.pptx")] {
        let name = format!("source.{format}"); let source = root.join(&name);
        if !reopen { fs::copy(fixtures.join(path), &source).map_err(|e|e.to_string())?; }
        let original = fs::read(&source).map_err(|e|e.to_string())?; let note = files::file_id(&name);
        conn.execute("INSERT INTO knowledge_note_index VALUES('lib',?1,?2,?2)",rusqlite::params![note,name]).map_err(|e|e.to_string())?;
        let mut timings = vec![]; let mut sample = None;
        for round in 0..if reopen { 1 } else { 11 } {
            let count_before = CONVERTER_STARTS.load(Ordering::Relaxed);
            let start = Instant::now(); let slot = begin(&owner,"lib",&crate::models::new_id("request"))?;
            let p = prepare(&conn,&slot,&note,None,Some(&root.join("derived")))?;
            let range = read_range(&conn,&owner,"lib",&p.preview_id,&p.source_revision,"0",16)?;
            ensure(base64::engine::general_purpose::STANDARD.decode(&range.base64).map_err(|e|e.to_string())?.starts_with(b"%PDF-"),"real Office conversion PDF")?;
            let expected = if round == 0 && !reopen { "prepared" } else { "hit" };
            ensure(p.converted && p.cache_disposition == expected,"Office cache hit including restarted process")?;
            let starts = CONVERTER_STARTS.load(Ordering::Relaxed)-count_before;
            ensure(starts == if expected=="prepared" {1} else {0}, "actual converter process counter")?;
            timings.push(json!({"run":round,"ms":start.elapsed().as_secs_f64()*1000.0,"cache":p.cache_disposition,"converterStarts":starts}));
            if round == 0 {
                let held=slot.document.lock().map_err(|_|"busy")?; let doc=held.as_ref().ok_or("closed")?;
                fs::copy(doc.output_root.as_ref().ok_or("cache")?.path.join(&doc.output_name),output.join(format!("{format}.pdf"))).map_err(|e|e.to_string())?;
                sample=Some(json!({"name":format,"preview":p,"originalSha256":cache::hash_bytes(&original)}));
            }
            close(&owner,"lib",&slot.request)?;
        }
        ensure(fs::read(&source).map_err(|e|e.to_string())?==original,"Office original unchanged")?;
        formats.push(json!({"format":format,"sample":sample,"timings":timings}));
    }
    close_window(&owner);
    let report=json!({"date":chrono::Utc::now().to_rfc3339(),"reopenedInFreshProcess":reopen,"formats":formats,"scope":"source verification + real Office conversion/cache + first read_range; no browser paint"});
    fs::write(output.join(if reopen {"office-restart.json"} else {"office-cold-warm.json"}),serde_json::to_vec_pretty(&report).unwrap()).map_err(|e|e.to_string())?;
    Ok(report)
}
