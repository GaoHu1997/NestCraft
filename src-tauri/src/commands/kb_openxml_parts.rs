//! BUG-022: classify inert Office package parts independently of active content.
//! Graphics are inspected as XML, never inserted into the host document.
use std::{collections::{HashMap, HashSet}, io::BufRead};

pub(super) fn is_embedding(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    ["word/embeddings/", "ppt/embeddings/", "xl/embeddings/"].iter().any(|root| lower.starts_with(root))
}

pub(super) fn embedded_format(name: &str) -> Option<&'static str> {
    if !is_embedding(name) { return None; }
    match name.rsplit_once('.')?.1.to_ascii_lowercase().as_str() {
        "docx" => Some("docx"), "pptx" => Some("pptx"), "xlsx" => Some("xlsx"), _ => None,
    }
}

pub(super) fn embedded_relationship_source(name: &str) -> Option<String> {
    let (parent, filename) = name.rsplit_once("/_rels/")?;
    let source = format!("{parent}/{}", filename.strip_suffix(".rels")?);
    embedded_format(&source)?;
    Some(source)
}

fn package_type(format: &str) -> &'static str {
    match format {
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        _ => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    }
}

/// 与check_xml共用OPC相对路径规则；目标只可以是实际文件，不能是目录。
pub(super) fn relationship_target(name: &str, target: &str, names: &HashSet<String>) -> Result<Option<String>, String> {
    let parent = if name == "_rels/.rels" { "" } else {
        name.rsplit_once("/_rels/").map(|v| v.0).ok_or("CORRUPT: 关系部件路径无效")?
    };
    if target.contains(':') || target.contains('\\') || target.starts_with("//") || target.contains('%') {
        return Err("UNSUPPORTED_RESTRICTED: 文档关系目标不是受检包内路径".into());
    }
    let path = target.split('#').next().unwrap_or("");
    if path.is_empty() { return Ok(None); }
    let mut parts: Vec<&str> = if path.starts_with('/') { Vec::new() } else { parent.split('/').filter(|p| !p.is_empty()).collect() };
    for part in path.split('/') {
        match part {
            "" | "." => {},
            ".." => { if parts.pop().is_none() { return Err("UNSUPPORTED_RESTRICTED: 包关系越界".into()); } },
            _ => parts.push(part),
        }
    }
    let resolved = parts.join("/");
    if !names.contains(&resolved) { return Err("CORRUPT: 文档关系指向不存在的包部件".into()); }
    Ok(Some(resolved))
}

pub(super) fn relationship_is(kind: &str, suffix: &str) -> bool {
    ["http://schemas.openxmlformats.org/officeDocument/2006/relationships/", "http://purl.oclc.org/ooxml/officeDocument/relationships/"]
        .iter().any(|prefix| kind.strip_prefix(prefix) == Some(suffix))
}

pub(super) fn chart_part(name: &str) -> bool {
    ["ppt/charts/", "word/charts/", "xl/charts/"].iter().any(|root| {
        name.strip_prefix(root).is_some_and(|file| !file.contains('/') && file.ends_with(".xml"))
    })
}

pub(super) fn relationship_source(name: &str) -> Option<String> {
    let (parent, file) = name.rsplit_once("/_rels/")?;
    Some(format!("{parent}/{}", file.strip_suffix(".rels")?))
}

pub(super) fn cached_external_relation(name: &str, attrs: &HashMap<String, String>) -> bool {
    attrs.get("targetmode").is_some_and(|mode| mode.eq_ignore_ascii_case("External"))
        && relationship_source(name).is_some_and(|source| chart_part(&source))
        && attrs.get("type").is_some_and(|kind| relationship_is(kind, "oleObject") || relationship_is(kind, "package"))
        && attrs.get("target").is_some_and(|target| !target.trim().is_empty() && !target.chars().any(char::is_control))
}

pub(super) fn workbook_link_part(name: &str) -> bool {
    name.strip_prefix("xl/externalLinks/externalLink").and_then(|tail|tail.strip_suffix(".xml"))
        .is_some_and(|number| !number.is_empty() && number.bytes().all(|c|c.is_ascii_digit()))
}
pub(super) fn workbook_link_relation(name: &str, attrs: &HashMap<String, String>) -> bool {
    attrs.get("targetmode").is_some_and(|mode|mode.eq_ignore_ascii_case("External"))
        && relationship_source(name).is_some_and(|source|workbook_link_part(&source))
        && attrs.get("type").is_some_and(|kind|relationship_is(kind,"externalLinkPath"))
        && attrs.get("target").is_some_and(|target|!target.trim().is_empty()&&!target.chars().any(char::is_control))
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
                    if self.numeric_depth.is_some() { return Err("CORRUPT: 图表缓存嵌套无效".into()); }
                    self.numeric_depth = Some(self.depth);
                    self.series.push(Vec::new());
                }
                if self.numeric_depth.is_some() && local == b"pt" {
                    let tag = std::str::from_utf8(tag).map_err(|_| "CORRUPT: 图表缓存编码无效")?;
                    self.point = super::xml_attributes(tag)?.get("idx").cloned();
                }
                if self.numeric_depth.is_some() && local == b"v" { self.value = Some(String::new()); }
                if matches!(event, Event::Start(_)) { self.depth += 1; }
                else {
                    match local {
                        b"numCache" => self.numeric_depth = None,
                        b"pt" => self.finish_point()?,
                        _ => {}
                    }
                }
            }
            Event::Text(text) => if let Some(value) = &mut self.value {
                value.push_str(&text.decode().map_err(|_| "CORRUPT: 图表缓存编码无效")?);
            },
            Event::End(tag) => {
                self.depth = self.depth.checked_sub(1).ok_or("CORRUPT: 图表缓存结构无效")?;
                match tag.local_name().as_ref() {
                    b"pt" => self.finish_point()?,
                    b"numCache" => self.numeric_depth = None,
                    _ => {},
                }
            }
            _ => {},
        }
        Ok(())
    }
    fn finish_point(&mut self) -> Result<(), String> {
        let Some(index) = self.point.take() else { return Ok(()) };
        let value = self.value.take().unwrap_or_default();
        let value = value.trim();
        let canonical = if value.is_empty() || ["#N/A", "#DIV/0!", "#VALUE!", "#REF!", "#NAME?", "#NUM!", "#NULL!", "#SPILL!", "#CALC!"].contains(&value) {
            value.to_string()
        } else {
            let number: f64 = value.parse().map_err(|_| "CORRUPT: 图表数值缓存无效")?;
            if !number.is_finite() { return Err("CORRUPT: 图表数值缓存无效".into()); }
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
        if self.series.iter().all(Vec::is_empty) { return None; }
        let mut series = self.series.clone();
        for points in &mut series {
            if normalize_gap {
                for (_, value) in points.iter_mut() {
                    if value == "#N/A" { value.clear(); }
                }
            }
            points.sort();
        }
        Some(format!("{:x}", Sha256::digest(serde_json::to_vec(&series).ok()?)))
    }
}

/// externalData也是本包图表工作簿的标准元素；只有关联关系能决定是否外部。
pub(super) fn embedded_reference(name: &str, tag: &str) -> Result<Option<(String, bool)>, String> {
    let element = tag.split_ascii_whitespace().next().unwrap_or("").trim_end_matches('/').rsplit(':').next().unwrap_or("").to_ascii_lowercase();
    if !["externaldata", "oleobject", "oleobj"].contains(&element.as_str()) { return Ok(None); }
    let attrs = super::xml_attributes(tag)?;
    if attrs.get("type").is_some_and(|v| v.eq_ignore_ascii_case("Link")) {
        return Err(restricted(name, "部件包含宏、活动对象或外部更新字段"));
    }
    // 命名空间前缀可能由Office重写；只接受一个带前缀的关系id，拒绝歧义。
    let ids: Vec<_> = attrs.iter().filter(|(key, _)| key.ends_with(":id")).map(|(_, value)| value).collect();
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
        if let Some(signature) = cache.signature() { self.caches.insert(name.into(), signature); }
    }
    pub(super) fn record(&mut self, name: &str, tag: &str, names: &HashSet<String>) -> Result<(), String> {
        if name.ends_with(".rels") {
            let element = tag.split_ascii_whitespace().next().unwrap_or("").trim_end_matches('/').rsplit(':').next().unwrap_or("");
            if element != "Relationship" { return Ok(()); }
            let attrs = super::xml_attributes(tag)?;
            let Some(id) = attrs.get("id") else { return Err("CORRUPT: 文档关系缺少Id".into()); };
            let kind = attrs.get("type").cloned().unwrap_or_default();
            let workbook_external = workbook_link_relation(name, &attrs);
            let external = cached_external_relation(name, &attrs) || workbook_external;
            let target = if external {
                if workbook_external { self.workbook_external.insert((name.into(),id.clone())); }
                else { self.external.insert((name.into(), id.clone())); }
                None
            } else { relationship_target(name, attrs.get("target").ok_or("CORRUPT: 关系缺少Target")?, names)? };
            if !external && (relationship_is(&kind, "package") || relationship_is(&kind, "oleObject")) {
                if target.as_ref().and_then(|path| embedded_format(path)).is_none() {
                    return Err(restricted(name, "部件包含宏、活动对象或外部更新字段"));
                }
            }
            if self.relationships.insert((name.into(), id.clone()), (kind, target)).is_some() {
                return Err("CORRUPT: 文档关系Id重复".into());
            }
        } else {
            let element=tag.split_ascii_whitespace().next().unwrap_or("").trim_end_matches('/').rsplit(':').next().unwrap_or("");
            if workbook_link_part(name) && ["ddeLink","oleLink"].contains(&element) {
                return Err(restricted(name,"工作簿包含活动外部对象"));
            }
            if workbook_link_part(name) && element=="externalBook" {
                let attrs=super::xml_attributes(tag)?;
                let id=attrs.iter().find(|(key,_)|key.ends_with(":id")).map(|(_,v)|v.clone()).ok_or("CORRUPT: 外链工作簿缺少关系Id")?;
                let (parent,file)=name.rsplit_once('/').ok_or("CORRUPT")?;
                self.workbook_references.insert((format!("{parent}/_rels/{file}.rels"),id));
            }
            if let Some((id, chart)) = embedded_reference(name, tag)? { self.references.push((name.into(), id, chart)); }
        }
        Ok(())
    }
    pub(super) fn validate(&self) -> Result<(), String> {
        let mut used_external = HashSet::new();
        for (source, id, chart) in &self.references {
            let (parent, filename) = source.rsplit_once('/').unwrap_or(("", source));
            let rels = if parent.is_empty() { format!("_rels/{filename}.rels") } else { format!("{parent}/_rels/{filename}.rels") };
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
                format.is_some() && if *chart {
                    format == Some("xlsx") && relationship_is(kind, "package")
                } else { relationship_is(kind, "package") || relationship_is(kind, "oleObject") }
            });
            if !valid { return Err(restricted(source, "部件包含宏、活动对象或外部更新字段")); }
        }
        if self.external != used_external { return Err("UNSUPPORTED_RESTRICTED: 外部关系没有对应的缓存图表".into()); }
        if self.workbook_external!=self.workbook_references { return Err("UNSUPPORTED_RESTRICTED: 外链工作簿关系不完整".into()); }
        Ok(())
    }
}

pub(super) struct EmbeddedTemp {
    file: Option<std::fs::File>,
    path: std::path::PathBuf,
}
impl EmbeddedTemp {
    pub(super) fn new() -> Result<Self, String> {
        let path = std::env::temp_dir().join(format!("nestcraft-openxml-{}.tmp", uuid::Uuid::new_v4()));
        let file = std::fs::OpenOptions::new().read(true).write(true).create_new(true).open(&path)
            .map_err(|_| "READ_FAILED: 无法创建嵌入文档检查副本")?;
        Ok(Self { file: Some(file), path })
    }
    pub(super) fn file(&mut self) -> &mut std::fs::File { self.file.as_mut().unwrap() }
    pub(super) fn path(&self) -> &std::path::Path { &self.path }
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
    for (root, kind) in [("word", "wordprocessingml"), ("xl", "spreadsheetml"), ("ppt", "presentationml")] {
        if lower.strip_prefix(&format!("{root}/printersettings/printersettings"))
            .and_then(|v| v.strip_suffix(".bin"))
            .is_some_and(|v| !v.is_empty() && v.bytes().all(|b| b.is_ascii_digit())) {
            return Some(match kind {
                "wordprocessingml" => "application/vnd.openxmlformats-officedocument.wordprocessingml.printersettings",
                "spreadsheetml" => "application/vnd.openxmlformats-officedocument.spreadsheetml.printersettings",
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
        let element = tag.split_ascii_whitespace().next().unwrap_or("").trim_end_matches('/').rsplit(':').next().unwrap_or("");
        let Some(kind) = attrs.get("contenttype") else { return Ok(()); };
        let destination = match element {
            "Default" => attrs.get("extension").map(|v| (&mut self.defaults, v.to_ascii_lowercase())),
            "Override" => attrs.get("partname").map(|v| (&mut self.overrides, v.trim_start_matches('/').to_string())),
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
        self.overrides.get(name).or_else(|| name.rsplit_once('.').and_then(|(_, ext)| self.defaults.get(&ext.to_ascii_lowercase()))).map(String::as_str)
    }
    pub(super) fn validate_embedded_main(&self, name: &str, format: &str) -> Result<(), String> {
        let expected = format!("{}.main+xml", package_type(format));
        if self.kind(name) != Some(expected.as_str()) {
            return Err(restricted(name, "部件内容类型与用途不符或缺失"));
        }
        Ok(())
    }
    pub(super) fn validate(&self, names: &HashSet<String>, printers: &HashSet<String>) -> Result<(), String> {
        for name in names {
            let lower = name.to_ascii_lowercase();
            let kind = self.kind(name).unwrap_or("");
            if ["vbaproject", "macroenabled", "oleobject", "activex"].iter().any(|v| kind.contains(v)) {
                return Err(restricted(name, "部件声明包含宏或活动对象，当前不支持打开"));
            }
            let expected = if let Some(format) = embedded_format(name) { Some(package_type(format)) }
                else if let Some(source) = embedded_relationship_source(name) {
                    if !names.contains(&source) { return Err("CORRUPT: 嵌入文档关系缺少来源部件".into()); }
                    Some("application/vnd.openxmlformats-package.relationships+xml")
                }
                else if let Some(kind) = printer_type(name) { Some(kind) }
                else if lower.ends_with(".svg") { Some("image/svg+xml") }
                else if lower.ends_with(".vml") { Some("application/vnd.openxmlformats-officedocument.vmldrawing") }
                else { None };
            if let Some(expected) = expected {
                if kind != expected { return Err(restricted(name, "部件内容类型与用途不符或缺失")); }
                if lower.ends_with(".bin") && !printers.contains(name) {
                    return Err(restricted(name, "打印设置缺少有效的包内关系"));
                }
            }
            if expected.is_none() && ["image/svg+xml","application/vnd.openxmlformats-officedocument.vmldrawing"].contains(&kind) {
                return Err(restricted(name, "图形声明与包内路径不符"));
            }
        }
        Ok(())
    }
}

fn graphic_value(value: &str) -> bool {
    let value = value.to_ascii_lowercase();
    if value.contains('\\') || value.contains('@') || ["javascript:", "vbscript:", "expression(", "-moz-binding", "behavior:", "http:", "https:", "file:", "data:"].iter().any(|v| value.contains(v)) { return false; }
    if value.contains("/*") || value.contains("*/") { return false; }
    let compact:String=value.chars().filter(|c|!c.is_whitespace()).collect();
    if compact.contains("url") && !compact.contains("url(") { return false; }
    let mut rest = compact.as_str();
    while let Some(at) = rest.find("url(") {
        rest = &rest[at + 4..];
        let Some(end) = rest.find(')') else { return false; };
        if !rest[..end].trim().trim_matches(['\'', '"']).starts_with('#') { return false; }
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
        let event = reader.read_event_into(&mut buffer).map_err(|_| restricted(name, "图形XML无效或校验失败"))?;
        let starts = matches!(&event, Event::Start(_));
        match event {
            Event::Eof => break,
            Event::DocType(_) | Event::PI(_) => return Err(restricted(name, "图形包含外部实体或活动指令")),
            Event::Start(ref tag) | Event::Empty(ref tag) => {
                let tag_name = tag.name();
                let full = std::str::from_utf8(tag_name.as_ref()).map_err(|_| restricted(name, "图形编码无效"))?.to_ascii_lowercase();
                let local = full.rsplit(':').next().unwrap_or("");
                let allowed = if svg {
                    ["svg","g","defs","path","rect","circle","ellipse","line","polyline","polygon","text","tspan","textpath","title","desc","lineargradient","radialgradient","stop","clippath","mask","pattern","use","image","style"].contains(&local)
                } else {
                    ["xml","shape","shapetype","group","rect","roundrect","oval","line","polyline","arc","curve","path","stroke","fill","formulas","f","shadow","imagedata","textbox","txbxcontent","p","r","t","ppr","rpr","br","tab","shapelayout","idmap","lock","clientdata","moveWithCells","sizeWithCells","anchor","autofill","row","column","visible","div","span","font","b","i","u","s","textpath","wrap","skew","extrusion","callout","handles","h"].iter().any(|v| v.eq_ignore_ascii_case(local))
                };
                if !allowed { return Err(restricted(name, "图形包含脚本、活动控件或未支持的元素")); }
                if depth == 0 {
                    if root || (svg && local != "svg") || (!svg && local != "xml") { return Err(restricted(name, "图形根元素无效")); }
                    root = true;
                }
                let vml_shadow = !svg && local == "shadow" && matches!(
                    reader.resolve_element(tag_name).0,
                    ResolveResult::Bound(namespace) if namespace.as_ref() == b"urn:schemas-microsoft-com:vml"
                );
                for attr in tag.attributes() {
                    let attr = attr.map_err(|_| restricted(name, "图形属性无效"))?;
                    let key = std::str::from_utf8(attr.key.as_ref()).map_err(|_| restricted(name, "图形编码无效"))?.to_ascii_lowercase();
                    let key_local = key.rsplit(':').next().unwrap_or("");
                    let value = attr.decode_and_unescape_value(reader.decoder()).map_err(|_| restricted(name, "图形实体无效"))?;
                    if key == "xmlns" || key.starts_with("xmlns:") { continue; }
                    let shadow_switch = vml_shadow && attr.key.as_ref() == b"on"
                        && matches!(value.as_ref(), "t" | "f" | "true" | "false" | "1" | "0");
                    if (key_local.starts_with("on") && !shadow_switch)
                        || (["href", "src"].contains(&key_local) && !value.starts_with('#'))
                        || !graphic_value(&value)
                    {
                        return Err(restricted(name, "图形包含脚本或外部资源"));
                    }
                    if local == "clientdata" && key_local == "objecttype" && !value.eq_ignore_ascii_case("note") {
                        return Err(restricted(name, "VML包含活动控件"));
                    }
                }
                if in_style { return Err(restricted(name, "图形样式包含嵌套元素")); }
                in_style = starts && local == "style";
                if in_style { style.clear(); }
                if starts { depth += 1; }
            }
            Event::End(_) => {
                if in_style && !graphic_value(&style) { return Err(restricted(name, "图形样式包含外部资源")); }
                depth = depth.checked_sub(1).ok_or_else(|| restricted(name, "图形XML层级无效"))?;
                in_style = false;
            }
            Event::Text(text) => {
                let text = text.decode().map_err(|_| restricted(name, "图形编码无效"))?;
                if text.contains('\0') { return Err(restricted(name, "图形含无效字符")); }
                if in_style { style.push_str(&text); }
                else if depth == 0 && !text.trim().is_empty() { return Err(restricted(name, "图形根外有内容")); }
            }
            Event::CData(_) => return Err(restricted(name, "图形包含未支持的CDATA内容")),
            Event::GeneralRef(reference) => {
                let value = std::str::from_utf8(&reference).map_err(|_| restricted(name, "图形实体无效"))?;
                let decoded = super::xml_unescape(&format!("&{value};")).map_err(|_| restricted(name, "图形包含自定义实体"))?;
                if in_style { style.push_str(&decoded); }
            }
            _ => {}
        }
        buffer.clear();
    }
    if !root || depth != 0 { return Err(restricted(name, "图形内容为空或结构不完整")); }
    Ok(())
}
