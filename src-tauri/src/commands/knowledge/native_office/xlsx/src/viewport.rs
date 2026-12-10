use std::collections::{BTreeMap, BTreeSet};
use std::io::BufRead;
use std::io::Read;

use quick_xml::events::Event;
use quick_xml::Reader;

use crate::{address, invalid, Cell, Result};

pub(super) struct SheetIndex {
    xml: Vec<u8>,
    rows: Vec<(u32, usize)>,
    data_start: usize,
    data_end: usize,
    ordered: bool,
}

impl SheetIndex {
    pub(super) fn cells(
        &self,
        top: u32,
        left: u32,
        bottom: u32,
        right: u32,
    ) -> Result<Vec<Cell>> {
        if !self.ordered {
            return cells(
                &self.xml[self.data_start..self.data_end],
                top,
                left,
                bottom,
                right,
            );
        }
        let start = self.rows.partition_point(|(row, _)| *row < top);
        if start >= self.rows.len() || self.rows[start].0 > bottom {
            return Ok(Vec::new());
        }
        let end = self
            .rows
            .partition_point(|(row, _)| *row <= bottom)
            .min(self.rows.len());
        let from = self.rows[start].1;
        let to = self
            .rows
            .get(end)
            .map(|(_, offset)| *offset)
            .unwrap_or(self.data_end);
        if from >= to {
            return Ok(Vec::new());
        }
        cells(&self.xml[from..to], top, left, bottom, right)
    }
}

pub(super) fn index<R: Read>(input: R) -> Result<SheetIndex> {
    let mut xml = Vec::new();
    input
        .take(crate::XML_LIMIT + 1)
        .read_to_end(&mut xml)?;
    if xml.len() as u64 > crate::XML_LIMIT {
        return Err(invalid("工作表 XML 超过安全展开限制"));
    }
    let mut reader = Reader::from_reader(xml.as_slice());
    reader.config_mut().trim_text(false);
    let mut buffer = Vec::new();
    let mut rows = Vec::new();
    let mut data_start = 0;
    let mut data_end = xml.len();
    let mut ordered = true;
    loop {
        match reader
            .read_event_into(&mut buffer)
            .map_err(|err| invalid(format!("工作表 XML 无效: {err}")))?
        {
            Event::Start(element) if local(element.name().as_ref()) == b"row" => {
                let end = reader.buffer_position() as usize;
                if let Some(offset) = xml[..end.min(xml.len())]
                    .iter()
                    .rposition(|byte| *byte == b'<')
                {
                    if let Some(value) = attr(&element, b"r", &reader)? {
                        if let Ok(row) = value.parse::<u32>() {
                            if rows.last().map(|(last, _)| row <= *last).unwrap_or(false) {
                                ordered = false;
                            }
                            rows.push((row, offset));
                        }
                    }
                }
            }
            Event::Start(element) if local(element.name().as_ref()) == b"sheetData" => {
                data_start = reader.buffer_position() as usize;
            }
            Event::End(element) if local(element.name().as_ref()) == b"sheetData" => {
                let end = reader.buffer_position() as usize;
                if let Some(offset) = xml[..end.min(xml.len())]
                    .iter()
                    .rposition(|byte| *byte == b'<')
                {
                    data_end = offset;
                    break;
                }
            }
            Event::DocType(_) => return Err(invalid("不支持 XML DocType")),
            Event::Eof => break,
            _ => (),
        }
        buffer.clear();
    }
    Ok(SheetIndex {
        xml,
        rows,
        data_start,
        data_end,
        ordered,
    })
}

fn local(name: &[u8]) -> &[u8] {
    name.rsplit(|byte| *byte == b':').next().unwrap_or(name)
}

fn attr<R: BufRead>(
    element: &quick_xml::events::BytesStart<'_>,
    name: &[u8],
    reader: &Reader<R>,
) -> Result<Option<String>> {
    for item in element.attributes().with_checks(true) {
        let item = item.map_err(|err| invalid(format!("工作表 XML 属性错误: {err}")))?;
        if local(item.key.as_ref()) == name {
            return item
                .decode_and_unescape_value(reader.decoder())
                .map(|value| Some(value.into_owned()))
                .map_err(|err| invalid(format!("工作表 XML 属性值错误: {err}")));
        }
    }
    Ok(None)
}

fn decode_text(raw: &str) -> Result<String> {
    let value = quick_xml::escape::unescape(raw)
        .map_err(|err| invalid(format!("单元格 XML 文本无效: {err}")))?;
    Ok(value.into_owned())
}

fn decode_ref(reference: &quick_xml::events::BytesRef<'_>) -> Result<String> {
    let name = reference
        .decode()
        .map_err(|err| invalid(format!("单元格字符引用无效: {err}")))?;
    if name.starts_with('#') {
        let character = reference
            .resolve_char_ref()
            .map_err(|err| invalid(format!("字符引用无效: {err}")))?
            .ok_or_else(|| invalid("字符引用无效"))?;
        Ok(character.to_string())
    } else {
        Ok(match name.as_ref() {
            "amp" => "&",
            "lt" => "<",
            "gt" => ">",
            "apos" => "'",
            "quot" => "\"",
            _ => return Err(invalid("不支持此实体引用")),
        }
        .into())
    }
}

#[derive(Default)]
struct Builder {
    address: String,
    kind: String,
    style: Option<u32>,
    value: String,
    formula: Option<String>,
    capture: Option<u8>,
}

pub(super) fn cells<R: BufRead>(
    input: R,
    top: u32,
    left: u32,
    bottom: u32,
    right: u32,
) -> Result<Vec<Cell>> {
    let mut reader = Reader::from_reader(input);
    reader.config_mut().trim_text(false);
    let mut buffer = Vec::new();
    let mut cell: Option<Builder> = None;
    let mut cells = Vec::new();
    let mut previous_row = 0u32;
    let mut rows_ascending = true;
    'read: loop {
        match reader
            .read_event_into(&mut buffer)
            .map_err(|err| invalid(format!("工作表 XML 无效: {err}")))?
        {
            Event::Start(element) => match local(element.name().as_ref()) {
                b"row" => {
                    if let Some(value) = attr(&element, b"r", &reader)? {
                        match value.parse::<u32>() {
                            Ok(row) => {
                                if row <= previous_row {
                                    rows_ascending = false;
                                }
                                previous_row = row;
                                if rows_ascending && row > bottom {
                                    break 'read;
                                }
                            }
                            Err(_) => rows_ascending = false,
                        }
                    } else {
                        rows_ascending = false;
                    }
                }
                b"c" => {
                    let reference =
                        attr(&element, b"r", &reader)?.ok_or_else(|| invalid("单元格缺少坐标"))?;
                    let (row, column) = address(&reference)?;
                    cell = Some(Builder {
                        address: reference,
                        kind: attr(&element, b"t", &reader)?.unwrap_or_default(),
                        style: attr(&element, b"s", &reader)?
                            .map(|value| value.parse().map_err(|_| invalid("单元格样式索引无效")))
                            .transpose()?,
                        capture: if row < top || row > bottom || column < left || column > right {
                            Some(0)
                        } else {
                            None
                        },
                        ..Builder::default()
                    });
                }
                b"v" if cell.is_some() => cell.as_mut().unwrap().capture = Some(1),
                b"f" if cell.is_some() => cell.as_mut().unwrap().capture = Some(2),
                b"t" if cell.is_some() => cell.as_mut().unwrap().capture = Some(3),
                _ => (),
            },
            Event::Empty(element) if local(element.name().as_ref()) == b"c" => {
                let reference =
                    attr(&element, b"r", &reader)?.ok_or_else(|| invalid("空单元格缺少坐标"))?;
                let (row, column) = address(&reference)?;
                if row >= top && row <= bottom && column >= left && column <= right {
                    cells.push(Cell {
                        address: reference,
                        value: String::new(),
                        formula: None,
                        style: attr(&element, b"s", &reader)?
                            .map(|value| value.parse().map_err(|_| invalid("单元格样式索引无效")))
                            .transpose()?,
                        kind: attr(&element, b"t", &reader)?.unwrap_or_default(),
                    });
                }
            }
            Event::Text(text)
                if cell
                    .as_ref()
                    .is_some_and(|builder| builder.capture != Some(0)) =>
            {
                let text = text
                    .xml10_content()
                    .map_err(|err| invalid(format!("单元格 XML 文本无效: {err}")))?;
                let decoded = decode_text(&text)?;
                append(cell.as_mut().unwrap(), &decoded);
            }
            Event::GeneralRef(reference)
                if cell
                    .as_ref()
                    .is_some_and(|builder| builder.capture != Some(0)) =>
            {
                let decoded = decode_ref(&reference)?;
                append(cell.as_mut().unwrap(), &decoded);
            }
            Event::End(element) => match local(element.name().as_ref()) {
                b"v" | b"f" | b"t" if cell.is_some() => cell.as_mut().unwrap().capture = None,
                b"c" => {
                    if let Some(builder) = cell.take() {
                        let (row, column) = address(&builder.address)?;
                        if builder.capture != Some(0)
                            && row >= top
                            && row <= bottom
                            && column >= left
                            && column <= right
                        {
                            cells.push(Cell {
                                address: builder.address,
                                value: builder.value,
                                formula: builder.formula,
                                style: builder.style,
                                kind: builder.kind,
                            });
                        }
                    }
                }
                _ => (),
            },
            Event::DocType(_) => return Err(invalid("不支持 XML DocType")),
            Event::Eof => break,
            _ => (),
        }
        buffer.clear();
    }
    cells.sort_by_key(|cell| address(&cell.address).unwrap_or((u32::MAX, u32::MAX)));
    Ok(cells)
}

fn append(builder: &mut Builder, value: &str) {
    match builder.capture {
        Some(1 | 3) => builder.value.push_str(value),
        Some(2) => builder
            .formula
            .get_or_insert_with(String::new)
            .push_str(value),
        _ => (),
    }
}

pub(super) fn indices(cells: &[Cell]) -> Result<BTreeSet<usize>> {
    cells
        .iter()
        .filter(|cell| cell.kind == "s")
        .map(|cell| {
            cell.value
                .parse()
                .map_err(|_| invalid("共享字符串索引无效"))
        })
        .collect()
}

pub(super) fn resolve_strings<R: BufRead>(
    input: R,
    wanted: &BTreeSet<usize>,
    cells: &mut [Cell],
) -> Result<()> {
    if wanted.is_empty() {
        return Ok(());
    }
    let mut reader = Reader::from_reader(input);
    reader.config_mut().trim_text(false);
    let mut buffer = Vec::new();
    let mut ordinal = 0usize;
    let mut inside_item = false;
    let mut inside_text = false;
    let mut text = String::new();
    let mut found = BTreeMap::new();
    'read: loop {
        match reader
            .read_event_into(&mut buffer)
            .map_err(|err| invalid(format!("共享字符串 XML 无效: {err}")))?
        {
            Event::Start(element) => match local(element.name().as_ref()) {
                b"si" => {
                    inside_item = true;
                    text.clear();
                }
                b"t" if inside_item => inside_text = true,
                _ => (),
            },
            Event::Empty(element) if local(element.name().as_ref()) == b"si" => {
                if wanted.contains(&ordinal) {
                    found.insert(ordinal, String::new());
                }
                ordinal += 1;
            }
            Event::Text(event) if inside_text => {
                let value = event
                    .xml10_content()
                    .map_err(|err| invalid(format!("共享字符串 XML 文本无效: {err}")))?;
                text.push_str(&decode_text(&value)?);
            }
            Event::GeneralRef(reference) if inside_text => text.push_str(&decode_ref(&reference)?),
            Event::End(element) => match local(element.name().as_ref()) {
                b"t" => inside_text = false,
                b"si" => {
                    if wanted.contains(&ordinal) {
                        found.insert(ordinal, text.clone());
                        if found.len() == wanted.len() {
                            break 'read;
                        }
                    }
                    ordinal += 1;
                    inside_item = false;
                    text.clear();
                }
                _ => (),
            },
            Event::DocType(_) => return Err(invalid("不支持 XML DocType")),
            Event::Eof => break,
            _ => (),
        }
        buffer.clear();
    }
    if wanted.iter().any(|index| !found.contains_key(index)) {
        return Err(invalid("共享字符串索引超出范围"));
    }
    for cell in cells.iter_mut().filter(|cell| cell.kind == "s") {
        let index: usize = cell
            .value
            .parse()
            .map_err(|_| invalid("共享字符串索引无效"))?;
        cell.value = found
            .get(&index)
            .ok_or_else(|| invalid("共享字符串索引超出范围"))?
            .clone();
    }
    Ok(())
}

pub(super) fn read_all_strings<R: BufRead>(input: R) -> Result<Vec<String>> {
    let mut reader = Reader::from_reader(input);
    reader.config_mut().trim_text(false);
    let mut buffer = Vec::new();
    let mut values = Vec::new();
    let mut inside_item = false;
    let mut inside_text = false;
    let mut text = String::new();
    loop {
        match reader
            .read_event_into(&mut buffer)
            .map_err(|err| invalid(format!("共享字符串 XML 无效: {err}")))?
        {
            Event::Start(element) => match local(element.name().as_ref()) {
                b"si" => {
                    inside_item = true;
                    text.clear();
                }
                b"t" if inside_item => inside_text = true,
                _ => (),
            },
            Event::Empty(element) if local(element.name().as_ref()) == b"si" => {
                values.push(String::new());
            }
            Event::Text(event) if inside_text => {
                let value = event
                    .xml10_content()
                    .map_err(|err| invalid(format!("共享字符串 XML 文本无效: {err}")))?;
                text.push_str(&decode_text(&value)?);
            }
            Event::GeneralRef(reference) if inside_text => text.push_str(&decode_ref(&reference)?),
            Event::End(element) => match local(element.name().as_ref()) {
                b"t" => inside_text = false,
                b"si" => {
                    values.push(std::mem::take(&mut text));
                    inside_item = false;
                }
                _ => (),
            },
            Event::DocType(_) => return Err(invalid("不支持 XML DocType")),
            Event::Eof => break,
            _ => (),
        }
        buffer.clear();
    }
    Ok(values)
}

pub(super) fn apply_cached_strings(cells: &mut [Cell], values: &[String]) -> Result<()> {
    for cell in cells.iter_mut().filter(|cell| cell.kind == "s") {
        let index: usize = cell
            .value
            .parse()
            .map_err(|_| invalid("共享字符串索引无效"))?;
        cell.value = values
            .get(index)
            .ok_or_else(|| invalid("共享字符串索引超出范围"))?
            .clone();
    }
    Ok(())
}
