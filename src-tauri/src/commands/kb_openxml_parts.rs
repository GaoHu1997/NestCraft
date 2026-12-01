//! BUG-022: classify inert Office package parts independently of active content.
//! Graphics are inspected as XML, never inserted into the host document.
use std::{collections::{HashMap, HashSet}, io::BufRead};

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
    pub(super) fn validate(&self, names: &HashSet<String>, printers: &HashSet<String>) -> Result<(), String> {
        for name in names {
            let lower = name.to_ascii_lowercase();
            let kind = self.kind(name).unwrap_or("");
            if ["vbaproject", "macroenabled", "oleobject", "activex"].iter().any(|v| kind.contains(v)) {
                return Err(restricted(name, "部件声明包含宏或活动对象，当前不支持打开"));
            }
            let expected = if let Some(kind) = printer_type(name) { Some(kind) }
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
    let svg = name.to_ascii_lowercase().ends_with(".svg");
    let mut reader = quick_xml::Reader::from_reader(input);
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
                for attr in tag.attributes() {
                    let attr = attr.map_err(|_| restricted(name, "图形属性无效"))?;
                    let key = std::str::from_utf8(attr.key.as_ref()).map_err(|_| restricted(name, "图形编码无效"))?.to_ascii_lowercase();
                    let key_local = key.rsplit(':').next().unwrap_or("");
                    let value = attr.decode_and_unescape_value(reader.decoder()).map_err(|_| restricted(name, "图形实体无效"))?;
                    if key == "xmlns" || key.starts_with("xmlns:") { continue; }
                    if key_local.starts_with("on") || ["href","src"].contains(&key_local) && !value.starts_with('#') || !graphic_value(&value) {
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
