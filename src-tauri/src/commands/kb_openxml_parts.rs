//! BUG-022: classify inert Office package parts independently of active content.
//! Graphics are inspected as XML, never inserted into the host document.
use std::{
    collections::{HashMap, HashSet},
    io::BufRead,
};

pub(super) fn is_embedding(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    ["word/embeddings/", "ppt/embeddings/", "xl/embeddings/"]
        .iter()
        .any(|root| lower.starts_with(root))
}

pub(super) fn embedded_format(name: &str) -> Option<&'static str> {
    if !is_embedding(name) {
        return None;
    }
    match name.rsplit_once('.')?.1.to_ascii_lowercase().as_str() {
        "docx" => Some("docx"),
        "pptx" => Some("pptx"),
        "xlsx" => Some("xlsx"),
        _ => None,
    }
}

pub(super) fn embedded_relationship_source(name: &str) -> Option<String> {
    let (parent, filename) = name.rsplit_once("/_rels/")?;
    let source = format!("{parent}/{}", filename.strip_suffix(".rels")?);
    embedded_format(&source)?;
    Some(source)
}

/// OLE 复合文档（CFB）头部签名。CR-142 第 3 条：`embeddings/` 下的真实 OLE 对象。
const OLE_SIGNATURE: [u8; 8] = [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];

/// BUG-054：OLE Package（Ole10Native）根存储 CLSID。
const PACKAGE_CLSID: &str = "0003000c-0000-0000-c000-000000000046";

/// `embeddings/` 下、非 ZIP 嵌入包的 OLE 复合文档候选。
/// 扩展名必须是 `.bin`／`.ole`，避免把未知二进制误当 OLE 放行。
pub(super) fn ole_part(name: &str) -> bool {
    if !is_embedding(name) || embedded_format(name).is_some() {
        return false;
    }
    name.rsplit_once('.')
        .map(|(_, ext)| matches!(ext.to_ascii_lowercase().as_str(), "bin" | "ole"))
        .unwrap_or(false)
}

/// 严格解析目录/FAT/MiniFAT并实际读完每个流；只接受无活动内容的旧版Word/Excel对象。
/// 原对象仍须由离线计划完全移除，绝不传给文档内核。
pub(super) fn validate_ole(bytes: &[u8]) -> Result<(), String> {
    use super::super::onlyoffice::open_task::checkpoint;
    use std::io::{Cursor, Read};
    if bytes.len() < 512 || bytes[..8] != OLE_SIGNATURE {
        return Err("OLE签名或结构无效".into());
    }
    validate_ole_chains(bytes)?;
    let mut cfb =
        cfb::CompoundFile::open_strict(Cursor::new(bytes)).map_err(|_| "OLE目录或扇区表无效")?;
    let entries: Vec<_> = cfb
        .walk()
        .take(8193)
        .map(|e| {
            (
                e.path().to_owned(),
                e.is_stream(),
                e.len(),
                e.clsid().to_string(),
            )
        })
        .collect();
    if entries.len() > 8192 {
        return Err("OLE目录超限".into());
    }
    let has_stream = |wanted: &str| {
        entries.iter().any(|(path, stream, ..)| {
            *stream && path.to_string_lossy().eq_ignore_ascii_case(wanted)
        })
    };
    let excel = has_stream("/Workbook") || has_stream("/Book");
    let word = has_stream("/WordDocument");
    if excel && word {
        return Err("OLE对象类型未知或不唯一".into());
    }
    // BUG-054：OLE Package 对象以根 CLSID 与 `\x01Ole10Native` 流识别；其余未知对象仍拒绝。
    let package = !excel
        && !word
        && has_stream("/\u{1}Ole10Native")
        && cfb
            .entry("/")
            .map(|entry| entry.clsid().to_string() == PACKAGE_CLSID)
            .unwrap_or(false);
    if !excel && !word && !package {
        return Err("OLE对象类型未知或不唯一".into());
    }
    let mut expanded = 0u64;
    for (path, stream, len, clsid) in entries {
        checkpoint()?;
        let name = path.to_string_lossy().to_ascii_lowercase();
        // Package 的标准元数据流名含 `\u{3}ObjInfo`；其它类型保持原控制字符门禁。
        let control_allowed: &[char] = if package {
            &['\u{1}', '\u{3}', '\u{5}']
        } else {
            &['\u{1}', '\u{5}']
        };
        if name
            .chars()
            .any(|c| c.is_control() && !control_allowed.contains(&c))
        {
            return Err("OLE目录含非法字符".into());
        }
        if name == "/" {
            let allowed: &[&str] = if package {
                &[PACKAGE_CLSID]
            } else if excel {
                &[
                    "00000000-0000-0000-0000-000000000000",
                    "00020820-0000-0000-c000-000000000046",
                ]
            } else {
                &[
                    "00000000-0000-0000-0000-000000000000",
                    "00020906-0000-0000-c000-000000000046",
                ]
            };
            if !allowed.contains(&clsid.as_str()) {
                return Err("OLE对象类不受支持".into());
            }
            continue;
        }
        let allowed_streams: &[&str] = if package {
            &[
                "/\u{1}compobj",
                "/\u{1}ole10native",
                "/\u{3}objinfo",
                "/\u{5}summaryinformation",
                "/\u{5}documentsummaryinformation",
            ]
        } else {
            &[
                "/workbook",
                "/book",
                "/worddocument",
                "/0table",
                "/1table",
                "/data",
                "/\u{1}compobj",
                "/\u{1}ole",
                "/\u{1}objinfo",
                "/\u{5}summaryinformation",
                "/\u{5}documentsummaryinformation",
            ]
        };
        if !stream || !allowed_streams.contains(&name.as_str()) {
            return Err("OLE含宏、控件、外链或未知流".into());
        }
        expanded = expanded.checked_add(len).ok_or("OLE展开量异常")?;
        if expanded > bytes.len() as u64 {
            return Err("OLE流累计长度越界".into());
        }
        let mut s = cfb.open_stream(&path).map_err(|_| "OLE流链无效")?;
        let mut data = Vec::new();
        let mut block = [0u8; 65536];
        loop {
            checkpoint()?;
            let n = s.read(&mut block).map_err(|_| "OLE流扇区无效")?;
            if n == 0 {
                break;
            }
            data.extend_from_slice(&block[..n]);
        }
        if data.len() as u64 != len {
            return Err("OLE流长度不符".into());
        }
        if package && name == "/\u{1}ole10native" {
            validate_package_native(&data)?;
        }
        if name == "/\u{1}ole"
            && (data.len() < 8 || u32::from_le_bytes(data[4..8].try_into().unwrap()) & 1 != 0)
        {
            return Err("OLE含活动链接".into());
        }
        // BIFF外部工作簿、DDE、宏页和加密记录在惰性白名单之外。
        if name == "/workbook" || name == "/book" {
            let mut at = 0;
            let mut bof = false;
            let mut eof = false;
            while at + 4 <= data.len() {
                let id = u16::from_le_bytes(data[at..at + 2].try_into().unwrap());
                let size = u16::from_le_bytes(data[at + 2..at + 4].try_into().unwrap()) as usize;
                at += 4;
                if at + size > data.len() {
                    return Err("OLE工作簿记录越界".into());
                }
                if [0x002f, 0x01ae, 0x0023, 0x0017, 0x00d3].contains(&id) {
                    return Err("OLE工作簿含外链、宏或加密".into());
                }
                if id == 0x0809 {
                    if size < 4
                        || !matches!(
                            u16::from_le_bytes(data[at + 2..at + 4].try_into().unwrap()),
                            0x0005 | 0x0010 | 0x0020
                        )
                    {
                        return Err("OLE工作簿含未知或宏子流".into());
                    }
                    bof = true;
                }
                if id == 0x0085 && (size < 6 || data[at + 5] != 0) {
                    return Err("OLE工作簿含非普通工作表".into());
                }
                if id == 0x000a {
                    eof = true;
                }
                at += size;
            }
            if at != data.len() || !bof || !eof {
                return Err("OLE工作簿结构无效".into());
            }
        }
        if name == "/worddocument" {
            if data.len() < 32
                || data[..2] != [0xec, 0xa5]
                || u16::from_le_bytes(data[10..12].try_into().unwrap()) & 0x8100 != 0
            {
                return Err("OLE Word正文头部无效或已加密".into());
            }
        }
        let ascii = String::from_utf8_lossy(&data).to_ascii_lowercase();
        let wide = String::from_utf16_lossy(
            &data
                .chunks_exact(2)
                .map(|b| u16::from_le_bytes([b[0], b[1]]))
                .collect::<Vec<_>>(),
        )
        .to_ascii_lowercase();
        if name == "/worddocument"
            && [ascii, wide].iter().any(|s| {
                s.split('\u{13}').skip(1).any(|field| {
                    let instruction = field
                        .split(['\u{14}', '\u{15}'])
                        .next()
                        .unwrap_or("")
                        .trim_start();
                    ["ddeauto", "dde ", "includetext ", "includepicture "]
                        .iter()
                        .any(|v| instruction.starts_with(v))
                })
            })
        {
            return Err("OLE Word字段含活动或外部引用".into());
        }
    }
    Ok(())
}

/// BUG-054：校验 OLE Package 的 `\x01Ole10Native` 结构。
/// 只接受 flags=2 的嵌入包，对全部长度/偏移做有界检查；载荷只作不透明字节保存，
/// 不解包、不执行、不落盘、不交给内核。
fn validate_package_native(data: &[u8]) -> Result<(), String> {
    let u32_at = |at: usize| -> Result<usize, String> {
        let end = at.checked_add(4).ok_or("OLE包对象结构越界")?;
        let raw: [u8; 4] = data
            .get(at..end)
            .ok_or("OLE包对象结构不完整")?
            .try_into()
            .map_err(|_| "OLE包对象结构不完整")?;
        Ok(u32::from_le_bytes(raw) as usize)
    };
    if data.len() < 10 {
        return Err("OLE包对象结构不完整".into());
    }
    let total = u32_at(0)?;
    if total != data.len() - 4 {
        return Err("OLE包对象总长度不符".into());
    }
    if u16::from_le_bytes([data[4], data[5]]) != 2 {
        return Err("OLE包对象不是受检嵌入数据".into());
    }
    let mut at = 6usize;
    let skip_cstring = |at: &mut usize| -> Result<(), String> {
        let tail = data.get(*at..).ok_or("OLE包对象结构不完整")?;
        let end = tail
            .iter()
            .position(|&b| b == 0)
            .ok_or("OLE包对象字符串未结束")?;
        *at = (*at).checked_add(end + 1).ok_or("OLE包对象结构越界")?;
        Ok(())
    };
    skip_cstring(&mut at)?; // label
    skip_cstring(&mut at)?; // source path
    let _reserved = u32_at(at)?;
    at = at.checked_add(4).ok_or("OLE包对象结构越界")?;
    let temp_len = u32_at(at)?;
    at = at.checked_add(4).ok_or("OLE包对象结构越界")?;
    let temp_end = at.checked_add(temp_len).ok_or("OLE包对象临时路径越界")?;
    if temp_len == 0 || temp_end > data.len() || data[temp_end - 1] != 0 {
        return Err("OLE包对象临时路径越界".into());
    }
    at = temp_end;
    let size = u32_at(at)?;
    at = at.checked_add(4).ok_or("OLE包对象结构越界")?;
    let end = at.checked_add(size).ok_or("OLE包对象嵌入数据越界")?;
    if size == 0 || end > data.len() {
        return Err("OLE包对象嵌入数据越界".into());
    }
    Ok(())
}

fn validate_ole_chains(bytes: &[u8]) -> Result<(), String> {
    const FREE: u32 = 0xffff_ffff;
    const END: u32 = 0xffff_fffe;
    let u32at = |at: usize| -> Result<u32, String> {
        Ok(u32::from_le_bytes(
            bytes
                .get(at..at + 4)
                .ok_or("OLE扇区表越界")?
                .try_into()
                .unwrap(),
        ))
    };
    let shift = u16::from_le_bytes(bytes[30..32].try_into().unwrap());
    let version = u16::from_le_bytes(bytes[26..28].try_into().unwrap());
    if !matches!((version, shift), (3, 9) | (4, 12))
        || bytes[28..30] != [0xfe, 0xff]
        || bytes[32..34] != [6, 0]
    {
        return Err("OLE版本或扇区大小无效".into());
    }
    let sector = 1usize << shift;
    if bytes.len() % sector != 0 || bytes.len() < sector * 2 {
        return Err("OLE扇区长度无效".into());
    }
    let count = bytes.len() / sector - 1;
    let sector_bytes = |id: u32| -> Result<&[u8], String> {
        if id as usize >= count {
            return Err("OLE扇区越界".into());
        }
        Ok(&bytes[(id as usize + 1) * sector..(id as usize + 2) * sector])
    };
    let values = |data: &[u8]| {
        data.chunks_exact(4)
            .map(|v| u32::from_le_bytes(v.try_into().unwrap()))
            .collect::<Vec<_>>()
    };
    let fat_count = u32at(44)? as usize;
    if fat_count == 0 || fat_count > count {
        return Err("OLE FAT数量无效".into());
    }
    let mut fat_ids: Vec<_> = values(&bytes[76..512])
        .into_iter()
        .filter(|i| *i != FREE)
        .collect();
    let mut difat = u32at(68)?;
    let difat_count = u32at(72)? as usize;
    let mut difat_seen = HashSet::new();
    if difat_count > count {
        return Err("OLE DIFAT数量越界".into());
    }
    for _ in 0..difat_count {
        if !difat_seen.insert(difat) {
            return Err("OLE DIFAT循环".into());
        }
        let v = values(sector_bytes(difat)?);
        fat_ids.extend(v[..v.len() - 1].iter().filter(|i| **i != FREE).copied());
        difat = *v.last().unwrap();
    }
    if difat_count > 0 && difat != END {
        return Err("OLE DIFAT链未结束".into());
    }
    if fat_ids.len() != fat_count
        || fat_ids.iter().copied().collect::<HashSet<_>>().len() != fat_count
    {
        return Err("OLE FAT目录不一致".into());
    }
    let mut fat = Vec::new();
    for id in &fat_ids {
        fat.extend(values(sector_bytes(*id)?));
    }
    if fat.len() < count {
        return Err("OLE FAT缺少扇区".into());
    }
    for id in &fat_ids {
        if fat[*id as usize] != 0xffff_fffd {
            return Err("OLE FAT扇区标识无效".into());
        }
    }
    for id in &difat_seen {
        if fat[*id as usize] != 0xffff_fffc {
            return Err("OLE DIFAT扇区标识无效".into());
        }
    }
    fn acyclic(table: &[u32], limit: usize) -> Result<(), String> {
        let mut done = vec![false; limit];
        for start in 0..limit {
            if done[start] {
                continue;
            }
            let mut path = HashSet::new();
            let mut id = start as u32;
            while id < 0xffff_fffa {
                let i = id as usize;
                if i >= limit {
                    return Err("OLE分配链越界".into());
                }
                if done[i] {
                    break;
                }
                if !path.insert(i) {
                    return Err("OLE分配链循环".into());
                }
                id = table[i];
            }
            for i in path {
                done[i] = true;
            }
        }
        Ok(())
    }
    acyclic(&fat, count)?;
    fn chain(table: &[u32], start: u32) -> Result<Vec<u32>, String> {
        let mut result = Vec::new();
        let mut id = start;
        while id != 0xffff_fffe {
            if id as usize >= table.len() || result.len() > table.len() {
                return Err("OLE流链无效".into());
            }
            result.push(id);
            id = table[id as usize];
        }
        Ok(result)
    }
    let dir_chain = chain(&fat, u32at(48)?)?;
    let mut directory = Vec::new();
    for id in &dir_chain {
        directory.extend_from_slice(sector_bytes(*id)?);
    }
    let mini_count = u32at(64)? as usize;
    if mini_count > count {
        return Err("OLE MiniFAT数量越界".into());
    }
    let mini_chain = if mini_count == 0 {
        Vec::new()
    } else {
        chain(&fat, u32at(60)?)?
    };
    if mini_chain.len() != mini_count {
        return Err("OLE MiniFAT长度不符".into());
    }
    let mut mini = Vec::new();
    for id in &mini_chain {
        mini.extend(values(sector_bytes(*id)?));
    }
    acyclic(&mini, mini.len())?;
    let mut allocated: HashSet<u32> = fat_ids
        .into_iter()
        .chain(difat_seen)
        .chain(dir_chain)
        .chain(mini_chain)
        .collect();
    let mut mini_allocated = HashSet::new();
    for entry in directory.chunks_exact(128) {
        let kind = entry[66];
        if kind != 2 && kind != 5 {
            continue;
        }
        let start = u32::from_le_bytes(entry[116..120].try_into().unwrap());
        let len = u64::from_le_bytes(entry[120..128].try_into().unwrap());
        if len == 0 {
            continue;
        }
        let small = kind == 2 && len < 4096;
        let table = if small { &mini } else { &fat };
        let ids = chain(table, start)?;
        let unit = if small { 64 } else { sector } as u64;
        if ids.len() as u64 != len.div_ceil(unit) {
            return Err("OLE流扇区数量不符".into());
        }
        let used = if small {
            &mut mini_allocated
        } else {
            &mut allocated
        };
        for id in ids {
            if !used.insert(id) {
                return Err("OLE流扇区重叠".into());
            }
        }
    }
    Ok(())
}

/// OLE 关系：`oleObject`／`package` 类型，源部件是当前格式的 XML 主部件或图表，
/// 目标是 `embeddings/` 下的 `.bin`／`.ole`。
pub(super) fn ole_relationship(name: &str, attrs: &HashMap<String, String>) -> bool {
    let Some(source) = relationship_source(name) else {
        return false;
    };
    let source_ok = source == "word/document.xml"
        || (source.starts_with("word/")
            && ["header", "footer", "footnotes", "endnotes"]
                .iter()
                .any(|p| source.trim_start_matches("word/").starts_with(p))
            && source.ends_with(".xml"))
        || (source.starts_with("ppt/slides/slide") && source.ends_with(".xml"))
        || (source.starts_with("xl/worksheets/sheet") && source.ends_with(".xml"));
    source_ok
        && !attrs
            .get("targetmode")
            .is_some_and(|m| !m.eq_ignore_ascii_case("Internal"))
        && attrs.get("type").is_some_and(|kind| {
            relationship_is(kind, "oleObject") || relationship_is(kind, "package")
        })
}

fn package_type(format: &str) -> &'static str {
    match format {
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        _ => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    }
}

/// 与check_xml共用OPC相对路径规则；目标只可以是实际文件，不能是目录。
pub(super) fn relationship_target(
    name: &str,
    target: &str,
    names: &HashSet<String>,
) -> Result<Option<String>, String> {
    let parent = if name == "_rels/.rels" {
        ""
    } else {
        name.rsplit_once("/_rels/")
            .map(|v| v.0)
            .ok_or("CORRUPT: 关系部件路径无效")?
    };
    if target.contains(':')
        || target.contains('\\')
        || target.starts_with("//")
        || target.contains('%')
    {
        return Err("UNSUPPORTED_RESTRICTED: 文档关系目标不是受检包内路径".into());
    }
    let path = target.split('#').next().unwrap_or("");
    if path.is_empty() {
        return Ok(None);
    }
    let mut parts: Vec<&str> = if path.starts_with('/') {
        Vec::new()
    } else {
        parent.split('/').filter(|p| !p.is_empty()).collect()
    };
    for part in path.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                if parts.pop().is_none() {
                    return Err("UNSUPPORTED_RESTRICTED: 包关系越界".into());
                }
            }
            _ => parts.push(part),
        }
    }
    let resolved = parts.join("/");
    if !names.contains(&resolved) {
        return Err("CORRUPT: 文档关系指向不存在的包部件".into());
    }
    Ok(Some(resolved))
}

pub(super) fn relationship_is(kind: &str, suffix: &str) -> bool {
    [
        "http://schemas.openxmlformats.org/officeDocument/2006/relationships/",
        "http://purl.oclc.org/ooxml/officeDocument/relationships/",
    ]
    .iter()
    .any(|prefix| kind.strip_prefix(prefix) == Some(suffix))
}

pub(super) fn chart_part(name: &str) -> bool {
    ["ppt/charts/", "word/charts/", "xl/charts/"]
        .iter()
        .any(|root| {
            name.strip_prefix(root)
                .is_some_and(|file| !file.contains('/') && file.ends_with(".xml"))
        })
}

pub(super) fn relationship_source(name: &str) -> Option<String> {
    let (parent, file) = name.rsplit_once("/_rels/")?;
    Some(format!("{parent}/{}", file.strip_suffix(".rels")?))
}

pub(super) fn cached_external_relation(name: &str, attrs: &HashMap<String, String>) -> bool {
    attrs
        .get("targetmode")
        .is_some_and(|mode| mode.eq_ignore_ascii_case("External"))
        && relationship_source(name).is_some_and(|source| chart_part(&source))
        && attrs.get("type").is_some_and(|kind| {
            relationship_is(kind, "oleObject") || relationship_is(kind, "package")
        })
        && attrs.get("target").is_some_and(|target| {
            !target.trim().is_empty() && !target.chars().any(char::is_control)
        })
}

/// CR-168：普通文档里只是引用的外部关系（超链接、Word 模板）。只校验形态，不解析目标、
/// 不访问网络、不进入 external 集合；真正的宏、活动对象、外部更新关系仍由原规则拒绝。
pub(super) fn inert_external_relation(name: &str, attrs: &HashMap<String, String>) -> bool {
    let is_external = attrs
        .get("targetmode")
        .is_some_and(|mode| mode.eq_ignore_ascii_case("External"));
    if !is_external {
        return false;
    }
    let is_hyperlink = attrs
        .get("type")
        .is_some_and(|kind| relationship_is(kind, "hyperlink"));
    let is_attached_template = relationship_source(name)
        .is_some_and(|source| source == "word/settings.xml")
        && attrs
            .get("type")
            .is_some_and(|kind| relationship_is(kind, "attachedTemplate"));
    (is_hyperlink || is_attached_template)
        && attrs.get("target").is_some_and(|target| {
            !target.trim().is_empty() && !target.chars().any(char::is_control)
        })
}

pub(super) fn workbook_link_part(name: &str) -> bool {
    name.strip_prefix("xl/externalLinks/externalLink")
        .and_then(|tail| tail.strip_suffix(".xml"))
        .is_some_and(|number| !number.is_empty() && number.bytes().all(|c| c.is_ascii_digit()))
}
pub(super) fn workbook_link_relation(name: &str, attrs: &HashMap<String, String>) -> bool {
    attrs
        .get("targetmode")
        .is_some_and(|mode| mode.eq_ignore_ascii_case("External"))
        && relationship_source(name).is_some_and(|source| workbook_link_part(&source))
        && attrs
            .get("type")
            .is_some_and(|kind| relationship_is(kind, "externalLinkPath"))
        && attrs.get("target").is_some_and(|target| {
            !target.trim().is_empty() && !target.chars().any(char::is_control)
        })
}

/// 只散列图表已经保存的数值缓存，不读取公式所指向的Excel。
#[derive(Default)]
pub(super) struct ChartCache {
    depth: usize,
    numeric_depth: Option<usize>,
    point: Option<String>,
    value: Option<String>,
    series: Vec<Vec<(String, String)>>,
}
impl ChartCache {
    pub(super) fn event(&mut self, event: &quick_xml::events::Event<'_>) -> Result<(), String> {
        use quick_xml::events::Event;
        match event {
            Event::Start(tag) | Event::Empty(tag) => {
                let local = tag.local_name();
                let local = local.as_ref();
                if local == b"numCache" {
                    if self.numeric_depth.is_some() {
                        return Err("CORRUPT: 图表缓存嵌套无效".into());
                    }
                    self.numeric_depth = Some(self.depth);
                    self.series.push(Vec::new());
                }
                if self.numeric_depth.is_some() && local == b"pt" {
                    let tag = std::str::from_utf8(tag).map_err(|_| "CORRUPT: 图表缓存编码无效")?;
                    self.point = super::xml_attributes(tag)?.get("idx").cloned();
                }
                if self.numeric_depth.is_some() && local == b"v" {
                    self.value = Some(String::new());
                }
                if matches!(event, Event::Start(_)) {
                    self.depth += 1;
                } else {
                    match local {
                        b"numCache" => self.numeric_depth = None,
                        b"pt" => self.finish_point()?,
                        _ => {}
                    }
                }
            }
            Event::Text(text) => {
                if let Some(value) = &mut self.value {
                    value.push_str(&text.decode().map_err(|_| "CORRUPT: 图表缓存编码无效")?);
                }
            }
            Event::End(tag) => {
                self.depth = self
                    .depth
                    .checked_sub(1)
                    .ok_or("CORRUPT: 图表缓存结构无效")?;
                match tag.local_name().as_ref() {
                    b"pt" => self.finish_point()?,
                    b"numCache" => self.numeric_depth = None,
                    _ => {}
                }
            }
            _ => {}
        }
        Ok(())
    }
    fn finish_point(&mut self) -> Result<(), String> {
        let Some(index) = self.point.take() else {
            return Ok(());
        };
        let value = self.value.take().unwrap_or_default();
        let value = value.trim();
        let canonical = if value.is_empty()
            || [
                "#N/A", "#DIV/0!", "#VALUE!", "#REF!", "#NAME?", "#NUM!", "#NULL!", "#SPILL!",
                "#CALC!",
            ]
            .contains(&value)
        {
            value.to_string()
        } else {
            let number: f64 = value.parse().map_err(|_| "CORRUPT: 图表数值缓存无效")?;
            if !number.is_finite() {
                return Err("CORRUPT: 图表数值缓存无效".into());
            }
            number.to_bits().to_string()
        };
        let index: u64 = index.parse().map_err(|_| "CORRUPT: 图表缓存索引无效")?;
        if let Some(series) = self.series.last_mut() {
            series.push((index.to_string(), canonical));
        }
        Ok(())
    }
    pub(super) fn signature(&self) -> Option<String> {
        self.digest(false)
    }
    pub(super) fn comparable_signature(&self) -> Option<String> {
        self.digest(true)
    }
    fn digest(&self, normalize_gap: bool) -> Option<String> {
        use sha2::{Digest, Sha256};
        if self.series.iter().all(Vec::is_empty) {
            return None;
        }
        let mut series = self.series.clone();
        for points in &mut series {
            if normalize_gap {
                for (_, value) in points.iter_mut() {
                    if value == "#N/A" {
                        value.clear();
                    }
                }
            }
            points.sort();
        }
        Some(format!(
            "{:x}",
            Sha256::digest(serde_json::to_vec(&series).ok()?)
        ))
    }
}

/// externalData也是本包图表工作簿的标准元素；只有关联关系能决定是否外部。
pub(super) fn embedded_reference(name: &str, tag: &str) -> Result<Option<(String, bool)>, String> {
    let element = tag
        .split_ascii_whitespace()
        .next()
        .unwrap_or("")
        .trim_end_matches('/')
        .rsplit(':')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    if !["externaldata", "oleobject", "oleobj"].contains(&element.as_str()) {
        return Ok(None);
    }
    let attrs = super::xml_attributes(tag)?;
    if attrs
        .get("type")
        .is_some_and(|v| v.eq_ignore_ascii_case("Link"))
    {
        return Err(restricted(name, "部件包含宏、活动对象或外部更新字段"));
    }
    // 命名空间前缀可能由Office重写；只接受一个带前缀的关系id，拒绝歧义。
    let ids: Vec<_> = attrs
        .iter()
        .filter(|(key, _)| key.ends_with(":id"))
        .map(|(_, value)| value)
        .collect();
    if ids.len() != 1 || ids[0].is_empty() {
        return Err(restricted(name, "部件包含宏、活动对象或外部更新字段"));
    }
    Ok(Some((ids[0].clone(), element == "externaldata")))
}

#[derive(Default)]
pub(super) struct EmbeddedLinks {
    relationships: HashMap<(String, String), (String, Option<String>)>,
    references: Vec<(String, String, bool)>,
    external: HashSet<(String, String)>,
    caches: HashMap<String, String>,
    workbook_external: HashSet<(String, String)>,
    workbook_references: HashSet<(String, String)>,
}
impl EmbeddedLinks {
    pub(super) fn cache(&mut self, name: &str, cache: &ChartCache) {
        if let Some(signature) = cache.signature() {
            self.caches.insert(name.into(), signature);
        }
    }
    pub(super) fn record(
        &mut self,
        name: &str,
        tag: &str,
        names: &HashSet<String>,
    ) -> Result<(), String> {
        if name.ends_with(".rels") {
            let element = tag
                .split_ascii_whitespace()
                .next()
                .unwrap_or("")
                .trim_end_matches('/')
                .rsplit(':')
                .next()
                .unwrap_or("");
            if element != "Relationship" {
                return Ok(());
            }
            let attrs = super::xml_attributes(tag)?;
            let Some(id) = attrs.get("id") else {
                return Err("CORRUPT: 文档关系缺少Id".into());
            };
            let kind = attrs.get("type").cloned().unwrap_or_default();
            let workbook_external = workbook_link_relation(name, &attrs);
            let external = cached_external_relation(name, &attrs) || workbook_external;
            let inert = inert_external_relation(name, &attrs);
            let target = if external {
                if workbook_external {
                    self.workbook_external.insert((name.into(), id.clone()));
                } else {
                    self.external.insert((name.into(), id.clone()));
                }
                None
            } else if inert {
                None
            } else {
                relationship_target(
                    name,
                    attrs.get("target").ok_or("CORRUPT: 关系缺少Target")?,
                    names,
                )?
            };
            if !external
                && !inert
                && (relationship_is(&kind, "package") || relationship_is(&kind, "oleObject"))
            {
                if target
                    .as_ref()
                    .and_then(|path| embedded_format(path))
                    .is_none()
                    && !(ole_relationship(name, &attrs)
                        && target.as_ref().is_some_and(|path| ole_part(path)))
                {
                    return Err(restricted(name, "部件包含宏、活动对象或外部更新字段"));
                }
            }
            if self
                .relationships
                .insert((name.into(), id.clone()), (kind, target))
                .is_some()
            {
                return Err("CORRUPT: 文档关系Id重复".into());
            }
        } else {
            let element = tag
                .split_ascii_whitespace()
                .next()
                .unwrap_or("")
                .trim_end_matches('/')
                .rsplit(':')
                .next()
                .unwrap_or("");
            if workbook_link_part(name) && ["ddeLink", "oleLink"].contains(&element) {
                return Err(restricted(name, "工作簿包含活动外部对象"));
            }
            if workbook_link_part(name) && element == "externalBook" {
                let attrs = super::xml_attributes(tag)?;
                let id = attrs
                    .iter()
                    .find(|(key, _)| key.ends_with(":id"))
                    .map(|(_, v)| v.clone())
                    .ok_or("CORRUPT: 外链工作簿缺少关系Id")?;
                let (parent, file) = name.rsplit_once('/').ok_or("CORRUPT")?;
                self.workbook_references
                    .insert((format!("{parent}/_rels/{file}.rels"), id));
            }
            if let Some((id, chart)) = embedded_reference(name, tag)? {
                self.references.push((name.into(), id, chart));
            }
        }
        Ok(())
    }
    pub(super) fn validate(&self) -> Result<(), String> {
        let mut used_external = HashSet::new();
        for (source, id, chart) in &self.references {
            let (parent, filename) = source.rsplit_once('/').unwrap_or(("", source));
            let rels = if parent.is_empty() {
                format!("_rels/{filename}.rels")
            } else {
                format!("{parent}/_rels/{filename}.rels")
            };
            let key = (rels, id.clone());
            if self.external.contains(&key) {
                if !chart || !chart_part(source) || !self.caches.contains_key(source) {
                    return Err(restricted(source, "外链图表缺少可离线使用的数据缓存"));
                }
                used_external.insert(key);
                continue;
            }
            let valid = self.relationships.get(&key).is_some_and(|(kind, target)| {
                let format = target.as_ref().and_then(|path| embedded_format(path));
                (format.is_some() || (!*chart && target.as_ref().is_some_and(|p| ole_part(p))))
                    && if *chart {
                        format == Some("xlsx") && relationship_is(kind, "package")
                    } else {
                        relationship_is(kind, "package") || relationship_is(kind, "oleObject")
                    }
            });
            if !valid {
                return Err(restricted(source, "部件包含宏、活动对象或外部更新字段"));
            }
        }
        for ((rels, id), (kind, target)) in &self.relationships {
            if target.as_ref().is_some_and(|p| ole_part(p)) {
                let source = relationship_source(rels).ok_or("CORRUPT: OLE关系源无效")?;
                if !self
                    .references
                    .iter()
                    .any(|(s, i, chart)| s == &source && i == id && !*chart)
                    || !(relationship_is(kind, "oleObject") || relationship_is(kind, "package"))
                {
                    return Err(restricted(rels, "OLE关系缺少唯一对象位置"));
                }
            }
        }
        if self.external != used_external {
            return Err("UNSUPPORTED_RESTRICTED: 外部关系没有对应的缓存图表".into());
        }
        if self.workbook_external != self.workbook_references {
            return Err("UNSUPPORTED_RESTRICTED: 外链工作簿关系不完整".into());
        }
        Ok(())
    }
}

pub(super) struct EmbeddedTemp {
    file: Option<std::fs::File>,
    path: std::path::PathBuf,
}
impl EmbeddedTemp {
    pub(super) fn new() -> Result<Self, String> {
        let path =
            std::env::temp_dir().join(format!("nestcraft-openxml-{}.tmp", uuid::Uuid::new_v4()));
        let file = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create_new(true)
            .open(&path)
            .map_err(|_| "READ_FAILED: 无法创建嵌入文档检查副本")?;
        Ok(Self {
            file: Some(file),
            path,
        })
    }
    pub(super) fn file(&mut self) -> &mut std::fs::File {
        self.file.as_mut().unwrap()
    }
    pub(super) fn path(&self) -> &std::path::Path {
        &self.path
    }
}
impl Drop for EmbeddedTemp {
    fn drop(&mut self) {
        drop(self.file.take());
        let _ = std::fs::remove_file(&self.path);
    }
}

pub(super) fn restricted(name: &str, reason: &str) -> String {
    // Only an already validated package-relative name; no local source path or body.
    let name: String = name.chars().filter(|c| !c.is_control()).take(240).collect();
    format!("UNSUPPORTED_RESTRICTED: {reason}（部件：{name}）")
}

pub(super) fn printer_type(name: &str) -> Option<&'static str> {
    let lower = name.to_ascii_lowercase();
    for (root, kind) in [
        ("word", "wordprocessingml"),
        ("xl", "spreadsheetml"),
        ("ppt", "presentationml"),
    ] {
        if lower
            .strip_prefix(&format!("{root}/printersettings/printersettings"))
            .and_then(|v| v.strip_suffix(".bin"))
            .is_some_and(|v| !v.is_empty() && v.bytes().all(|b| b.is_ascii_digit()))
        {
            return Some(match kind {
                "wordprocessingml" => {
                    "application/vnd.openxmlformats-officedocument.wordprocessingml.printersettings"
                }
                "spreadsheetml" => {
                    "application/vnd.openxmlformats-officedocument.spreadsheetml.printersettings"
                }
                _ => "application/vnd.openxmlformats-officedocument.presentationml.printersettings",
            });
        }
    }
    None
}

#[derive(Default)]
pub(super) struct ContentTypes {
    defaults: HashMap<String, String>,
    overrides: HashMap<String, String>,
}
impl ContentTypes {
    pub(super) fn record(&mut self, tag: &str) -> Result<(), String> {
        let attrs = super::xml_attributes(tag)?;
        let element = tag
            .split_ascii_whitespace()
            .next()
            .unwrap_or("")
            .trim_end_matches('/')
            .rsplit(':')
            .next()
            .unwrap_or("");
        let Some(kind) = attrs.get("contenttype") else {
            return Ok(());
        };
        let destination = match element {
            "Default" => attrs
                .get("extension")
                .map(|v| (&mut self.defaults, v.to_ascii_lowercase())),
            "Override" => attrs
                .get("partname")
                .map(|v| (&mut self.overrides, v.trim_start_matches('/').to_string())),
            _ => None,
        };
        if let Some((map, key)) = destination {
            if map.insert(key, kind.to_ascii_lowercase()).is_some() {
                return Err("CORRUPT: OpenXML内容类型重复".into());
            }
        }
        Ok(())
    }
    pub(super) fn kind(&self, name: &str) -> Option<&str> {
        self.overrides
            .get(name)
            .or_else(|| {
                name.rsplit_once('.')
                    .and_then(|(_, ext)| self.defaults.get(&ext.to_ascii_lowercase()))
            })
            .map(String::as_str)
    }
    pub(super) fn validate_embedded_main(&self, name: &str, format: &str) -> Result<(), String> {
        let expected = format!("{}.main+xml", package_type(format));
        if self.kind(name) != Some(expected.as_str()) {
            return Err(restricted(name, "部件内容类型与用途不符或缺失"));
        }
        Ok(())
    }
    pub(super) fn validate(
        &self,
        names: &HashSet<String>,
        printers: &HashSet<String>,
    ) -> Result<(), String> {
        for name in names {
            let lower = name.to_ascii_lowercase();
            let kind = self.kind(name).unwrap_or("");
            if ["vbaproject", "macroenabled", "activex"]
                .iter()
                .any(|v| kind.contains(v))
            {
                return Err(restricted(name, "部件声明包含宏或活动对象，当前不支持打开"));
            }
            let expected = if ole_part(name) {
                Some("application/vnd.openxmlformats-officedocument.oleobject")
            } else if let Some(format) = embedded_format(name) {
                Some(package_type(format))
            } else if let Some(source) = embedded_relationship_source(name) {
                if !names.contains(&source) {
                    return Err("CORRUPT: 嵌入文档关系缺少来源部件".into());
                }
                Some("application/vnd.openxmlformats-package.relationships+xml")
            } else if let Some(kind) = printer_type(name) {
                Some(kind)
            } else if lower.ends_with(".svg") {
                Some("image/svg+xml")
            } else if lower.ends_with(".vml") {
                Some("application/vnd.openxmlformats-officedocument.vmldrawing")
            } else {
                None
            };
            if let Some(expected) = expected {
                if kind != expected {
                    return Err(restricted(name, "部件内容类型与用途不符或缺失"));
                }
                if printer_type(name).is_some() && !printers.contains(name) {
                    return Err(restricted(name, "打印设置缺少有效的包内关系"));
                }
            }
            if !ole_part(name) && kind.contains("oleobject") {
                return Err(restricted(name, "OLE声明与部件用途不符"));
            }
            if expected.is_none()
                && [
                    "image/svg+xml",
                    "application/vnd.openxmlformats-officedocument.vmldrawing",
                ]
                .contains(&kind)
            {
                return Err(restricted(name, "图形声明与包内路径不符"));
            }
        }
        Ok(())
    }
}

fn graphic_value(value: &str) -> bool {
    let value = value.to_ascii_lowercase();
    if value.contains('\\')
        || value.contains('@')
        || [
            "javascript:",
            "vbscript:",
            "expression(",
            "-moz-binding",
            "behavior:",
            "http:",
            "https:",
            "file:",
            "data:",
        ]
        .iter()
        .any(|v| value.contains(v))
    {
        return false;
    }
    if value.contains("/*") || value.contains("*/") {
        return false;
    }
    let compact: String = value.chars().filter(|c| !c.is_whitespace()).collect();
    if compact.contains("url") && !compact.contains("url(") {
        return false;
    }
    let mut rest = compact.as_str();
    while let Some(at) = rest.find("url(") {
        rest = &rest[at + 4..];
        let Some(end) = rest.find(')') else {
            return false;
        };
        if !rest[..end]
            .trim()
            .trim_matches(['\'', '"'])
            .starts_with('#')
        {
            return false;
        }
        rest = &rest[end + 1..];
    }
    true
}

pub(super) fn check_graphic<R: BufRead>(input: R, name: &str) -> Result<(), String> {
    use quick_xml::events::Event;
    use quick_xml::name::ResolveResult;
    let svg = name.to_ascii_lowercase().ends_with(".svg");
    let mut reader = quick_xml::NsReader::from_reader(input);
    let mut buffer = Vec::new();
    let mut root = false;
    let mut depth = 0usize;
    let mut in_style = false;
    let mut style = String::new();
    loop {
        let event = reader
            .read_event_into(&mut buffer)
            .map_err(|_| restricted(name, "图形XML无效或校验失败"))?;
        let starts = matches!(&event, Event::Start(_));
        match event {
            Event::Eof => break,
            Event::DocType(_) | Event::PI(_) => {
                return Err(restricted(name, "图形包含外部实体或活动指令"))
            }
            Event::Start(ref tag) | Event::Empty(ref tag) => {
                let tag_name = tag.name();
                let full = std::str::from_utf8(tag_name.as_ref())
                    .map_err(|_| restricted(name, "图形编码无效"))?
                    .to_ascii_lowercase();
                let local = full.rsplit(':').next().unwrap_or("");
                let allowed = if svg {
                    [
                        "svg",
                        "g",
                        "defs",
                        "path",
                        "rect",
                        "circle",
                        "ellipse",
                        "line",
                        "polyline",
                        "polygon",
                        "text",
                        "tspan",
                        "textpath",
                        "title",
                        "desc",
                        "lineargradient",
                        "radialgradient",
                        "stop",
                        "clippath",
                        "mask",
                        "pattern",
                        "use",
                        "image",
                        "style",
                    ]
                    .contains(&local)
                } else {
                    [
                        "xml",
                        "shape",
                        "shapetype",
                        "group",
                        "rect",
                        "roundrect",
                        "oval",
                        "line",
                        "polyline",
                        "arc",
                        "curve",
                        "path",
                        "stroke",
                        "fill",
                        "formulas",
                        "f",
                        "shadow",
                        "imagedata",
                        "textbox",
                        "txbxcontent",
                        "p",
                        "r",
                        "t",
                        "ppr",
                        "rpr",
                        "br",
                        "tab",
                        "shapelayout",
                        "idmap",
                        "lock",
                        "clientdata",
                        "moveWithCells",
                        "sizeWithCells",
                        "anchor",
                        "autofill",
                        "row",
                        "column",
                        "visible",
                        "div",
                        "span",
                        "font",
                        "b",
                        "i",
                        "u",
                        "s",
                        "textpath",
                        "wrap",
                        "skew",
                        "extrusion",
                        "callout",
                        "handles",
                        "h",
                    ]
                    .iter()
                    .any(|v| v.eq_ignore_ascii_case(local))
                };
                if !allowed {
                    return Err(restricted(name, "图形包含脚本、活动控件或未支持的元素"));
                }
                if depth == 0 {
                    if root || (svg && local != "svg") || (!svg && local != "xml") {
                        return Err(restricted(name, "图形根元素无效"));
                    }
                    root = true;
                }
                let vml_shadow = !svg
                    && local == "shadow"
                    && matches!(
                        reader.resolve_element(tag_name).0,
                        ResolveResult::Bound(namespace) if namespace.as_ref() == b"urn:schemas-microsoft-com:vml"
                    );
                for attr in tag.attributes() {
                    let attr = attr.map_err(|_| restricted(name, "图形属性无效"))?;
                    let key = std::str::from_utf8(attr.key.as_ref())
                        .map_err(|_| restricted(name, "图形编码无效"))?
                        .to_ascii_lowercase();
                    let key_local = key.rsplit(':').next().unwrap_or("");
                    let value = attr
                        .decode_and_unescape_value(reader.decoder())
                        .map_err(|_| restricted(name, "图形实体无效"))?;
                    if key == "xmlns" || key.starts_with("xmlns:") {
                        continue;
                    }
                    let shadow_switch = vml_shadow
                        && attr.key.as_ref() == b"on"
                        && matches!(value.as_ref(), "t" | "f" | "true" | "false" | "1" | "0");
                    if (key_local.starts_with("on") && !shadow_switch)
                        || (["href", "src"].contains(&key_local) && !value.starts_with('#'))
                        || !graphic_value(&value)
                    {
                        return Err(restricted(name, "图形包含脚本或外部资源"));
                    }
                    if local == "clientdata"
                        && key_local == "objecttype"
                        && !value.eq_ignore_ascii_case("note")
                    {
                        return Err(restricted(name, "VML包含活动控件"));
                    }
                }
                if in_style {
                    return Err(restricted(name, "图形样式包含嵌套元素"));
                }
                in_style = starts && local == "style";
                if in_style {
                    style.clear();
                }
                if starts {
                    depth += 1;
                }
            }
            Event::End(_) => {
                if in_style && !graphic_value(&style) {
                    return Err(restricted(name, "图形样式包含外部资源"));
                }
                depth = depth
                    .checked_sub(1)
                    .ok_or_else(|| restricted(name, "图形XML层级无效"))?;
                in_style = false;
            }
            Event::Text(text) => {
                let text = text
                    .decode()
                    .map_err(|_| restricted(name, "图形编码无效"))?;
                if text.contains('\0') {
                    return Err(restricted(name, "图形含无效字符"));
                }
                if in_style {
                    style.push_str(&text);
                } else if depth == 0 && !text.trim().is_empty() {
                    return Err(restricted(name, "图形根外有内容"));
                }
            }
            Event::CData(_) => return Err(restricted(name, "图形包含未支持的CDATA内容")),
            Event::GeneralRef(reference) => {
                let value = std::str::from_utf8(&reference)
                    .map_err(|_| restricted(name, "图形实体无效"))?;
                let decoded = super::xml_unescape(&format!("&{value};"))
                    .map_err(|_| restricted(name, "图形包含自定义实体"))?;
                if in_style {
                    style.push_str(&decoded);
                }
            }
            _ => {}
        }
        buffer.clear();
    }
    if !root || depth != 0 {
        return Err(restricted(name, "图形内容为空或结构不完整"));
    }
    Ok(())
}
