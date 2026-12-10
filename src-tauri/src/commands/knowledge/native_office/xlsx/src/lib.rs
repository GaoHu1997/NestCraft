mod package;
mod patch;
mod viewport;

use serde::{Deserialize, Serialize};
use std::cell::RefCell;
use std::collections::{BTreeMap, HashMap};
use std::io::{BufReader, ErrorKind, Read, Seek, Write};
use zip::{write::SimpleFileOptions, CompressionMethod, ZipArchive, ZipWriter};

pub type Result<T> = std::io::Result<T>;
pub(crate) const MAX_ROW: u32 = 1_048_576;
pub(crate) const MAX_COLUMN: u32 = 16_384;
pub(crate) const WINDOW_CELLS: u64 = 100_000;
pub(crate) const XML_LIMIT: u64 = 512 * 1024 * 1024;
const SHARED_CACHE_LIMIT: u64 = 64 * 1024 * 1024;

pub(crate) fn invalid(message: impl Into<String>) -> std::io::Error {
    std::io::Error::new(ErrorKind::InvalidData, message.into())
}

pub fn address(value: &str) -> Result<(u32, u32)> {
    let split = value
        .bytes()
        .position(|byte| !byte.is_ascii_uppercase())
        .unwrap_or(value.len());
    let (letters, digits) = value.split_at(split);
    if letters.is_empty()
        || letters.len() > 3
        || digits.is_empty()
        || digits.len() > 7
        || digits.starts_with('0')
        || !digits.bytes().all(|byte| byte.is_ascii_digit())
    {
        return Err(invalid("单元格坐标必须是 A1 格式"));
    }
    let column = letters
        .bytes()
        .fold(0u32, |sum, byte| sum * 26 + u32::from(byte - b'A') + 1);
    let row: u32 = digits.parse().map_err(|_| invalid("单元格行号无效"))?;
    if row > MAX_ROW || column > MAX_COLUMN {
        return Err(invalid("单元格超出 Excel 的最大范围"));
    }
    Ok((row, column))
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SheetInfo {
    pub name: String,
    pub row_count: u32,
    pub column_count: u32,
    pub dimension_known: bool,
    pub hidden: bool,
    #[serde(skip)]
    part: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Cell {
    pub address: String,
    pub value: String,
    pub formula: Option<String>,
    pub style: Option<u32>,
    pub kind: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(tag = "kind", content = "value", rename_all = "camelCase")]
pub enum Value {
    Text(String),
    Number(String),
    Bool(bool),
    Formula(String),
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Edit {
    pub sheet: usize,
    pub address: String,
    pub value: Value,
}

pub struct Workbook<R: Read + Seek> {
    archive: RefCell<ZipArchive<R>>,
    sheets: Vec<SheetInfo>,
    shared_part: Option<String>,
    read_only_reason: Option<String>,
    pub active_sheet: usize,
    sheet_cache: RefCell<Option<CachedSheet>>,
    shared_cache: RefCell<Option<Vec<String>>>,
}

struct CachedSheet {
    sheet: usize,
    index: viewport::SheetIndex,
}

impl<R: Read + Seek> Workbook<R> {
    pub fn open(input: R) -> Result<Self> {
        let mut archive = ZipArchive::new(input)?;
        let metadata = package::metadata(&mut archive)?;
        Ok(Self {
            archive: RefCell::new(archive),
            sheets: metadata.sheets,
            shared_part: metadata.shared,
            read_only_reason: metadata.signed.then(|| "已签名 Excel 文档仅可阅读。".to_string()),
            active_sheet: metadata.active,
            sheet_cache: RefCell::new(None),
            shared_cache: RefCell::new(None),
        })
    }

    pub fn sheets(&self) -> &[SheetInfo] {
        &self.sheets
    }

    pub fn read_only_reason(&self) -> Option<&str> {
        self.read_only_reason.as_deref()
    }

    pub fn window(
        &self,
        sheet_number: usize,
        top: u32,
        left: u32,
        height: u32,
        width: u32,
    ) -> Result<Vec<Cell>> {
        let sheet = self
            .sheets
            .get(sheet_number)
            .ok_or_else(|| invalid("工作表不存在"))?;
        if top == 0
            || left == 0
            || height == 0
            || width == 0
            || u64::from(height) * u64::from(width) > WINDOW_CELLS
        {
            return Err(invalid("视口必须非空、坐标从 1 开始且最多 100000 个单元格"));
        }
        let bottom = top
            .checked_add(height - 1)
            .ok_or_else(|| invalid("视口行数溢出"))?;
        let right = left
            .checked_add(width - 1)
            .ok_or_else(|| invalid("视口列数溢出"))?;
        if bottom > sheet.row_count || right > sheet.column_count {
            return Err(invalid("视口超出工作表维度"));
        }
        let mut cache = self.sheet_cache.borrow_mut();
        if cache
            .as_ref()
            .map(|cached| cached.sheet != sheet_number)
            .unwrap_or(true)
        {
            let mut archive = self.archive.borrow_mut();
            let entry = archive.by_name(&sheet.part)?;
            let index = viewport::index(BufReader::new(entry.take(XML_LIMIT + 1)))?;
            *cache = Some(CachedSheet {
                sheet: sheet_number,
                index,
            });
        }
        let mut cells = cache
            .as_ref()
            .expect("工作表缓存已建立")
            .index
            .cells(top, left, bottom, right)?;
        let indices = viewport::indices(&cells)?;
        if !indices.is_empty() {
            let part = self
                .shared_part
                .as_ref()
                .ok_or_else(|| invalid("工作表引用了缺失的共享字符串表"))?;
            let mut shared_cache = self.shared_cache.borrow_mut();
            if shared_cache.is_none() {
                let mut archive = self.archive.borrow_mut();
                let size = {
                    let entry = archive.by_name(part)?;
                    entry.size()
                };
                if size <= SHARED_CACHE_LIMIT {
                    let entry = archive.by_name(part)?;
                    let values = viewport::read_all_strings(BufReader::new(
                        entry.take(SHARED_CACHE_LIMIT + 1),
                    ))?;
                    *shared_cache = Some(values);
                } else {
                    drop(shared_cache);
                    drop(cache);
                    let entry = archive.by_name(part)?;
                    viewport::resolve_strings(
                        BufReader::new(entry.take(XML_LIMIT + 1)),
                        &indices,
                        &mut cells,
                    )?;
                    return Ok(cells);
                }
            }
            viewport::apply_cached_strings(&mut cells, shared_cache.as_deref().unwrap_or(&[]))?;
        }
        Ok(cells)
    }

    pub fn save<W: Write + Seek>(&self, edits: &[Edit], output: W) -> Result<W> {
        if let Some(reason) = &self.read_only_reason {
            return Err(invalid(reason.clone()));
        }
        if edits.is_empty() || edits.len() > 10_000 {
            return Err(invalid("保存必须包含 1～10000 个单元格差异"));
        }
        let mut grouped: HashMap<&str, BTreeMap<(u32, u32), &Edit>> = HashMap::new();
        let mut bytes = 0usize;
        for edit in edits {
            let sheet = self
                .sheets
                .get(edit.sheet)
                .ok_or_else(|| invalid("工作表不存在"))?;
            let key = address(&edit.address)?;
            if key.0 > sheet.row_count || key.1 > sheet.column_count || sheet.hidden {
                return Err(invalid("仅可修改可见工作表内的单元格"));
            }
            bytes += validate_value(&edit.value)?;
            if bytes > 2 * 1024 * 1024 {
                return Err(invalid("单次保存的文本过多"));
            }
            if grouped
                .entry(&sheet.part)
                .or_default()
                .insert(key, edit)
                .is_some()
            {
                return Err(invalid("同一单元格不能重复指定"));
            }
        }
        let mut archive = self.archive.borrow_mut();
        let mut plans = HashMap::new();
        for (name, edits) in grouped {
            let entry = archive.by_name(name)?;
            plans.insert(
                name.to_owned(),
                patch::plan(BufReader::new(entry.take(XML_LIMIT + 1)), &edits)?,
            );
        }
        let mut writer = ZipWriter::new(output);
        writer.set_raw_comment(archive.comment().to_vec().into_boxed_slice());
        for index in 0..archive.len() {
            let entry = archive.by_index(index)?;
            if let Some(changes) = plans.remove(entry.name()) {
                let options =
                    SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
                writer.start_file(entry.name(), options)?;
                patch::apply(entry.take(XML_LIMIT + 1), &mut writer, changes)?;
            } else {
                writer.raw_copy_file(entry)?;
            }
        }
        if !plans.is_empty() {
            return Err(invalid("保存未找到修改的工作表部件"));
        }
        Ok(writer.finish()?)
    }
}

pub fn validate_value(value: &Value) -> Result<usize> {
    match value {
        Value::Text(text) => {
            if text.len() > 131_068 || text.encode_utf16().count() > 32_767 || text.chars().any(|ch| !matches!(ch,
                '\t'|'\r'|'\n'|'\u{20}'..='\u{D7FF}'|'\u{E000}'..='\u{FFFD}'|'\u{10000}'..='\u{10FFFF}')) {
                return Err(invalid("文字过长或含 XML 不允许的字符"));
            }
            Ok(text.len())
        }
        Value::Number(number)
            if number.len() <= 80 && number.parse::<f64>().is_ok_and(f64::is_finite) =>
        {
            Ok(number.len())
        }
        Value::Bool(_) => Ok(1),
        Value::Formula(formula) if formula.len() <= 8192 && formula_is_local(formula) => {
            Ok(formula.len())
        }
        _ => Err(invalid("无效的数值，或公式不在支持的本地算术范围")),
    }
}

fn formula_is_local(formula: &str) -> bool {
    if formula.is_empty() || formula.starts_with('=') {
        return false;
    }
    let bytes = formula.as_bytes();
    let mut offset = 0;
    while offset < bytes.len() {
        match bytes[offset] {
            b'A'..=b'Z' => {
                let start = offset;
                while offset < bytes.len() && bytes[offset].is_ascii_uppercase() {
                    offset += 1;
                }
                let letters = &formula[start..offset];
                if bytes.get(offset) == Some(&b'(')
                    && matches!(letters, "SUM" | "MIN" | "MAX" | "AVERAGE" | "COUNT")
                {
                    continue;
                }
                while offset < bytes.len() && bytes[offset].is_ascii_digit() {
                    offset += 1;
                }
                if address(&formula[start..offset]).is_err() {
                    return false;
                }
            }
            b'0'..=b'9' | b' ' | b'.' | b',' | b':' | b'+' | b'-' | b'*' | b'/' | b'(' | b')' => {
                offset += 1;
            }
            _ => return false,
        }
    }
    true
}
