//! CR-109: streaming local tables; JSON blocks are derived data, never executable cells.
use super::*;
use calamine::{Data, DataRef, DataType, Reader, Xlsx};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

const ROW_BLOCK: u32 = 128;
const MAX_CELLS: usize = 5_000_000;
const MAX_BLOCK: usize = 4 * 1024 * 1024;
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Sheet { pub id: usize, pub name: String, pub rows: u32, pub columns: u32, pub merges: Vec<[u32; 4]> }
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Cell { pub row: u32, pub column: u32, pub text: String, pub numeric: bool, pub bold: bool, pub formula_missing: bool }
#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Block { name: String, digest: String, size: usize }
#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Book { pub sheets: Vec<Sheet>, blocks: BTreeMap<String, Block> }
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Window { pub sheet_id: usize, pub row_start: u32, pub column_start: u32, pub cells: Vec<Cell> }
fn block_id(sheet: usize, row: u32) -> String { format!("{sheet}-{}", row / ROW_BLOCK) }
fn put(book: &mut Book, path: &Path, id: &str, cells: &[Cell]) -> Result<(), String> {
    if book.blocks.len() >= 8190 && !book.blocks.contains_key(id) { return Err("TOO_LARGE: 工作簿块目录超过安全预算".into()); }
    let bytes = serde_json::to_vec(cells).map_err(|_| "TABLE_FAILED")?;
    if bytes.len() > MAX_BLOCK { return Err("TOO_LARGE: 表格128行块超过4MiB安全预算".into()); }
    let name = format!("block-{id}.json");
    let mut out = File::create(path.join(&name)).map_err(|_| "CACHE_UNAVAILABLE")?;
    out.write_all(&bytes).map_err(|_| "CACHE_UNAVAILABLE")?; out.sync_all().map_err(|_| "CACHE_UNAVAILABLE")?;
    book.blocks.insert(id.into(), Block { name, size: bytes.len(), digest: cache::hash_bytes(&bytes) }); Ok(())
}
fn push(book: &mut Book, path: &Path, sheet: usize, pending: &mut Vec<Cell>, current: &mut String, cell: Cell, count: &mut usize) -> Result<(), String> {
    *count += 1;
    if *count > MAX_CELLS || cell.row >= 1_048_576 || cell.column >= 16_384 || cell.text.len() > 65536 { return Err("TOO_LARGE: 表格超过500万单元格、1048576行、16384列或单格64KiB安全预算".into()); }
    let id = block_id(sheet, cell.row);
    if !current.is_empty() && *current != id { put(book, path, current, pending)?; pending.clear(); }
    *current = id; pending.push(cell); Ok(())
}
fn display(value: &DataRef<'_>, format: Option<&str>) -> String {
    if let DataRef::DateTime(time) = value { if let Some(time) = time.as_datetime() { return time.to_string(); } }
    if matches!(value, DataRef::Int(_) | DataRef::Float(_)) {
        if let (Some(n), Some(format)) = (value.as_f64(), format) {
            // Common fixed/percentage displays, without evaluating a formula or locale code.
            let f = format.split(';').next().unwrap_or("General");
            if f.chars().all(|c| "0#.,%".contains(c)) && f.contains('0') {
                let percent = f.ends_with('%');
                let digits = f.split('.').nth(1).map(|v| v.chars().take_while(|c| *c == '0' || *c == '#').count()).unwrap_or(0).min(15);
                let text = format!("{:.*}", digits, if percent { n * 100.0 } else { n });
                return if percent { format!("{text}%") } else { text };
            }
        }
    }
    Data::from(value.clone()).to_string()
}
pub(super) fn build(file: &mut File, format: &str, path: &Path) -> Result<(), String> {
    file.seek(SeekFrom::Start(0)).map_err(|_| "READ_FAILED")?;
    let mut book = Book { sheets: vec![], blocks: BTreeMap::new() }; let mut count = 0;
    if format == "csv" {
        let mut input = std::io::BufReader::new(file);
        // BOM is not part of A1. Other encodings fail explicitly instead of lossy decoding.
        use std::io::BufRead;
        if input.fill_buf().map_err(|_| "READ_FAILED")?.starts_with(&[0xef, 0xbb, 0xbf]) { input.consume(3); }
        let mut reader = csv::ReaderBuilder::new().has_headers(false).flexible(true).from_reader(input);
        let mut cells = vec![]; let mut id = String::new(); let mut rows = 0; let mut columns = 0;
        for record in reader.records() {
            let record = record.map_err(|e| format!("ENCODING_OR_CSV: 仅支持有效UTF-8 CSV，请检查编码与引号；{e}"))?;
            if record.len() > 16384 || rows >= 1048576 { return Err("TOO_LARGE: CSV行列超过安全预算".into()); }
            columns = columns.max(record.len() as u32);
            for (column, text) in record.iter().enumerate() {
                if text.contains('\0') { return Err("ENCODING_OR_CSV: CSV含NUL字节，请另存为UTF-8".into()); }
                push(&mut book, path, 0, &mut cells, &mut id, Cell { row: rows, column: column as u32, text: text.into(), numeric: false, bold: false, formula_missing: false }, &mut count)?;
            }
            rows += 1;
        }
        if !id.is_empty() { put(&mut book, path, &id, &cells)?; }
        book.sheets.push(Sheet { id: 0, name: "CSV".into(), rows, columns, merges: vec![] });
    } else {
        check_office(file, format)?; file.seek(SeekFrom::Start(0)).map_err(|_| "READ_FAILED")?;
        let mut workbook = Xlsx::new(file).map_err(|e| format!("CORRUPT: {e}"))?;
        let names = workbook.sheet_names().to_vec();
        if names.len() > 128 { return Err("TOO_LARGE: 工作表超过128个".into()); }
        for (sheet_id, name) in names.iter().enumerate() {
            let merges = workbook.merge_cells_by_sheet_name(name).map_err(|e| format!("CORRUPT: {e}"))?;
            if merges.len() > 4096 { return Err("TOO_LARGE: 单工作表合并区域超过4096个".into()); }
            let mut sheet = Sheet { id: sheet_id, name: name.clone(), rows: 0, columns: 0,
                merges: merges.into_iter().map(|d| [d.start.0, d.start.1, d.end.0, d.end.1]).collect() };
            let mut reader = workbook.worksheet_cells_reader(name).map_err(|e| format!("CORRUPT: {e}"))?;
            let mut cells = vec![]; let mut id = String::new(); let mut last = (0, 0);
            while let Some((cell, style_id)) = reader.next_cell_with_style_id().map_err(|e| format!("CORRUPT: {e}"))? {
                let pos = cell.get_position();
                if pos < last { return Err("CORRUPT: 工作表单元格未按行排序".into()); } last = pos;
                let value = cell.get_value(); let style = reader.styles().get(style_id);
                let text = display(value, style.and_then(|s| s.number_format.as_ref()).map(|f| f.format_code.as_str()));
                sheet.rows = sheet.rows.max(pos.0 + 1); sheet.columns = sheet.columns.max(pos.1 + 1);
                let bold = style.and_then(|s| s.font.as_ref()).map(|f| matches!(f.weight, calamine::FontWeight::Bold)).unwrap_or(false);
                push(&mut book, path, sheet_id, &mut cells, &mut id, Cell { row: pos.0, column: pos.1, text,
                    numeric: matches!(value, DataRef::Int(_) | DataRef::Float(_)), bold, formula_missing: false }, &mut count)?;
            }
            if !id.is_empty() { put(&mut book, path, &id, &cells)?; } drop(reader);
            // Formula metadata is a second bounded stream; absent cached results are never presented as zero.
            let mut formulas = workbook.worksheet_cells_reader(name).map_err(|e| format!("CORRUPT: {e}"))?;
            let mut patch_id = String::new(); let mut patch: Vec<Cell> = vec![];
            while let Some(cell) = formulas.next_cell_with_formula_metadata().map_err(|e| format!("CORRUPT: {e}"))? {
                if cell.formula.is_none() || !matches!(cell.value, DataRef::Empty) { continue; }
                let id = block_id(sheet_id, cell.pos.0);
                if id != patch_id {
                    if !patch_id.is_empty() { put(&mut book, path, &patch_id, &patch)?; }
                    patch_id = id.clone();
                    let block = book.blocks.get(&id).ok_or("CORRUPT: 公式位置缺失")?;
                    patch = serde_json::from_slice(&fs::read(path.join(&block.name)).map_err(|_| "CACHE_UNAVAILABLE")?).map_err(|_| "CACHE_INVALID")?;
                }
                if let Some(c) = patch.iter_mut().find(|c| (c.row, c.column) == cell.pos) { c.text = "未计算（无缓存结果）".into(); c.formula_missing = true; }
            }
            if !patch_id.is_empty() { put(&mut book, path, &patch_id, &patch)?; }
            for m in &sheet.merges { sheet.rows = sheet.rows.max(m[2] + 1); sheet.columns = sheet.columns.max(m[3] + 1); }
            if sheet.rows > 1048576 || sheet.columns > 16384 { return Err("TOO_LARGE: 工作表尺寸超限".into()); }
            book.sheets.push(sheet);
        }
    }
    let bytes = serde_json::to_vec(&book).map_err(|_| "TABLE_FAILED")?;
    if bytes.len() > MAX_BLOCK { return Err("TOO_LARGE: 工作表目录超过4MiB".into()); }
    let total: usize = book.blocks.values().map(|b| b.size).sum();
    if total as u64 + bytes.len() as u64 > MAX_BYTES { return Err("TOO_LARGE: 派生表格超过512MiB".into()); }
    let mut output = File::create(path.join("book.json")).map_err(|_| "CACHE_UNAVAILABLE")?;
    output.write_all(&bytes).map_err(|_| "CACHE_UNAVAILABLE")?; output.sync_all().map_err(|_| "CACHE_UNAVAILABLE")?; Ok(())
}
pub(super) fn load(file: &mut File) -> Result<Book, String> {
    if file.metadata().map_err(|_| "CACHE_INVALID")?.len() > MAX_BLOCK as u64 { return Err("CACHE_INVALID".into()); }
    file.seek(SeekFrom::Start(0)).map_err(|_| "CACHE_INVALID")?;
    serde_json::from_reader(file).map_err(|_| "CACHE_INVALID".into())
}
pub(super) fn window(book: &Book, root: &mut files::SafeRoot, sheet_id: usize, row: u32, rows: u32, column: u32, columns: u32) -> Result<Window, String> {
    if rows == 0 || rows > 128 || columns == 0 || columns > 64 || rows as u64 * columns as u64 > 4096 { return Err("INVALID_BUDGET: 最多128行、64列及4096格".into()); }
    let sheet = book.sheets.get(sheet_id).filter(|s| s.id == sheet_id).ok_or("INVALID_SHEET")?;
    if row > sheet.rows || column > sheet.columns { return Err("INVALID_WINDOW".into()); }
    let end_row = row.saturating_add(rows).min(sheet.rows); let end_col = column.saturating_add(columns).min(sheet.columns);
    let mut cells = vec![]; let mut size = 0;
    for block in row / ROW_BLOCK .. (end_row.saturating_add(ROW_BLOCK - 1) / ROW_BLOCK) {
        let id = format!("{sheet_id}-{block}"); let Some(meta) = book.blocks.get(&id) else { continue; };
        if meta.name != format!("block-{id}.json") || meta.size > MAX_BLOCK { return Err("CACHE_INVALID".into()); }
        let mut file = files::open_snapshot(root, &meta.name).map_err(|_| "CACHE_INVALID: 表格缓存块缺失，请重新准备")?;
        if file.metadata().map_err(|_| "CACHE_INVALID")?.len() != meta.size as u64 { return Err("CACHE_INVALID: 表格缓存损坏，请重新准备".into()); }
        let mut bytes = Vec::with_capacity(meta.size); file.read_to_end(&mut bytes).map_err(|_| "CACHE_INVALID")?;
        if cache::hash_bytes(&bytes) != meta.digest { return Err("CACHE_INVALID: 表格缓存损坏，请重新准备".into()); }
        let block: Vec<Cell> = serde_json::from_slice(&bytes).map_err(|_| "CACHE_INVALID")?;
        for cell in block.into_iter().filter(|c| c.row >= row && c.row < end_row && c.column >= column && c.column < end_col) {
            size += serde_json::to_vec(&cell).map_err(|_| "TABLE_FAILED")?.len() + 1;
            if size > MAX_RANGE { return Err("INVALID_BUDGET: 本窗口内容超过256KiB，请缩小查看范围".into()); } cells.push(cell);
        }
    }
    Ok(Window { sheet_id, row_start: row, column_start: column, cells })
}
