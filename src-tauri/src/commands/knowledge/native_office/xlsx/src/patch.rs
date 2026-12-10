use std::collections::BTreeMap;
use std::io::{BufRead, Read, Write};

use crate::{address, invalid, Edit, Result, Value, XML_LIMIT};

const MAX_TAG_BYTES: usize = 64 * 1024;

#[derive(Debug)]
struct Replacement {
    start: u64,
    end: u64,
    bytes: Vec<u8>,
}

pub(super) struct Plan {
    replacements: Vec<Replacement>,
}

#[derive(Debug)]
struct Tag {
    start: u64,
    end: u64,
    raw: Vec<u8>,
    name: String,
    closing: bool,
    empty: bool,
}

struct Scanner<R> {
    input: R,
    offset: u64,
}

impl<R: BufRead> Scanner<R> {
    fn new(input: R) -> Self {
        Self { input, offset: 0 }
    }

    fn consume(&mut self, count: usize) {
        self.input.consume(count);
        self.offset += count as u64;
    }

    fn skip_until(&mut self, suffix: &[u8]) -> Result<()> {
        let mut window = Vec::with_capacity(suffix.len());
        loop {
            let byte = self
                .read_byte()?
                .ok_or_else(|| invalid("工作表 XML 标记未闭合"))?;
            window.push(byte);
            if window.len() > suffix.len() {
                window.remove(0);
            }
            if window == suffix {
                return Ok(());
            }
        }
    }

    fn next_tag(&mut self) -> Result<Option<Tag>> {
        loop {
            let available = self
                .input
                .fill_buf()
                .map_err(|error| invalid(error.to_string()))?;
            if available.is_empty() {
                return Ok(None);
            }
            let Some(index) = available.iter().position(|byte| *byte == b'<') else {
                let count = available.len();
                self.consume(count);
                if self.offset > XML_LIMIT {
                    return Err(invalid("工作表 XML 超出安全读取上限"));
                }
                continue;
            };
            self.consume(index);
            break;
        }

        let start = self.offset;
        self.consume(1);
        let first = self
            .read_byte()?
            .ok_or_else(|| invalid("工作表 XML 标记不完整"))?;
        if first == b'!' {
            let second = self
                .read_byte()?
                .ok_or_else(|| invalid("工作表 XML 标记不完整"))?;
            match second {
                b'-' => {
                    let third = self
                        .read_byte()?
                        .ok_or_else(|| invalid("工作表 XML 注释不完整"))?;
                    if third != b'-' {
                        return Err(invalid("工作表 XML 注释格式无效"));
                    }
                    self.skip_until(b"-->")?;
                    return self.next_tag();
                }
                b'[' => {
                    let mut marker = [0u8; 6];
                    self.read_exact_bytes(&mut marker)?;
                    if &marker != b"CDATA[" {
                        return Err(invalid("工作表 XML 声明无效"));
                    }
                    self.skip_until(b"]]>")?;
                    return self.next_tag();
                }
                b'D' | b'd' => return Err(invalid("工作表 XML 不支持 DocType")),
                _ => return Err(invalid("工作表 XML 不支持声明标记")),
            }
        }
        if first == b'?' {
            self.skip_until(b"?>")?;
            return self.next_tag();
        }

        let mut raw = Vec::with_capacity(64);
        raw.push(b'<');
        raw.push(first);
        let mut quote = None;
        loop {
            let byte = self
                .read_byte()?
                .ok_or_else(|| invalid("工作表 XML 标记未闭合"))?;
            raw.push(byte);
            if raw.len() > MAX_TAG_BYTES {
                return Err(invalid("工作表 XML 单个标记超出安全范围"));
            }
            match (quote, byte) {
                (Some(expected), actual) if expected == actual => quote = None,
                (None, b'\'' | b'"') => quote = Some(byte),
                (None, b'>') => break,
                _ => (),
            }
        }
        let (name, closing, empty) = parse_tag_header(&raw)?;
        Ok(Some(Tag {
            start,
            end: self.offset,
            raw,
            name,
            closing,
            empty,
        }))
    }

    fn read_byte(&mut self) -> Result<Option<u8>> {
        let available = self
            .input
            .fill_buf()
            .map_err(|error| invalid(error.to_string()))?;
        if available.is_empty() {
            return Ok(None);
        }
        let byte = available[0];
        self.consume(1);
        Ok(Some(byte))
    }

    fn read_exact_bytes(&mut self, output: &mut [u8]) -> Result<()> {
        for byte in output {
            *byte = self
                .read_byte()?
                .ok_or_else(|| invalid("工作表 XML 标记不完整"))?;
        }
        Ok(())
    }
}

#[derive(Debug)]
struct CellState {
    coordinate: (u32, u32),
    wanted: bool,
    start: u64,
    open: Vec<u8>,
    existing_formula: bool,
}

pub(super) fn plan<R: Read>(reader: R, edits: &BTreeMap<(u32, u32), &Edit>) -> Result<Plan> {
    if edits.is_empty() {
        return Err(invalid("没有可应用的工作表差异"));
    }
    let mut scanner = Scanner::new(std::io::BufReader::new(reader));
    let mut current: Option<CellState> = None;
    let mut found = BTreeMap::<(u32, u32), ()>::new();
    let mut replacements = Vec::new();
    let mut protected = false;
    let mut merged = Vec::<((u32, u32), (u32, u32))>::new();
    let mut stack = Vec::<String>::new();

    while let Some(tag) = scanner.next_tag()? {
        if scanner.offset > XML_LIMIT {
            return Err(invalid("工作表 XML 超出安全读取上限"));
        }
        if tag.closing {
            if stack.pop().as_deref() != Some(tag.name.as_str()) {
                return Err(invalid("工作表 XML 元素嵌套错误"));
            }
        } else if !tag.empty {
            stack.push(tag.name.clone());
        }
        match (tag.name.as_str(), tag.closing, tag.empty) {
            ("sheetProtection", false, _) => protected = true,
            ("mergeCell", false, _) => {
                let reference =
                    attribute(&tag.raw, "ref")?.ok_or_else(|| invalid("合并单元格缺少范围"))?;
                merged.push(parse_range(&reference)?);
            }
            ("c", false, false) => {
                if current.is_some() {
                    return Err(invalid("工作表单元格嵌套错误"));
                }
                let reference =
                    attribute(&tag.raw, "r")?.ok_or_else(|| invalid("单元格缺少坐标"))?;
                let coordinate = address(&reference)?;
                let wanted = edits.contains_key(&coordinate);
                current = Some(CellState {
                    coordinate,
                    wanted,
                    start: tag.start,
                    open: tag.raw,
                    existing_formula: false,
                });
            }
            ("c", false, true) => {
                let reference =
                    attribute(&tag.raw, "r")?.ok_or_else(|| invalid("空单元格缺少坐标"))?;
                let coordinate = address(&reference)?;
                if let Some(edit) = edits.get(&coordinate) {
                    if found.insert(coordinate, ()).is_some() {
                        return Err(invalid("工作表中存在重复的单元格坐标"));
                    }
                    let mut open = tag.raw.clone();
                    set_cell_type(&mut open, value_type(&edit.value))?;
                    let mut bytes = open;
                    bytes.pop();
                    bytes.pop();
                    bytes.extend_from_slice(b">");
                    bytes.extend_from_slice(&cell_body(&edit.value)?);
                    bytes.extend_from_slice(b"</c>");
                    replacements.push(Replacement {
                        start: tag.start,
                        end: tag.end,
                        bytes,
                    });
                }
            }
            ("c", true, _) => {
                let cell = current
                    .take()
                    .ok_or_else(|| invalid("工作表单元格闭合标记无效"))?;
                if cell.wanted {
                    if found.insert(cell.coordinate, ()).is_some() {
                        return Err(invalid("工作表中存在重复的单元格坐标"));
                    }
                    let edit = edits
                        .get(&cell.coordinate)
                        .expect("目标单元格已由调用方登记");
                    if cell.existing_formula && !matches!(edit.value, Value::Formula(_)) {
                        return Err(invalid("含公式的单元格只能用新的受支持公式替换"));
                    }
                    let mut open = cell.open;
                    set_cell_type(&mut open, value_type(&edit.value))?;
                    let mut bytes = open;
                    bytes.extend_from_slice(&cell_body(&edit.value)?);
                    bytes.extend_from_slice(b"</c>");
                    replacements.push(Replacement {
                        start: cell.start,
                        end: tag.end,
                        bytes,
                    });
                }
            }
            ("f", false, false) if current.as_ref().is_some_and(|cell| cell.wanted) => {
                let attrs = attributes(&tag.raw)?;
                if !attrs.is_empty() {
                    return Err(invalid("不支持共享、数组或带属性公式的单元格编辑"));
                }
                current.as_mut().unwrap().existing_formula = true;
            }
            ("f", false, true) if current.as_ref().is_some_and(|cell| cell.wanted) => {
                return Err(invalid("不支持空公式或共享公式占位单元格编辑"));
            }
            ("extLst", false, _) if current.as_ref().is_some_and(|cell| cell.wanted) => {
                return Err(invalid("目标单元格含扩展数据，拒绝破坏性写回"));
            }
            (_, false, _) if current.as_ref().is_some_and(|cell| cell.wanted) => {
                if !matches!(tag.name.as_str(), "c" | "is" | "t" | "v" | "f") {
                    return Err(invalid("目标单元格含未支持的 OOXML 子结构"));
                }
            }
            _ => (),
        }
    }
    if current.is_some() {
        return Err(invalid("工作表单元格未闭合"));
    }
    if !stack.is_empty() {
        return Err(invalid("工作表 XML 元素未闭合"));
    }
    if protected {
        return Err(invalid("工作表已保护，不能安全修改"));
    }
    if found.len() != edits.len() {
        return Err(invalid("只能修改工作表中已存在的单元格"));
    }
    for (start, end) in merged {
        if edits.keys().any(|coordinate| {
            coordinate.0 >= start.0
                && coordinate.0 <= end.0
                && coordinate.1 >= start.1
                && coordinate.1 <= end.1
        }) {
            return Err(invalid("不能直接修改合并区域中的单元格"));
        }
    }
    replacements.sort_by_key(|replacement| replacement.start);
    if replacements
        .windows(2)
        .any(|pair| pair[0].end > pair[1].start)
    {
        return Err(invalid("单元格差异范围重叠"));
    }
    Ok(Plan { replacements })
}

pub(super) fn apply<R: Read, W: Write>(mut reader: R, writer: &mut W, plan: Plan) -> Result<()> {
    let mut offset = 0u64;
    let mut buffer = [0u8; 64 * 1024];
    for replacement in plan.replacements {
        copy_bytes(&mut reader, writer, replacement.start - offset, &mut buffer)?;
        discard_bytes(
            &mut reader,
            replacement.end - replacement.start,
            &mut buffer,
        )?;
        writer
            .write_all(&replacement.bytes)
            .map_err(|error| invalid(error.to_string()))?;
        offset = replacement.end;
    }
    std::io::copy(&mut reader, writer).map_err(|error| invalid(error.to_string()))?;
    Ok(())
}

fn copy_bytes<R: Read, W: Write>(
    reader: &mut R,
    writer: &mut W,
    mut count: u64,
    buffer: &mut [u8],
) -> Result<()> {
    while count > 0 {
        let wanted = count.min(buffer.len() as u64) as usize;
        let read = reader
            .read(&mut buffer[..wanted])
            .map_err(|error| invalid(error.to_string()))?;
        if read == 0 {
            return Err(invalid("工作表 XML 在写回时被截断"));
        }
        writer
            .write_all(&buffer[..read])
            .map_err(|error| invalid(error.to_string()))?;
        count -= read as u64;
    }
    Ok(())
}

fn discard_bytes<R: Read>(reader: &mut R, mut count: u64, buffer: &mut [u8]) -> Result<()> {
    while count > 0 {
        let wanted = count.min(buffer.len() as u64) as usize;
        let read = reader
            .read(&mut buffer[..wanted])
            .map_err(|error| invalid(error.to_string()))?;
        if read == 0 {
            return Err(invalid("工作表 XML 在写回时被截断"));
        }
        count -= read as u64;
    }
    Ok(())
}

fn parse_tag_header(raw: &[u8]) -> Result<(String, bool, bool)> {
    let mut start = 1;
    let closing = raw.get(start) == Some(&b'/');
    if closing {
        start += 1;
    }
    let name_start = start;
    while raw
        .get(start)
        .is_some_and(|byte| !byte.is_ascii_whitespace() && !matches!(byte, b'/' | b'>'))
    {
        start += 1;
    }
    if name_start == start {
        return Err(invalid("工作表 XML 标记缺少名称"));
    }
    let name = std::str::from_utf8(&raw[name_start..start])
        .map_err(|_| invalid("工作表 XML 标记名称无效"))?;
    let local = name.rsplit(':').next().unwrap_or(name).to_owned();
    let empty = !closing
        && raw[..raw.len() - 1]
            .iter()
            .rev()
            .find(|byte| !byte.is_ascii_whitespace())
            == Some(&b'/');
    Ok((local, closing, empty))
}

fn attributes(raw: &[u8]) -> Result<Vec<(String, String, usize, usize, usize, usize)>> {
    let mut index = 1usize;
    if raw.get(index) == Some(&b'/') {
        return Ok(Vec::new());
    }
    while raw
        .get(index)
        .is_some_and(|byte| !byte.is_ascii_whitespace() && !matches!(byte, b'/' | b'>'))
    {
        index += 1;
    }
    let mut result = Vec::new();
    while index < raw.len() {
        while raw.get(index).is_some_and(u8::is_ascii_whitespace) {
            index += 1;
        }
        if matches!(raw.get(index), Some(b'/') | Some(b'>') | None) {
            break;
        }
        let name_start = index;
        while raw
            .get(index)
            .is_some_and(|byte| !byte.is_ascii_whitespace() && !matches!(byte, b'=' | b'/' | b'>'))
        {
            index += 1;
        }
        if name_start == index {
            return Err(invalid("工作表 XML 属性名无效"));
        }
        let name = std::str::from_utf8(&raw[name_start..index])
            .map_err(|_| invalid("工作表 XML 属性名无效"))?
            .to_owned();
        while raw.get(index).is_some_and(u8::is_ascii_whitespace) {
            index += 1;
        }
        if raw.get(index) != Some(&b'=') {
            return Err(invalid("工作表 XML 属性缺少等号"));
        }
        index += 1;
        while raw.get(index).is_some_and(u8::is_ascii_whitespace) {
            index += 1;
        }
        let quote = *raw
            .get(index)
            .ok_or_else(|| invalid("工作表 XML 属性值缺失"))?;
        if quote != b'\'' && quote != b'"' {
            return Err(invalid("工作表 XML 属性值引号无效"));
        }
        index += 1;
        let value_start = index;
        while raw.get(index) != Some(&quote) {
            if index >= raw.len() {
                return Err(invalid("工作表 XML 属性值未闭合"));
            }
            index += 1;
        }
        let value_end = index;
        let decoded = quick_xml::escape::unescape(
            std::str::from_utf8(&raw[value_start..value_end])
                .map_err(|_| invalid("工作表 XML 属性值无效"))?,
        )
        .map_err(|_| invalid("工作表 XML 属性值无效"))?
        .into_owned();
        index += 1;
        result.push((name, decoded, name_start, value_start, value_end, index));
    }
    Ok(result)
}

fn attribute(raw: &[u8], wanted: &str) -> Result<Option<String>> {
    Ok(attributes(raw)?
        .into_iter()
        .find(|(name, ..)| name.rsplit(':').next() == Some(wanted))
        .map(|(_, value, ..)| value))
}

fn set_cell_type(open: &mut Vec<u8>, value_type: Option<&str>) -> Result<()> {
    let attrs = attributes(open)?;
    let existing = attrs.iter().find(|(name, ..)| name == "t");
    match (existing, value_type) {
        (Some((_, _, name_start, _, _, end)), Some(value)) => {
            let quote_start = open[*name_start..*end]
                .iter()
                .position(|byte| *byte == b'\'' || *byte == b'"')
                .map(|offset| *name_start + offset)
                .ok_or_else(|| invalid("单元格类型属性无效"))?;
            let quote = open[quote_start];
            let quote_end = open[quote_start + 1..*end]
                .iter()
                .position(|byte| *byte == quote)
                .map(|offset| quote_start + 1 + offset)
                .ok_or_else(|| invalid("单元格类型属性无效"))?;
            open.splice(quote_start + 1..quote_end, value.as_bytes().iter().copied());
        }
        (Some((_, _, name_start, _, _, end)), None) => {
            let remove_start = open[..*name_start]
                .iter()
                .rposition(|byte| byte.is_ascii_whitespace())
                .unwrap_or(*name_start);
            open.drain(remove_start..*end);
        }
        (None, Some(value)) => {
            let close = open
                .iter()
                .rposition(|byte| *byte == b'>')
                .ok_or_else(|| invalid("单元格开始标记无效"))?;
            let before_close = open[..close]
                .iter()
                .rposition(|byte| !byte.is_ascii_whitespace())
                .ok_or_else(|| invalid("单元格开始标记无效"))?;
            let insert = if open[before_close] == b'/' {
                before_close
            } else {
                close
            };
            open.splice(insert..insert, format!(" t=\"{value}\"").bytes());
        }
        (None, None) => (),
    }
    Ok(())
}

fn value_type(value: &Value) -> Option<&'static str> {
    match value {
        Value::Text(_) => Some("inlineStr"),
        Value::Bool(_) => Some("b"),
        Value::Number(_) | Value::Formula(_) => None,
    }
}

fn cell_body(value: &Value) -> Result<Vec<u8>> {
    let markup = match value {
        Value::Text(text) => format!("<is><t xml:space=\"preserve\">{}</t></is>", escape(text)),
        Value::Number(number) => format!("<v>{}</v>", escape(number)),
        Value::Bool(value) => format!("<v>{}</v>", if *value { "1" } else { "0" }),
        Value::Formula(formula) => format!("<f>{}</f>", escape(formula)),
    };
    Ok(markup.into_bytes())
}

fn escape(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

fn parse_range(value: &str) -> Result<((u32, u32), (u32, u32))> {
    let mut parts = value.split(':');
    let first = address(parts.next().ok_or_else(|| invalid("合并范围无效"))?)?;
    let last = address(parts.next().ok_or_else(|| invalid("合并范围无效"))?)?;
    if parts.next().is_some() || first.0 > last.0 || first.1 > last.1 {
        return Err(invalid("合并范围无效"));
    }
    Ok((first, last))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn edit(address: &str, value: Value) -> Edit {
        Edit {
            sheet: 0,
            address: address.into(),
            value,
        }
    }

    fn apply_one(source: &str, item: &Edit) -> Result<String> {
        let coordinate = address(&item.address)?;
        let plan = plan(
            Cursor::new(source.as_bytes()),
            &BTreeMap::from([(coordinate, item)]),
        )?;
        let mut output = Vec::new();
        apply(Cursor::new(source.as_bytes()), &mut output, plan)?;
        String::from_utf8(output).map_err(|error| invalid(error.to_string()))
    }

    #[test]
    fn edits_only_cell_payload_and_preserves_style_and_neighbors() {
        let source = r#"<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1" custom="keep"><c r="A1" s="7" t="inlineStr"><is><t>old</t></is></c><c r="B1"><v>8</v></c></row></sheetData></worksheet>"#;
        let output = apply_one(source, &edit("A1", Value::Text(" new & <value> ".into()))).unwrap();
        assert!(output.contains(r#"<row r="1" custom="keep"><c r="A1" s="7" t="inlineStr"><is><t xml:space="preserve"> new &amp; &lt;value&gt; </t></is></c><c r="B1"><v>8</v></c></row>"#));
    }

    #[test]
    fn formula_edit_removes_cached_value_and_rejects_shared_formula() {
        let source = r#"<worksheet><sheetData><row r="1"><c r="A1"><f>SUM(B1:B2)</f><v>42</v></c></row></sheetData></worksheet>"#;
        let output = apply_one(source, &edit("A1", Value::Formula("SUM(B1:B3)".into()))).unwrap();
        assert!(output.contains("<c r=\"A1\"><f>SUM(B1:B3)</f></c>"));
        let shared = r#"<worksheet><sheetData><row r="1"><c r="A1"><f t="shared" si="0" ref="A1:A2">B1</f><v>1</v></c></row></sheetData></worksheet>"#;
        assert!(apply_one(shared, &edit("A1", Value::Formula("B1+1".into()))).is_err());
    }

    #[test]
    fn rejects_protection_merge_and_missing_cells() {
        let protected = r#"<worksheet><sheetProtection sheet="1"/><sheetData><row><c r="A1"><v>1</v></c></row></sheetData></worksheet>"#;
        let merged = r#"<worksheet><sheetData><row><c r="A1"><v>1</v></c></row></sheetData><mergeCells><mergeCell ref="A1:B1"/></mergeCells></worksheet>"#;
        let ordinary =
            r#"<worksheet><sheetData><row><c r="A1"><v>1</v></c></row></sheetData></worksheet>"#;
        assert!(apply_one(protected, &edit("A1", Value::Number("2".into()))).is_err());
        assert!(apply_one(merged, &edit("B1", Value::Number("2".into()))).is_err());
        assert!(apply_one(ordinary, &edit("B1", Value::Number("2".into()))).is_err());
    }
}
