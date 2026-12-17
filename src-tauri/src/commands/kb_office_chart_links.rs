//! BUG-022 v4：内核只看到离线图表缓存；签名保存时恢复原连接，绝不读取连接目标。
use super::super::onlyoffice::open_task::{checkpoint, copy_checked};
use super::openxml_parts::{self as parts, ChartCache, EmbeddedTemp};
use quick_xml::events::Event;
use std::{
    collections::{HashMap, HashSet},
    fs::File,
    io::{Read, Write},
    ops::Range,
    path::{Path, PathBuf},
};

#[path = "kb_office_ole.rs"]
mod ole;

const REL_NS: &str = "http://schemas.openxmlformats.org/package/2006/relationships";
const CHART_CONFLICT: &str = "SAVE_FAILED: 外链图表内容或对应关系已改变，编辑副本保留，原件未覆盖";

#[derive(Default)]
pub(crate) struct OfflineCharts {
    links: Vec<Link>,
    embedded: HashMap<String, Embedded>,
    workbook_backup: Option<EmbeddedTemp>,
    charts: HashMap<String, ChartIdentity>,
    ole: ole::Plan,
}
struct Embedded {
    plan: OfflineCharts,
    chart_parts: Vec<String>,
}
impl OfflineCharts {
    /// SC06/07：只读对象提示，普通缓存外链与工作簿备份不是惰性OLE。
    pub(crate) fn has_inert_objects(&self) -> bool {
        !self.ole.is_empty()
            || self
                .embedded
                .values()
                .any(|embedded| embedded.plan.has_inert_objects())
    }
    pub(crate) fn is_empty(&self) -> bool {
        self.links.is_empty()
            && self.embedded.is_empty()
            && self.workbook_backup.is_none()
            && self.ole.is_empty()
    }
}
struct Link {
    part: String,
    chart: Vec<u8>,
    node: Node,
    relationship: HashMap<String, String>,
}

struct ChartIdentity {
    exact: String,
    comparable: String,
    gaps: Vec<(usize, u64)>,
    positions: Vec<Placement>,
}

struct Placement {
    name: String,
    rect: [i64; 4],
}

impl Placement {
    fn agrees(&self, other: &Self) -> bool {
        self.name == other.name
            && self
                .rect
                .iter()
                .zip(other.rect)
                .all(|(a, b)| a.abs_diff(b) <= 1)
    }
}

#[derive(Clone)]
struct Node {
    name: String,
    attrs: HashMap<String, String>,
    parent: Option<usize>,
    start: usize,
    open_end: usize,
    close_start: usize,
    end: usize,
}
impl Node {
    fn local(&self) -> &str {
        self.name.rsplit(':').next().unwrap_or("")
    }
    fn range(&self) -> Range<usize> {
        self.start..self.end
    }
}
struct Xml {
    nodes: Vec<Node>,
    signature: Option<String>,
    comparable_signature: Option<String>,
}
fn parse(bytes: &[u8]) -> Result<Xml, String> {
    let mut reader = quick_xml::Reader::from_reader(bytes);
    let mut nodes: Vec<Node> = Vec::new();
    let mut stack: Vec<usize> = Vec::new();
    let mut cache = ChartCache::default();
    loop {
        checkpoint()?;
        let start = reader.buffer_position() as usize;
        let event = reader
            .read_event()
            .map_err(|_| "CORRUPT: 图表XML结构无效")?;
        let end = reader.buffer_position() as usize;
        cache.event(&event)?;
        match event {
            Event::Start(ref tag) | Event::Empty(ref tag) => {
                let name = std::str::from_utf8(tag.name().as_ref())
                    .map_err(|_| "CORRUPT: 图表XML编码无效")?
                    .to_string();
                let raw = std::str::from_utf8(tag).map_err(|_| "CORRUPT: 图表XML编码无效")?;
                nodes.push(Node {
                    name,
                    attrs: super::xml_attributes(raw)?,
                    parent: stack.last().copied(),
                    start,
                    open_end: end,
                    close_start: end,
                    end,
                });
                if matches!(event, Event::Start(_)) {
                    stack.push(nodes.len() - 1);
                }
            }
            Event::End(_) => {
                let index = stack.pop().ok_or("CORRUPT: 图表XML层级无效")?;
                nodes[index].close_start = start;
                nodes[index].end = end;
            }
            Event::DocType(_) => {
                return Err("UNSUPPORTED_RESTRICTED: 拒绝XML外部实体或DOCTYPE".into())
            }
            Event::Eof => break,
            _ => {}
        }
    }
    if !stack.is_empty() {
        return Err("CORRUPT: 图表XML结构不完整".into());
    }
    Ok(Xml {
        nodes,
        signature: cache.signature(),
        comparable_signature: cache.comparable_signature(),
    })
}
fn read<R: Read + std::io::Seek>(
    zip: &mut zip::ZipArchive<R>,
    name: &str,
) -> Result<Vec<u8>, String> {
    let mut file = zip.by_name(name).map_err(|_| "CORRUPT: 图表关系部件缺失")?;
    let mut bytes = Vec::new();
    copy_checked(&mut file, &mut bytes)?;
    Ok(bytes)
}
fn rels(name: &str) -> Result<String, String> {
    let (parent, file) = name.rsplit_once('/').ok_or("CORRUPT: 图表部件路径无效")?;
    Ok(format!("{parent}/_rels/{file}.rels"))
}
fn replace(bytes: &[u8], mut edits: Vec<(Range<usize>, Vec<u8>)>) -> Result<Vec<u8>, String> {
    edits.sort_by_key(|(range, _)| range.start);
    let mut output = Vec::new();
    let mut offset = 0;
    for (range, content) in edits {
        if range.start < offset || range.end > bytes.len() {
            return Err("CORRUPT: 图表变更范围冲突".into());
        }
        output.extend_from_slice(&bytes[offset..range.start]);
        output.extend_from_slice(&content);
        offset = range.end;
    }
    output.extend_from_slice(&bytes[offset..]);
    Ok(output)
}
enum Replacement {
    Bytes(Vec<u8>),
    File(PathBuf),
    Remove,
}
fn write_package(
    source: &Path,
    output: &Path,
    mut changes: HashMap<String, Replacement>,
) -> Result<(), String> {
    if source == output {
        return Err("WRITE_FAILED: 图表工作副本不得覆盖输入".into());
    }
    let mut archive = zip::ZipArchive::new(File::open(source).map_err(|_| "READ_FAILED")?)
        .map_err(|_| "CORRUPT: Office包无效")?;
    let mut writer =
        zip::ZipWriter::new(File::create(output).map_err(|_| "WRITE_FAILED: 无法写图表工作副本")?);
    for index in 0..archive.len() {
        checkpoint()?;
        let part = archive
            .by_index_raw(index)
            .map_err(|_| "CORRUPT: Office部件无效")?;
        if let Some(change) = changes.remove(part.name()) {
            if matches!(change, Replacement::Remove) {
                continue;
            }
            writer
                .start_file(
                    part.name(),
                    zip::write::SimpleFileOptions::default()
                        .compression_method(zip::CompressionMethod::Deflated),
                )
                .map_err(|_| "WRITE_FAILED: 无法写图表部件")?;
            match change {
                Replacement::Bytes(bytes) => {
                    writer.write_all(&bytes).map_err(|_| "WRITE_FAILED")?
                }
                Replacement::File(path) => {
                    copy_checked(
                        &mut File::open(path).map_err(|_| "READ_FAILED")?,
                        &mut writer,
                    )
                    .map_err(|_| "WRITE_FAILED")?;
                }
                Replacement::Remove => unreachable!(),
            }
        } else {
            writer
                .raw_copy_file(part)
                .map_err(|_| "WRITE_FAILED: 无法保留Office原部件")?;
        }
    }
    for (name, change) in changes {
        if matches!(change, Replacement::Remove) {
            continue;
        }
        writer
            .start_file(
                name,
                zip::write::SimpleFileOptions::default()
                    .compression_method(zip::CompressionMethod::Deflated),
            )
            .map_err(|_| "WRITE_FAILED")?;
        match change {
            Replacement::Bytes(bytes) => writer.write_all(&bytes).map_err(|_| "WRITE_FAILED")?,
            Replacement::File(path) => {
                copy_checked(
                    &mut File::open(path).map_err(|_| "READ_FAILED")?,
                    &mut writer,
                )
                .map_err(|_| "WRITE_FAILED")?;
            }
            Replacement::Remove => unreachable!(),
        }
    }
    writer
        .finish()
        .map_err(|_| "WRITE_FAILED: 图表工作副本未完成")?;
    Ok(())
}

/// 输出文件仅在确有外部图表连接时创建；原始快照始终保持不变。
pub(crate) fn prepare(source: &Path, output: &Path, format: &str) -> Result<OfflineCharts, String> {
    super::check_office(&mut File::open(source).map_err(|_| "READ_FAILED")?, format)?;
    if !["docx", "pptx", "xlsx"].contains(&format) {
        return Ok(OfflineCharts::default());
    }
    let plan = prepare_inner(source, output)?;
    if !plan.is_empty() {
        super::check_office(&mut File::open(output).map_err(|_| "READ_FAILED")?, format)?;
    }
    Ok(plan)
}
fn prepare_inner(source: &Path, output: &Path) -> Result<OfflineCharts, String> {
    let mut archive = zip::ZipArchive::new(File::open(source).map_err(|_| "READ_FAILED")?)
        .map_err(|_| "CORRUPT")?;
    let names: Vec<String> = archive.file_names().map(str::to_string).collect();
    let mut plan = OfflineCharts::default();
    let mut changes = HashMap::new();
    let mut temporaries = Vec::new();
    if names.iter().any(|name| parts::workbook_link_part(name)) {
        // 内嵌Excel的外部公式只用于缓存显示；保存时按父图表缓存核验后恢复原工作簿。
        let mut backup = EmbeddedTemp::new()?;
        copy_checked(
            &mut File::open(source).map_err(|_| "READ_FAILED")?,
            backup.file(),
        )
        .map_err(|_| "WRITE_FAILED")?;
        plan.workbook_backup = Some(backup);
        for name in &names {
            checkpoint()?;
            if name.starts_with("xl/externalLinks/") {
                changes.insert(name.clone(), Replacement::Remove);
                continue;
            }
            if name == "xl/workbook.xml"
                || name == "xl/_rels/workbook.xml.rels"
                || name == "[Content_Types].xml"
                || (name.starts_with("xl/worksheets/") && name.ends_with(".xml"))
            {
                let bytes = read(&mut archive, name)?;
                let xml = parse(&bytes)?;
                let mut edits = Vec::new();
                for node in &xml.nodes {
                    if node.local() == "externalReferences"
                        || node.local() == "Relationship"
                            && node
                                .attrs
                                .get("type")
                                .is_some_and(|kind| parts::relationship_is(kind, "externalLink"))
                        || node.local() == "Override"
                            && node
                                .attrs
                                .get("partname")
                                .is_some_and(|path| path.starts_with("/xl/externalLinks/"))
                    {
                        edits.push((node.range(), Vec::new()));
                    }
                    if node.local() == "f"
                        && String::from_utf8_lossy(&bytes[node.open_end..node.close_start])
                            .contains('[')
                    {
                        let cell = xml
                            .nodes
                            .iter()
                            .find(|parent| {
                                parent.local() == "c"
                                    && parent.start < node.start
                                    && parent.end > node.end
                            })
                            .ok_or("CORRUPT: 外部公式缺少单元格")?;
                        if !xml
                            .nodes
                            .iter()
                            .any(|v| v.local() == "v" && v.start > cell.start && v.end < cell.end)
                        {
                            return Err("UNSUPPORTED_RESTRICTED: 外部公式缺少离线缓存".into());
                        }
                        edits.push((node.range(), Vec::new()));
                    }
                }
                if !edits.is_empty() {
                    changes.insert(name.clone(), Replacement::Bytes(replace(&bytes, edits)?));
                }
            }
        }
    }
    for name in &names {
        checkpoint()?;
        if parts::chart_part(name) {
            let relation_name = rels(name)?;
            if !names.contains(&relation_name) {
                continue;
            }
            let relation_xml = read(&mut archive, &relation_name)?;
            let relationships = parse(&relation_xml)?;
            let external: Vec<_> = relationships
                .nodes
                .iter()
                .filter(|node| {
                    node.local() == "Relationship"
                        && parts::cached_external_relation(&relation_name, &node.attrs)
                })
                .collect();
            if external.is_empty() {
                continue;
            }
            let chart = read(&mut archive, name)?;
            let info = parse(&chart)?;
            if info.signature.is_none() {
                return Err("UNSUPPORTED_RESTRICTED: 外链图表缺少可离线使用的数据缓存".into());
            }
            let data: Vec<_> = info
                .nodes
                .iter()
                .filter(|node| node.local() == "externalData")
                .collect();
            if external.len() != 1 || data.len() != 1 {
                return Err("CORRUPT: 图表外部来源关系不唯一".into());
            }
            plan.links.push(Link {
                part: name.clone(),
                chart: chart.clone(),
                node: data[0].clone(),
                relationship: external[0].attrs.clone(),
            });
            changes.insert(
                name.clone(),
                Replacement::Bytes(replace(&chart, vec![(data[0].range(), Vec::new())])?),
            );
            changes.insert(
                relation_name,
                Replacement::Bytes(replace(
                    &relation_xml,
                    vec![(external[0].range(), Vec::new())],
                )?),
            );
        } else if parts::embedded_format(name).is_some() {
            let mut input = EmbeddedTemp::new()?;
            copy_checked(
                &mut archive.by_name(name).map_err(|_| "CORRUPT")?,
                input.file(),
            )
            .map_err(|_| "CORRUPT")?;
            let nested_output = EmbeddedTemp::new()?;
            let nested = prepare_inner(input.path(), nested_output.path())?;
            if !nested.is_empty() {
                changes.insert(name.clone(), Replacement::File(nested_output.path().into()));
                temporaries.push(nested_output);
                plan.embedded.insert(
                    name.clone(),
                    Embedded {
                        plan: nested,
                        chart_parts: Vec::new(),
                    },
                );
            }
        }
    }
    if !plan.embedded.is_empty() {
        let bindings = package_bindings(&mut archive, &names)?;
        for (chart, target) in bindings {
            if let Some(embedded) = plan.embedded.get_mut(&target) {
                embedded.chart_parts.push(chart);
            }
        }
    }
    if !plan.links.is_empty() || !plan.embedded.is_empty() {
        plan.charts = chart_identities(&mut archive, &names)?;
    }
    plan.ole = ole::prepare(&mut archive, &names, &mut changes)?;
    drop(archive);
    if !plan.is_empty() {
        write_package(source, output, changes)?;
    }
    Ok(plan)
}

fn package_bindings<R: Read + std::io::Seek>(
    archive: &mut zip::ZipArchive<R>,
    names: &[String],
) -> Result<Vec<(String, String)>, String> {
    let name_set = names.iter().cloned().collect();
    let mut bindings = Vec::new();
    for name in names.iter().filter(|name| parts::chart_part(name)) {
        let relation_name = rels(name)?;
        if !names.contains(&relation_name) {
            continue;
        }
        let relationships = parse(&read(archive, &relation_name)?)?;
        for relation in relationships
            .nodes
            .iter()
            .filter(|node| node.local() == "Relationship")
        {
            if relation
                .attrs
                .get("targetmode")
                .is_some_and(|mode| mode.eq_ignore_ascii_case("External"))
            {
                continue;
            }
            if !relation
                .attrs
                .get("type")
                .is_some_and(|kind| parts::relationship_is(kind, "package"))
            {
                continue;
            }
            if let Some(target) = relation.attrs.get("target").and_then(|target| {
                parts::relationship_target(&relation_name, target, &name_set)
                    .ok()
                    .flatten()
            }) {
                if parse(&read(archive, name)?)?.signature.is_some() {
                    bindings.push((name.clone(), target));
                }
            }
        }
    }
    Ok(bindings)
}

fn points(xml: &Xml) -> Vec<(usize, u64, &Node, Option<&Node>)> {
    let values: HashMap<_, _> = xml
        .nodes
        .iter()
        .filter(|node| node.local() == "v")
        .filter_map(|node| node.parent.map(|parent| (parent, node)))
        .collect();
    let caches: HashMap<_, _> = xml
        .nodes
        .iter()
        .enumerate()
        .filter(|(_, node)| node.local() == "numCache")
        .enumerate()
        .map(|(series, (index, _))| (index, series))
        .collect();
    let mut result = Vec::new();
    for (point_index, point) in xml
        .nodes
        .iter()
        .enumerate()
        .filter(|(_, node)| node.local() == "pt")
    {
        let Some(series) = point.parent.and_then(|parent| caches.get(&parent)) else {
            continue;
        };
        if let Some(index) = point.attrs.get("idx").and_then(|index| index.parse().ok()) {
            result.push((*series, index, point, values.get(&point_index).copied()));
        }
    }
    result
}

fn text_of(bytes: &[u8], node: &Node) -> Result<String, String> {
    super::xml_unescape(
        std::str::from_utf8(&bytes[node.open_end..node.close_start])
            .map_err(|_| "CORRUPT: 图表值编码无效")?,
    )
}

fn chart_identities<R: Read + std::io::Seek>(
    archive: &mut zip::ZipArchive<R>,
    names: &[String],
) -> Result<HashMap<String, ChartIdentity>, String> {
    let mut identities = HashMap::new();
    for name in names.iter().filter(|name| parts::chart_part(name)) {
        let bytes = read(archive, name)?;
        let xml = parse(&bytes)?;
        let (Some(exact), Some(comparable)) = (&xml.signature, &xml.comparable_signature) else {
            continue;
        };
        let mut gaps = Vec::new();
        for (series, index, _, value) in points(&xml) {
            if let Some(value) = value {
                if text_of(&bytes, value)?.trim() == "#N/A" {
                    gaps.push((series, index));
                }
            }
        }
        identities.insert(
            name.clone(),
            ChartIdentity {
                exact: exact.clone(),
                comparable: comparable.clone(),
                gaps,
                positions: Vec::new(),
            },
        );
    }
    let name_set = names.iter().cloned().collect();
    for slide in names.iter().filter(|name| {
        name.starts_with("ppt/slides/") && !name.contains("/_rels/") && name.ends_with(".xml")
    }) {
        let relation_name = rels(slide)?;
        if !names.contains(&relation_name) {
            continue;
        }
        let relations = parse(&read(archive, &relation_name)?)?;
        let mut targets = HashMap::new();
        for relation in relations
            .nodes
            .iter()
            .filter(|node| node.local() == "Relationship")
        {
            if !relation
                .attrs
                .get("type")
                .is_some_and(|kind| parts::relationship_is(kind, "chart"))
            {
                continue;
            }
            let Some(id) = relation.attrs.get("id") else {
                continue;
            };
            let Some(target) = relation.attrs.get("target") else {
                continue;
            };
            if let Some(target) = parts::relationship_target(&relation_name, target, &name_set)? {
                targets.insert(id.clone(), target);
            }
        }
        let xml = parse(&read(archive, slide)?)?;
        for (frame_index, frame) in xml
            .nodes
            .iter()
            .enumerate()
            .filter(|(_, node)| node.local() == "graphicFrame")
        {
            let contents: Vec<_> = xml
                .nodes
                .iter()
                .filter(|node| node.start > frame.start && node.end <= frame.end)
                .collect();
            let Some(chart) = contents.iter().find(|node| node.local() == "chart") else {
                continue;
            };
            let id = chart
                .attrs
                .iter()
                .find(|(key, _)| key.ends_with(":id"))
                .map(|(_, value)| value);
            let Some(identity) = id
                .and_then(|id| targets.get(id))
                .and_then(|target| identities.get_mut(target))
            else {
                continue;
            };
            let name = contents
                .iter()
                .find(|node| node.local() == "cNvPr")
                .and_then(|node| node.attrs.get("name"));
            let transform = xml
                .nodes
                .iter()
                .enumerate()
                .find(|(_, node)| node.parent == Some(frame_index) && node.local() == "xfrm");
            let Some((transform_index, _)) = transform else {
                continue;
            };
            let offset = xml
                .nodes
                .iter()
                .find(|node| node.parent == Some(transform_index) && node.local() == "off");
            let extent = xml
                .nodes
                .iter()
                .find(|node| node.parent == Some(transform_index) && node.local() == "ext");
            let (Some(name), Some(offset), Some(extent)) = (name, offset, extent) else {
                continue;
            };
            let values: Option<Vec<i64>> =
                [(offset, "x"), (offset, "y"), (extent, "cx"), (extent, "cy")]
                    .into_iter()
                    .map(|(node, key)| node.attrs.get(key)?.parse().ok())
                    .collect();
            if let Some(rect) = values.and_then(|values| values.try_into().ok()) {
                identity.positions.push(Placement {
                    name: name.clone(),
                    rect,
                });
            }
        }
    }
    Ok(identities)
}

fn match_chart(
    original: &ChartIdentity,
    candidates: &HashMap<String, ChartIdentity>,
) -> Result<String, String> {
    let mut matches: Vec<_> = candidates
        .iter()
        .filter(|(_, chart)| chart.comparable == original.comparable)
        .collect();
    if matches.len() > 1 && !original.positions.is_empty() {
        matches.retain(|(_, chart)| {
            chart.positions.len() == original.positions.len()
                && original.positions.iter().all(|position| {
                    chart
                        .positions
                        .iter()
                        .filter(|other| position.agrees(other))
                        .count()
                        == 1
                })
        });
    }
    if matches.len() != 1 {
        return Err(CHART_CONFLICT.into());
    }
    Ok(matches[0].0.clone())
}

fn restore_gaps(original: &ChartIdentity, bytes: &[u8], xml: &Xml) -> Result<Vec<u8>, String> {
    let mut edits = Vec::new();
    let gaps: HashSet<_> = original.gaps.iter().copied().collect();
    for (series, index, point, value) in points(xml) {
        if !gaps.contains(&(series, index)) {
            continue;
        }
        if let Some(value) = value {
            let current = text_of(bytes, value)?;
            if current.trim() == "#N/A" {
                continue;
            }
            if !current.trim().is_empty() {
                return Err(CHART_CONFLICT.into());
            }
            edits.push((
                value.range(),
                format!("<{}>#N/A</{}>", value.name, value.name).into_bytes(),
            ));
        } else {
            let tag = match point.name.rsplit_once(':') {
                Some((prefix, _)) => format!("{prefix}:v"),
                None => "v".to_string(),
            };
            let value = format!("<{tag}>#N/A</{tag}>");
            if point.open_end == point.end {
                let start = std::str::from_utf8(&bytes[point.start..point.open_end])
                    .map_err(|_| "CORRUPT")?;
                let expanded = format!(
                    "{}>{value}</{}>",
                    start.trim_end_matches('>').trim_end_matches('/'),
                    point.name
                );
                edits.push((point.range(), expanded.into_bytes()));
            } else {
                edits.push((point.close_start..point.close_start, value.into_bytes()));
            }
        }
    }
    let result = replace(bytes, edits)?;
    if parse(&result)?.signature.as_ref() != Some(&original.exact) {
        return Err(CHART_CONFLICT.into());
    }
    Ok(result)
}

fn escape(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}
fn fragment(link: &Link, id: &str) -> Result<Vec<u8>, String> {
    // 原节点可能继承任意前缀；携带原根命名空间后再插回，不依赖内核采用相同前缀。
    let mut namespaces = HashMap::new();
    let mut reader = quick_xml::Reader::from_reader(link.chart.as_slice());
    loop {
        match reader.read_event().map_err(|_| "CORRUPT")? {
            Event::Start(tag) | Event::Empty(tag) => {
                for attr in tag.attributes() {
                    let attr = attr.map_err(|_| "CORRUPT")?;
                    let key = std::str::from_utf8(attr.key.as_ref()).map_err(|_| "CORRUPT")?;
                    if key == "xmlns" || key.starts_with("xmlns:") {
                        namespaces.insert(
                            key.to_string(),
                            attr.unescape_value().map_err(|_| "CORRUPT")?.to_string(),
                        );
                    }
                }
                break;
            }
            Event::Eof => return Err("CORRUPT".into()),
            _ => {}
        }
    }
    let mut reader =
        quick_xml::Reader::from_reader(&link.chart[link.node.start..link.node.open_end]);
    let tag = match reader.read_event().map_err(|_| "CORRUPT")? {
        Event::Start(tag) | Event::Empty(tag) => tag,
        _ => return Err("CORRUPT".into()),
    };
    let mut result = format!("<{}", link.node.name);
    for attr in tag.attributes() {
        let attr = attr.map_err(|_| "CORRUPT")?;
        let key = std::str::from_utf8(attr.key.as_ref()).map_err(|_| "CORRUPT")?;
        let value = attr.unescape_value().map_err(|_| "CORRUPT")?;
        if key == "xmlns" || key.starts_with("xmlns:") {
            namespaces.insert(key.to_string(), value.to_string());
        } else {
            result.push_str(&format!(
                " {key}=\"{}\"",
                escape(if key.ends_with(":id") { id } else { &value })
            ));
        }
    }
    for (key, value) in namespaces {
        result.push_str(&format!(" {key}=\"{}\"", escape(&value)));
    }
    if link.node.open_end == link.node.end {
        result.push_str("/>");
    } else {
        result.push('>');
        result.push_str(
            std::str::from_utf8(&link.chart[link.node.open_end..link.node.end])
                .map_err(|_| "CORRUPT")?,
        );
    }
    Ok(result.into_bytes())
}
fn insert_child(
    bytes: &[u8],
    xml: &Xml,
    child: &[u8],
    remove: Vec<Range<usize>>,
) -> Result<Vec<u8>, String> {
    let root = xml.nodes.first().ok_or("CORRUPT: 图表XML无根节点")?;
    let mut edits: Vec<_> = remove
        .into_iter()
        .map(|range| (range, Vec::new()))
        .collect();
    if root.open_end == root.end {
        let prefix = std::str::from_utf8(&bytes[..root.open_end]).map_err(|_| "CORRUPT")?;
        let mut content = prefix
            .trim_end_matches('>')
            .trim_end_matches('/')
            .as_bytes()
            .to_vec();
        content.push(b'>');
        content.extend_from_slice(child);
        content.extend_from_slice(format!("</{}>", root.name).as_bytes());
        return replace(bytes, vec![(0..root.end, content)]);
    }
    // externalData在chartSpace的extLst之前；Relationships没有此顺序约束。
    let at = xml
        .nodes
        .iter()
        .find(|node| {
            node.local() == "extLst"
                && node.start > root.open_end
                && !xml
                    .nodes
                    .iter()
                    .skip(1)
                    .any(|parent| parent.start < node.start && parent.end > node.end)
        })
        .map(|node| node.start)
        .unwrap_or(root.close_start);
    let at = if root.local() == "chartSpace" {
        at
    } else {
        root.close_start
    };
    edits.push((at..at, child.to_vec()));
    replace(bytes, edits)
}

pub(crate) fn restore(
    plan: &OfflineCharts,
    source: &Path,
    output: &Path,
    format: &str,
) -> Result<(), String> {
    super::check_office(&mut File::open(source).map_err(|_| "READ_FAILED")?, format)?;
    restore_inner(plan, source, output)?;
    super::check_office(&mut File::open(output).map_err(|_| "READ_FAILED")?, format)
}
fn restore_inner(plan: &OfflineCharts, source: &Path, output: &Path) -> Result<(), String> {
    if let Some(backup) = &plan.workbook_backup {
        std::fs::copy(backup.path(), output).map_err(|_| "WRITE_FAILED: 无法恢复原嵌入工作簿")?;
        return Ok(());
    }
    let mut archive = zip::ZipArchive::new(File::open(source).map_err(|_| "READ_FAILED")?)
        .map_err(|_| "CORRUPT")?;
    let names: Vec<String> = archive.file_names().map(str::to_string).collect();
    let mut charts = HashMap::new();
    for name in names.iter().filter(|name| parts::chart_part(name)) {
        let bytes = read(&mut archive, name)?;
        let xml = parse(&bytes)?;
        charts.insert(name.clone(), (bytes, xml));
    }
    let mut changes = HashMap::new();
    let saved_identities = chart_identities(&mut archive, &names)?;
    let mut chart_map = HashMap::new();
    let mut used = HashSet::new();
    // 全包一对一匹配，再恢复缺口；不能按缓存相同就给两个图表接上同一来源。
    for (part, identity) in &plan.charts {
        let required = plan.links.iter().any(|link| &link.part == part)
            || plan
                .embedded
                .values()
                .any(|nested| nested.chart_parts.contains(part));
        let matched = match match_chart(identity, &saved_identities) {
            Ok(name) => name,
            Err(error) if required => return Err(error),
            Err(_) => continue,
        };
        if !used.insert(matched.clone()) {
            return Err(CHART_CONFLICT.into());
        }
        let (bytes, xml) = charts.get_mut(&matched).ok_or(CHART_CONFLICT)?;
        let restored = restore_gaps(identity, bytes, xml)?;
        if restored != *bytes {
            *xml = parse(&restored)?;
            *bytes = restored;
            changes.insert(matched.clone(), Replacement::Bytes(bytes.clone()));
        }
        chart_map.insert(part.clone(), matched);
    }
    for link in &plan.links {
        let name = chart_map.get(&link.part).ok_or(CHART_CONFLICT)?;
        let (chart, xml) = charts.get(name).ok_or(CHART_CONFLICT)?;
        let relation_name = rels(name)?;
        let relation_bytes = if names.contains(&relation_name) {
            read(&mut archive, &relation_name)?
        } else {
            format!("<Relationships xmlns=\"{REL_NS}\"></Relationships>").into_bytes()
        };
        let relationships = parse(&relation_bytes)?;
        let mut index = 1;
        let id = loop {
            let id = format!("rIdNestCraftOffline{index}");
            if !relationships
                .nodes
                .iter()
                .any(|node| node.attrs.get("id") == Some(&id))
            {
                break id;
            }
            index += 1;
        };
        let mut relation = format!("<Relationship xmlns=\"{REL_NS}\" Id=\"{id}\"");
        for (key, xml_key) in [
            ("type", "Type"),
            ("target", "Target"),
            ("targetmode", "TargetMode"),
        ] {
            relation.push_str(&format!(
                " {xml_key}=\"{}\"",
                escape(link.relationship.get(key).ok_or("CORRUPT")?)
            ));
        }
        relation.push_str("/>");
        changes.insert(
            relation_name,
            Replacement::Bytes(insert_child(
                &relation_bytes,
                &relationships,
                relation.as_bytes(),
                vec![],
            )?),
        );
        let remove = xml
            .nodes
            .iter()
            .filter(|node| node.local() == "externalData")
            .map(Node::range)
            .collect();
        changes.insert(
            name.clone(),
            Replacement::Bytes(insert_child(chart, xml, &fragment(link, &id)?, remove)?),
        );
    }
    let mut temporaries = Vec::new();
    let bindings = package_bindings(&mut archive, &names)?;
    for (name, nested) in &plan.embedded {
        let mut targets = HashSet::new();
        for part in &nested.chart_parts {
            let chart = chart_map.get(part).ok_or(CHART_CONFLICT)?;
            let books: Vec<_> = bindings
                .iter()
                .filter(|(part, _)| part == chart)
                .map(|(_, target)| target)
                .collect();
            if books.len() != 1 {
                return Err(CHART_CONFLICT.into());
            }
            targets.insert(books[0].clone());
        }
        let name = if !nested.chart_parts.is_empty() {
            if targets.len() != 1 {
                return Err(CHART_CONFLICT.into());
            }
            targets.into_iter().next().unwrap()
        } else {
            name.clone()
        };
        if !names.contains(&name) {
            return Err("SAVE_FAILED: 嵌入图表位置改变，编辑副本保留，原件未覆盖".into());
        }
        let mut input = EmbeddedTemp::new()?;
        copy_checked(
            &mut archive.by_name(&name).map_err(|_| "CORRUPT")?,
            input.file(),
        )
        .map_err(|_| "CORRUPT")?;
        let restored = EmbeddedTemp::new()?;
        restore_inner(&nested.plan, input.path(), restored.path())?;
        changes.insert(name.clone(), Replacement::File(restored.path().into()));
        temporaries.push(restored);
    }
    ole::restore(&plan.ole, &mut archive, &names, &mut changes)?;
    drop(archive);
    write_package(source, output, changes)?;
    ole::verify(&plan.ole, output)
}
