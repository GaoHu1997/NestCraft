//! CR-142 / STORY-180：宿主保留原对象，内核仅接收可读静态XML。
//! 映射只在会话内存中；随机标识不作为活动链接，缺失/重复/歧义均拒绝保存。
use super::*;
pub(super) fn verify(plan: &Plan, path: &Path) -> Result<(), String> {
    if plan.is_empty() {
        return Ok(());
    }
    let mut archive =
        zip::ZipArchive::new(File::open(path).map_err(|_| CONFLICT)?).map_err(|_| CONFLICT)?;
    for object in &plan.objects {
        if read(&mut archive, &object.target)? != object.bytes {
            return Err(CONFLICT.into());
        }
    }
    Ok(())
}
const LABEL: &str = "嵌入式对象 · 暂不支持预览";
const DETAIL: &str = "原件中的对象已保留；可下载原件后用本机 Office 打开。";
const CONFLICT: &str = "SAVE_FAILED: 嵌入对象占位或对应关系已改变，编辑副本保留，原件未覆盖";
const W: &str = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const P: &str = "http://schemas.openxmlformats.org/presentationml/2006/main";
const A: &str = "http://schemas.openxmlformats.org/drawingml/2006/main";
const X: &str = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
#[derive(Default)]
pub(super) struct Plan {
    objects: Vec<Object>,
}
struct Object {
    source: String,
    target: String,
    bytes: Vec<u8>,
    fragment: Vec<u8>,
    relationship: HashMap<String, String>,
    marker: String,
    kind: Kind,
    dependencies: Vec<Dependency>,
    word_extent: Option<[u64; 2]>,
}
struct Dependency {
    id: String,
    target: String,
    kind: String,
    content_type: String,
    bytes: Vec<u8>,
}
#[derive(Clone, Copy)]
enum Kind {
    Word,
    Slide,
    Sheet,
}
impl Plan {
    pub(super) fn is_empty(&self) -> bool {
        self.objects.is_empty()
    }
}
fn word_placeholder_extent(xml: &Xml, run: &Node) -> Result<[u64; 2], String> {
    let default = [5334000, 787400];
    let shape = xml.nodes.iter().find(|n| {
        n.start > run.start
            && n.end < run.end
            && n.local() == "shape"
            && n.attrs.contains_key("style")
    });
    let Some(shape) = shape else {
        return Ok(readable_word_extent(xml, run, default));
    };
    let style = shape.attrs.get("style").ok_or(CONFLICT)?;
    let dimension = |key: &str| -> Result<u64, String> {
        let raw = style
            .split(';')
            .filter_map(|v| v.split_once(':'))
            .find(|(k, _)| k.trim() == key)
            .map(|(_, v)| v.trim())
            .ok_or(CONFLICT)?;
        let (number, factor) = if let Some(v) = raw.strip_suffix("pt") {
            (v, 12700.0)
        } else if let Some(v) = raw.strip_suffix("px") {
            (v, 9525.0)
        } else {
            return Err(CONFLICT.into());
        };
        let n: f64 = number.parse().map_err(|_| CONFLICT)?;
        if !n.is_finite() || n <= 0.0 {
            return Err(CONFLICT.into());
        }
        Ok((n * factor).round() as u64)
    };
    let extent = [dimension("width")?, dimension("height")?];
    Ok(readable_word_extent(xml, run, extent))
}
/// SC05-small：只放大原flow位置的静态说明框；原fragment和原对象尺寸从未改写。
fn readable_word_extent(xml: &Xml, run: &Node, source: [u64; 2]) -> [u64; 2] {
    let mut available = 5334000u64;
    if let (Some(size), Some(margin)) = (
        xml.nodes.iter().find(|n| n.local() == "pgSz"),
        xml.nodes.iter().find(|n| n.local() == "pgMar"),
    ) {
        if let (Some(width), Some(left), Some(right)) = (
            size.attrs.get("w:w").and_then(|v| v.parse::<u64>().ok()),
            margin
                .attrs
                .get("w:left")
                .and_then(|v| v.parse::<u64>().ok()),
            margin
                .attrs
                .get("w:right")
                .and_then(|v| v.parse::<u64>().ok()),
        ) {
            if let Some(text) = width
                .checked_sub(left)
                .and_then(|v| v.checked_sub(right))
                .filter(|v| *v > 0)
            {
                available = text.saturating_mul(635);
            }
        }
    }
    let mut parent = run.parent;
    while let Some(index) = parent {
        let node = &xml.nodes[index];
        if node.local() == "tc" {
            if let Some(width) = xml
                .nodes
                .iter()
                .find(|n| {
                    n.local() == "tcW"
                        && n.start > node.start
                        && n.end < node.end
                        && n.attrs.get("w:type").map(String::as_str) == Some("dxa")
                })
                .and_then(|n| n.attrs.get("w:w"))
                .and_then(|v| v.parse::<u64>().ok())
                .filter(|v| *v > 0)
            {
                available = available.min(width.saturating_mul(635));
            }
        }
        parent = node.parent;
    }
    let width = source[0].max(260 * 9525).min(available);
    let text_width = (width as f64 / 12700.0 - 24.0 - 25.5).max(8.0);
    let lines = |text: &str, points: f64| -> u64 {
        let units = text
            .chars()
            .map(|c| if c.is_ascii() { 0.5 } else { 1.0 })
            .sum::<f64>();
        (units * points / text_width).ceil().max(1.0) as u64
    };
    let text_height = 16 + lines(LABEL, 9.5) * 12 + lines(DETAIL, 8.0) * 10 + 14;
    [
        width,
        source[1]
            .max(72 * 9525)
            .max(text_height.saturating_mul(12700)),
    ]
}
fn word_placeholder(marker: &str, bookmark_id: usize, extent: [u64; 2]) -> String {
    const WP: &str = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing";
    const WPS: &str = "http://schemas.microsoft.com/office/word/2010/wordprocessingShape";
    let [width, height] = extent;
    let content_twips = width.saturating_div(635).saturating_sub(480);
    let icon_twips = 510u64.min(content_twips.saturating_div(3)).max(1);
    let text_twips = content_twips.saturating_sub(icon_twips).max(1);
    let content = format!(
        r#"<w:txbxContent><w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblLayout w:type="fixed"/><w:tblBorders><w:top w:val="nil"/><w:left w:val="nil"/><w:bottom w:val="nil"/><w:right w:val="nil"/><w:insideH w:val="nil"/><w:insideV w:val="nil"/></w:tblBorders></w:tblPr><w:tblGrid><w:gridCol w:w="{icon_twips}"/><w:gridCol w:w="{text_twips}"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="{icon_twips}" w:type="dxa"/><w:vAlign w:val="center"/><w:shd w:fill="EEF0F4"/></w:tcPr><w:p><w:pPr><w:jc w:val="center"/><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="exact"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Segoe UI Symbol"/><w:color w:val="3D4653"/><w:sz w:val="25"/></w:rPr><w:t>▣</w:t></w:r></w:p></w:tc><w:tc><w:tcPr><w:tcW w:w="{text_twips}" w:type="dxa"/></w:tcPr><w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="exact"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="Microsoft YaHei"/><w:b/><w:color w:val="3D4653"/><w:sz w:val="19"/></w:rPr><w:t>{LABEL}</w:t></w:r></w:p><w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="exact"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="Microsoft YaHei"/><w:color w:val="6B7480"/><w:sz w:val="16"/></w:rPr><w:t>{DETAIL}</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="20" w:lineRule="exact"/></w:pPr></w:p></w:txbxContent>"#
    );
    format!(
        r#"<w:bookmarkStart xmlns:w="{W}" w:id="{bookmark_id}" w:name="{marker}"/><w:r xmlns:w="{W}" xmlns:wp="{WP}" xmlns:a="{A}" xmlns:wps="{WPS}"><w:drawing><wp:inline><wp:extent cx="{width}" cy="{height}"/><wp:docPr id="{bookmark_id}" name="Static inert object placeholder"/><wp:cNvGraphicFramePr/><a:graphic><a:graphicData uri="{WPS}"><wps:wsp><wps:cNvSpPr txBox="1"/><wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="{width}" cy="{height}"/></a:xfrm><a:prstGeom prst="roundRect"><a:avLst><a:gd name="adj" fmla="val 7258"/></a:avLst></a:prstGeom><a:solidFill><a:srgbClr val="F7F8FA"/></a:solidFill><a:ln w="9525"><a:solidFill><a:srgbClr val="A8B1BD"/></a:solidFill><a:prstDash val="dash"/></a:ln></wps:spPr><wps:txbx>{content}</wps:txbx><wps:bodyPr lIns="152400" tIns="101600" rIns="152400" bIns="101600" anchor="ctr"/></wps:wsp></a:graphicData></a:graphic></wp:inline></w:drawing></w:r><w:bookmarkEnd xmlns:w="{W}" w:id="{bookmark_id}"/>"#
    )
}
fn validate_word_placeholder(
    bytes: &[u8],
    xml: &Xml,
    span: &Node,
    extent: [u64; 2],
) -> Result<(), String> {
    use quick_xml::name::{QName, ResolveResult};
    const MC: &str = "http://schemas.openxmlformats.org/markup-compatibility/2006";
    const WP: &str = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing";
    const WPS: &str = "http://schemas.microsoft.com/office/word/2010/wordprocessingShape";
    const WPG: &str = "http://schemas.microsoft.com/office/word/2010/wordprocessingGroup";
    const V: &str = "urn:schemas-microsoft-com:vml";
    let mut reader = quick_xml::NsReader::from_reader(bytes);
    let mut expanded_nodes: HashMap<usize, (String, String)> = HashMap::new();
    loop {
        let at = reader.buffer_position() as usize;
        let event = reader.read_event().map_err(|_| CONFLICT)?;
        if at >= span.end {
            break;
        }
        if at < span.start {
            continue;
        }
        match event {
            Event::Start(ref tag) | Event::Empty(ref tag) => {
                let name = tag.name();
                let (namespace, local) = reader.resolve_element(name);
                let ns = match namespace {
                    ResolveResult::Bound(v) => std::str::from_utf8(v.as_ref())
                        .map_err(|_| CONFLICT)?
                        .to_owned(),
                    _ => return Err(CONFLICT.into()),
                };
                let local = std::str::from_utf8(local.as_ref()).map_err(|_| CONFLICT)?;
                let parent = xml
                    .nodes
                    .iter()
                    .find(|n| n.start == at)
                    .and_then(|n| n.parent)
                    .and_then(|i| expanded_nodes.get(&xml.nodes[i].start));
                let parent_is = |namespace: &str, name: &str| {
                    parent.is_some_and(|(n, l)| n == namespace && l == name)
                };
                let native_empty = ns == W && matches!(local, "ind" | "tcBorders");
                let native_look = ns == W && local == "tblLook";
                let empty_static = matches!(event, Event::Empty(_))
                    || xml.nodes.iter().find(|n| n.start == at).is_some_and(|n| {
                        bytes
                            .get(n.open_end..n.close_start)
                            .is_some_and(|v| v.iter().all(u8::is_ascii_whitespace))
                    });
                if native_empty
                    && (!empty_static
                        || !(local == "ind" && parent_is(W, "pPr")
                            || local == "tcBorders" && parent_is(W, "tcPr")))
                {
                    return Err(CONFLICT.into());
                }
                if native_look && (!empty_static || !parent_is(W, "tblPr")) {
                    return Err(CONFLICT.into());
                }
                let native_parent = parent.cloned();
                expanded_nodes.insert(at, (ns.clone(), local.to_string()));
                let allowed = match ns.as_str() {
                    W => [
                        "r",
                        "rPr",
                        "rFonts",
                        "b",
                        "color",
                        "sz",
                        "szCs",
                        "lang",
                        "p",
                        "pPr",
                        "spacing",
                        "jc",
                        "t",
                        "drawing",
                        "pict",
                        "txbxContent",
                        "tbl",
                        "tblPr",
                        "tblW",
                        "tblLayout",
                        "tblBorders",
                        "top",
                        "left",
                        "bottom",
                        "right",
                        "insideH",
                        "insideV",
                        "tblGrid",
                        "gridCol",
                        "tr",
                        "trPr",
                        "tc",
                        "tcPr",
                        "tcW",
                        "vAlign",
                        "shd",
                        "noWrap",
                    ]
                    .contains(&local),
                    MC => ["AlternateContent", "Choice", "Fallback"].contains(&local),
                    WP => [
                        "inline",
                        "extent",
                        "docPr",
                        "cNvGraphicFramePr",
                        "effectExtent",
                    ]
                    .contains(&local),
                    A => [
                        "graphic",
                        "graphicData",
                        "xfrm",
                        "off",
                        "ext",
                        "prstGeom",
                        "avLst",
                        "gd",
                        "solidFill",
                        "srgbClr",
                        "ln",
                        "prstDash",
                        "noFill",
                    ]
                    .contains(&local),
                    WPS => ["wsp", "cNvPr", "cNvSpPr", "spPr", "txbx", "bodyPr"].contains(&local),
                    V => ["shape", "stroke", "textbox"].contains(&local),
                    _ => false,
                };
                if !allowed && !native_empty && !native_look {
                    return Err(CONFLICT.into());
                }
                for attr in tag.attributes() {
                    let attr = attr.map_err(|_| CONFLICT)?;
                    let key = std::str::from_utf8(attr.key.as_ref()).map_err(|_| CONFLICT)?;
                    if key == "xmlns" || key.starts_with("xmlns:") {
                        continue;
                    }
                    let value = attr.unescape_value().map_err(|_| CONFLICT)?;
                    let (ans, alocal) = reader.resolve_attribute(attr.key);
                    let ans = match ans {
                        ResolveResult::Bound(v) => std::str::from_utf8(v.as_ref())
                            .map_err(|_| CONFLICT)?
                            .to_owned(),
                        ResolveResult::Unbound => String::new(),
                        _ => return Err(CONFLICT.into()),
                    };
                    let alocal = std::str::from_utf8(alocal.as_ref()).map_err(|_| CONFLICT)?;
                    if ns == W
                        && ["top", "left", "bottom", "right", "insideH", "insideV"].contains(&local)
                        && native_parent
                            .as_ref()
                            .is_some_and(|(n, l)| n == W && l == "tblBorders")
                    {
                        let expected = match alocal {
                            "val" => matches!(value.as_ref(), "nil" | "none"),
                            "color" => value == "000000",
                            "sz" => value == "4",
                            "space" => value == "0",
                            _ => false,
                        };
                        if ans != W || !expected {
                            return Err(CONFLICT.into());
                        }
                        continue;
                    }
                    if ns == W
                        && local == "shd"
                        && alocal == "color"
                        && native_parent
                            .as_ref()
                            .is_some_and(|(n, l)| n == W && l == "tcPr")
                    {
                        if ans != W || value != "auto" {
                            return Err(CONFLICT.into());
                        }
                        continue;
                    }
                    if native_empty {
                        return Err(CONFLICT.into());
                    }
                    if native_look {
                        let expected = match alocal {
                            "val" => "04A0",
                            "firstRow" => "1",
                            "lastRow" => "0",
                            "firstColumn" => "1",
                            "lastColumn" => "0",
                            "noHBand" => "0",
                            "noVBand" => "1",
                            _ => return Err(CONFLICT.into()),
                        };
                        if ans != W || value != expected {
                            return Err(CONFLICT.into());
                        }
                        continue;
                    }
                    // Real 1f signed-save artifact: default monochrome rendering hint, not an object reference.
                    if ns == WPS && local == "spPr" && alocal == "bwMode" {
                        if !ans.is_empty()
                            || value != "auto"
                            || native_parent
                                .as_ref()
                                .is_none_or(|(n, l)| n != WPS || l != "wsp")
                        {
                            return Err(CONFLICT.into());
                        }
                        continue;
                    }
                    if ![
                        "",
                        "http://www.w3.org/XML/1998/namespace",
                        W,
                        "urn:schemas-microsoft-com:office:office",
                    ]
                    .contains(&ans.as_str())
                        || ![
                            "id",
                            "name",
                            "distT",
                            "distB",
                            "distL",
                            "distR",
                            "cx",
                            "cy",
                            "x",
                            "y",
                            "l",
                            "t",
                            "r",
                            "b",
                            "txBox",
                            "uri",
                            "prst",
                            "fmla",
                            "val",
                            "w",
                            "type",
                            "ascii",
                            "eastAsia",
                            "hAnsi",
                            "cs",
                            "fill",
                            "anchor",
                            "lIns",
                            "tIns",
                            "rIns",
                            "bIns",
                            "after",
                            "before",
                            "line",
                            "lineRule",
                            "Requires",
                            "space",
                            "style",
                            "spid",
                            "spt",
                            "fillcolor",
                            "strokecolor",
                            "strokeweight",
                            "dashstyle",
                            "inset",
                            "rot",
                            "vert",
                            "wrap",
                            "numCol",
                            "spcCol",
                            "rtlCol",
                            "fromWordArt",
                            "anchorCtr",
                            "forceAA",
                            "compatLnSpc",
                            "upright",
                        ]
                        .contains(&alocal)
                    {
                        return Err(CONFLICT.into());
                    }
                    if value.chars().any(|c| c.is_control())
                        || [
                            "http:",
                            "https:",
                            "file:",
                            "url(",
                            "javascript:",
                            "behavior",
                        ]
                        .iter()
                        .any(|v| value.to_ascii_lowercase().contains(v))
                            && !(ns == A && local == "graphicData" && value == WPS)
                    {
                        return Err(CONFLICT.into());
                    }
                    if ns == A && local == "graphicData" && value != WPS {
                        return Err(CONFLICT.into());
                    }
                    if ns == MC && local == "Choice" && alocal == "Requires" {
                        let prefixes: Vec<_> = value.split_ascii_whitespace().collect();
                        if prefixes.len() != 1 {
                            return Err(CONFLICT.into());
                        }
                        let q = format!("{}:guard", prefixes[0]);
                        match reader.resolve_element(QName(q.as_bytes())).0 {
                            ResolveResult::Bound(v)
                                if [WPS.as_bytes(), WPG.as_bytes()].contains(&v.as_ref()) => {}
                            _ => return Err(CONFLICT.into()),
                        }
                    }
                }
            }
            Event::DocType(_) | Event::PI(_) | Event::CData(_) => return Err(CONFLICT.into()),
            _ => {}
        }
    }
    let inside: Vec<_> = xml
        .nodes
        .iter()
        .filter(|n| n.start >= span.start && n.end <= span.end)
        .collect();
    let alternate: Vec<_> = inside
        .iter()
        .filter(|n| n.local() == "AlternateContent")
        .collect();
    let mut scopes = Vec::new();
    if alternate.is_empty() {
        if inside
            .iter()
            .any(|n| ["Choice", "Fallback"].contains(&n.local()))
        {
            return Err(CONFLICT.into());
        }
        scopes.push(span.clone());
    } else {
        if alternate.len() != 1 {
            return Err(CONFLICT.into());
        }
        let alt = alternate[0];
        let index = xml
            .nodes
            .iter()
            .position(|n| n.start == alt.start)
            .ok_or(CONFLICT)?;
        let children: Vec<_> = inside.iter().filter(|n| n.parent == Some(index)).collect();
        if children.len() != 2
            || children[0].local() != "Choice"
            || children[1].local() != "Fallback"
            || !children[0].attrs.contains_key("requires")
        {
            return Err(CONFLICT.into());
        }
        let choice_index = xml
            .nodes
            .iter()
            .position(|n| n.start == children[0].start)
            .ok_or(CONFLICT)?;
        let fallback_index = xml
            .nodes
            .iter()
            .position(|n| n.start == children[1].start)
            .ok_or(CONFLICT)?;
        let choice_roots: Vec<_> = inside
            .iter()
            .filter(|n| n.parent == Some(choice_index))
            .collect();
        let fallback_roots: Vec<_> = inside
            .iter()
            .filter(|n| n.parent == Some(fallback_index))
            .collect();
        if choice_roots.len() != 1
            || choice_roots[0].local() != "drawing"
            || fallback_roots.len() != 1
            || fallback_roots[0].local() != "pict"
        {
            return Err(CONFLICT.into());
        }
        scopes.extend(children.iter().map(|n| (**n).clone()));
        if inside
            .iter()
            .any(|n| n.local() == "t" && (n.start < alt.start || n.end > alt.end))
        {
            return Err(CONFLICT.into());
        }
    }
    let expected = format!("▣{LABEL}{DETAIL}");
    for scope in scopes {
        let tx: Vec<_> = inside
            .iter()
            .filter(|n| n.local() == "txbxContent" && n.start >= scope.start && n.end <= scope.end)
            .collect();
        if tx.len() != 1
            || child_text(bytes, xml, tx[0])? != expected
            || child_text(bytes, xml, &scope)? != expected
        {
            return Err(CONFLICT.into());
        }
        let shapes = inside
            .iter()
            .filter(|n| {
                ["wsp", "shape"].contains(&n.local())
                    && n.start >= scope.start
                    && n.end <= scope.end
            })
            .count();
        if shapes != 1 {
            return Err(CONFLICT.into());
        }
        let shape = *inside
            .iter()
            .find(|n| {
                ["wsp", "shape"].contains(&n.local())
                    && n.start >= scope.start
                    && n.end <= scope.end
            })
            .ok_or(CONFLICT)?;
        let child = |parent: &Node, local: &str| -> Result<&Node, String> {
            let index = xml
                .nodes
                .iter()
                .position(|n| n.start == parent.start)
                .ok_or(CONFLICT)?;
            let found: Vec<_> = inside
                .iter()
                .filter(|n| n.parent == Some(index) && n.local() == local)
                .collect();
            if found.len() != 1 {
                return Err(CONFLICT.into());
            }
            Ok(*found[0])
        };
        let exact_extent =
            |node: &Node| -> Result<(), String> {
                if ["cx", "cy"].iter().zip(extent).any(|(key, v)| {
                    node.attrs.get(*key).and_then(|v| v.parse::<u64>().ok()) != Some(v)
                }) {
                    Err(CONFLICT.into())
                } else {
                    Ok(())
                }
            };
        let scope_metrics: Vec<_> = inside
            .iter()
            .filter(|n| {
                ["extent", "ext"].contains(&n.local())
                    && n.start >= scope.start
                    && n.end <= scope.end
            })
            .collect();
        if shape.local() == "wsp" {
            let graphic_data = xml
                .nodes
                .get(shape.parent.ok_or(CONFLICT)?)
                .ok_or(CONFLICT)?;
            let graphic = xml
                .nodes
                .get(graphic_data.parent.ok_or(CONFLICT)?)
                .ok_or(CONFLICT)?;
            let inline = xml
                .nodes
                .get(graphic.parent.ok_or(CONFLICT)?)
                .ok_or(CONFLICT)?;
            let drawing = xml
                .nodes
                .get(inline.parent.ok_or(CONFLICT)?)
                .ok_or(CONFLICT)?;
            if graphic_data.local() != "graphicData"
                || graphic.local() != "graphic"
                || inline.local() != "inline"
                || drawing.local() != "drawing"
            {
                return Err(CONFLICT.into());
            }
            let outer_extent = child(inline, "extent")?;
            let sppr = child(shape, "spPr")?;
            let xfrm = child(sppr, "xfrm")?;
            let inner_extent = child(xfrm, "ext")?;
            let origin = child(xfrm, "off")?;
            exact_extent(outer_extent)?;
            exact_extent(inner_extent)?;
            if scope_metrics.len() != 2
                || !scope_metrics
                    .iter()
                    .all(|n| n.start == outer_extent.start || n.start == inner_extent.start)
                || origin.attrs.get("x").map(String::as_str) != Some("0")
                || origin.attrs.get("y").map(String::as_str) != Some("0")
            {
                return Err(CONFLICT.into());
            }
            let geometry = child(sppr, "prstGeom")?;
            if geometry.attrs.get("prst").map(String::as_str) != Some("roundRect") {
                return Err(CONFLICT.into());
            }
            let textbox = child(shape, "txbx")?;
            if child(textbox, "txbxContent")?.start != tx[0].start {
                return Err(CONFLICT.into());
            }
        } else {
            // VML always uses its own shape/style. Unrelated a:ext can never act as its metric.
            if !scope_metrics.is_empty() {
                return Err(CONFLICT.into());
            }
            let pict = xml
                .nodes
                .get(shape.parent.ok_or(CONFLICT)?)
                .ok_or(CONFLICT)?;
            if pict.local() != "pict" {
                return Err(CONFLICT.into());
            }
            let textbox = child(shape, "textbox")?;
            if child(textbox, "txbxContent")?.start != tx[0].start {
                return Err(CONFLICT.into());
            }
            let style = shape.attrs.get("style").ok_or(CONFLICT)?;
            if shape.attrs.get("type").map(String::as_str) != Some("#_x0000_t202")
                || shape.attrs.get("o:spt").map(String::as_str) != Some("202")
            {
                return Err(CONFLICT.into());
            }
            let mut properties = HashMap::new();
            for property in style.split(';').filter(|s| !s.trim().is_empty()) {
                let (key, value) = property.split_once(':').ok_or(CONFLICT)?;
                let key = key.trim();
                let value = value.trim();
                if ![
                    "width",
                    "height",
                    "mso-wrap-distance-left",
                    "mso-wrap-distance-top",
                    "mso-wrap-distance-right",
                    "mso-wrap-distance-bottom",
                    "v-text-anchor",
                    "visibility",
                ]
                .contains(&key)
                    || value.contains(':')
                    || properties.insert(key, value).is_some()
                {
                    return Err(CONFLICT.into());
                }
                if key.starts_with("mso-wrap-distance-") && !matches!(value, "0" | "0.00pt" | "0pt")
                {
                    return Err(CONFLICT.into());
                }
                if key == "visibility" && value != "visible"
                    || key == "v-text-anchor" && !matches!(value, "middle" | "top")
                {
                    return Err(CONFLICT.into());
                }
            }
            for (key, v) in ["width", "height"].iter().zip(extent) {
                let actual = properties
                    .get(key)
                    .and_then(|v| v.strip_suffix("pt"))
                    .and_then(|v| v.parse::<f64>().ok())
                    .filter(|v| v.is_finite() && *v > 0.0)
                    .map(|v| (v * 12700.0).round() as u64)
                    .ok_or(CONFLICT)?;
                if actual != v {
                    return Err(CONFLICT.into());
                }
            }
        }
    }
    Ok(())
}

fn validate_word_bookmark(
    bytes: &[u8],
    node: &Node,
    expected_name: Option<&str>,
) -> Result<String, String> {
    use quick_xml::name::ResolveResult;
    let mut reader = quick_xml::NsReader::from_reader(bytes);
    loop {
        let at = reader.buffer_position() as usize;
        let event = reader.read_event().map_err(|_| CONFLICT)?;
        if at > node.start {
            return Err(CONFLICT.into());
        }
        if at < node.start {
            continue;
        }
        let tag = match event {
            Event::Start(tag) | Event::Empty(tag) => tag,
            _ => return Err(CONFLICT.into()),
        };
        let (namespace, local) = reader.resolve_element(tag.name());
        if !matches!(namespace,ResolveResult::Bound(v) if v.as_ref()==W.as_bytes())
            || local.as_ref() != node.local().as_bytes()
        {
            return Err(CONFLICT.into());
        }
        let mut id = None;
        let mut name = None;
        for attr in tag.attributes() {
            let attr = attr.map_err(|_| CONFLICT)?;
            let raw = std::str::from_utf8(attr.key.as_ref()).map_err(|_| CONFLICT)?;
            if raw == "xmlns" || raw.starts_with("xmlns:") {
                continue;
            }
            let (namespace, local) = reader.resolve_attribute(attr.key);
            if !matches!(namespace,ResolveResult::Bound(v) if v.as_ref()==W.as_bytes()) {
                return Err(CONFLICT.into());
            }
            let value = attr.unescape_value().map_err(|_| CONFLICT)?.to_string();
            match local.as_ref() {
                b"id" => {
                    if id.replace(value).is_some() {
                        return Err(CONFLICT.into());
                    }
                }
                b"name" => {
                    if name.replace(value).is_some() {
                        return Err(CONFLICT.into());
                    }
                }
                _ => return Err(CONFLICT.into()),
            }
        }
        if name.as_deref() != expected_name {
            return Err(CONFLICT.into());
        }
        return id.ok_or_else(|| CONFLICT.into());
    }
}

fn id(node: &Node) -> Option<&str> {
    node.attrs
        .iter()
        .find(|(k, _)| k.ends_with(":id"))
        .map(|(_, v)| v.as_str())
}
fn ancestor<'a>(xml: &'a Xml, node: &Node, local: &str) -> Option<&'a Node> {
    let mut p = node.parent;
    while let Some(i) = p {
        let n = &xml.nodes[i];
        if n.local() == local {
            return Some(n);
        }
        p = n.parent;
    }
    None
}
fn child_text(bytes: &[u8], xml: &Xml, node: &Node) -> Result<String, String> {
    let mut text = String::new();
    for t in xml
        .nodes
        .iter()
        .filter(|n| n.local() == "t" && n.start >= node.start && n.end <= node.end)
    {
        text.push_str(&text_of(bytes, t)?);
    }
    Ok(text)
}
fn self_contained(bytes: &[u8], xml: &Xml, node: &Node) -> Result<Vec<u8>, String> {
    let mut namespaces = HashMap::new();
    for n in xml
        .nodes
        .iter()
        .filter(|n| n.start <= node.start && n.end >= node.end)
    {
        let mut reader = quick_xml::Reader::from_reader(&bytes[n.start..n.open_end]);
        if let Event::Start(tag) | Event::Empty(tag) = reader.read_event().map_err(|_| "CORRUPT")? {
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
        }
    }
    let raw = std::str::from_utf8(&bytes[node.start..node.end]).map_err(|_| "CORRUPT")?;
    let opening_end = node.open_end.checked_sub(node.start).ok_or(CONFLICT)?;
    let opening = raw.get(..opening_end).ok_or(CONFLICT)?;
    let at = opening
        .find(char::is_whitespace)
        .unwrap_or_else(|| opening.find('>').unwrap_or(opening.len()));
    let at = at.min(opening.find("/>").unwrap_or(opening.len()));
    let ns: String = namespaces
        .iter()
        .filter(|(k, _)| !node.attrs.contains_key(*k))
        .map(|(k, v)| format!(" {k}=\"{}\"", escape(v)))
        .collect();
    Ok(format!("{}{}{}", &raw[..at], ns, &raw[at..]).into_bytes())
}
fn current<R: Read + std::io::Seek>(
    archive: &mut zip::ZipArchive<R>,
    name: &str,
    changes: &HashMap<String, Replacement>,
) -> Result<Vec<u8>, String> {
    match changes.get(name) {
        Some(Replacement::Bytes(bytes)) => Ok(bytes.clone()),
        Some(_) => Err("CORRUPT: OLE离线变更冲突".into()),
        None => read(archive, name),
    }
}
fn content_type_remove<R: Read + std::io::Seek>(
    archive: &mut zip::ZipArchive<R>,
    targets: &HashSet<String>,
    changes: &mut HashMap<String, Replacement>,
) -> Result<(), String> {
    let bytes = current(archive, "[Content_Types].xml", changes)?;
    let xml = parse(&bytes)?;
    let edits = xml
        .nodes
        .iter()
        .filter(|n| {
            (n.local() == "Override"
                && n.attrs
                    .get("partname")
                    .is_some_and(|p| targets.contains(p.trim_start_matches('/'))))
                || (n.local() == "Default"
                    && n.attrs.get("contenttype").is_some_and(|k| {
                        k.eq_ignore_ascii_case(
                            "application/vnd.openxmlformats-officedocument.oleObject",
                        )
                    }))
        })
        .map(|n| (n.range(), Vec::new()))
        .collect();
    changes.insert(
        "[Content_Types].xml".into(),
        Replacement::Bytes(replace(&bytes, edits)?),
    );
    Ok(())
}
pub(super) fn prepare<R: Read + std::io::Seek>(
    archive: &mut zip::ZipArchive<R>,
    names: &[String],
    changes: &mut HashMap<String, Replacement>,
) -> Result<Plan, String> {
    let mut plan = Plan::default();
    let name_set = names.iter().cloned().collect();
    let targets: HashSet<_> = names
        .iter()
        .filter(|n| parts::ole_part(n))
        .cloned()
        .collect();
    if targets.is_empty() {
        return Ok(plan);
    }
    let mut edits: HashMap<String, Vec<(Range<usize>, Vec<u8>)>> = HashMap::new();
    let mut originals: HashMap<String, Vec<u8>> = HashMap::new();
    let mut bound = HashSet::new();
    let mut content_types = parts::ContentTypes::default();
    let ct = read(archive, "[Content_Types].xml")?;
    let cx = parse(&ct)?;
    for n in cx.nodes {
        content_types.record(
            std::str::from_utf8(&ct[n.start + 1..n.open_end - 1]).map_err(|_| "CORRUPT")?,
        )?;
    }
    let mut sheet_drawings: HashMap<String, Vec<Vec<u8>>> = HashMap::new();
    for relation_name in names.iter().filter(|n| n.ends_with(".rels")) {
        let relation_bytes = current(archive, relation_name, changes)?;
        let relationships = parse(&relation_bytes)?;
        for relation in relationships
            .nodes
            .iter()
            .filter(|n| n.local() == "Relationship")
        {
            if !parts::ole_relationship(relation_name, &relation.attrs) {
                continue;
            }
            let Some(target) = relation
                .attrs
                .get("target")
                .and_then(|t| {
                    parts::relationship_target(relation_name, t, &name_set)
                        .ok()
                        .flatten()
                })
                .filter(|t| targets.contains(t))
            else {
                continue;
            };
            let source =
                parts::relationship_source(relation_name).ok_or("CORRUPT: OLE关系源无效")?;
            let source_bytes = current(archive, &source, changes)?;
            let xml = parse(&source_bytes)?;
            let relation_id = relation.attrs.get("id").ok_or("CORRUPT: OLE关系Id缺失")?;
            let refs: Vec<_> = xml
                .nodes
                .iter()
                .filter(|n| {
                    ["OLEObject", "oleObj", "oleObject"].contains(&n.local())
                        && id(n) == Some(relation_id.as_str())
                })
                .collect();
            if refs.len() != 1 || !bound.insert(target.clone()) {
                return Err(parts::restricted(&source, "OLE对象位置不唯一"));
            }
            let reference = refs[0];
            let marker = format!("NCOLE_{}", uuid::Uuid::new_v4().simple());
            let mut word_extent = None;
            let (kind, node, placeholder) = if source.starts_with("word/") {
                let object = ancestor(&xml, reference, "object")
                    .ok_or_else(|| parts::restricted(&source, "OLE缺少Word对象容器"))?;
                let node = ancestor(&xml, object, "r")
                    .ok_or_else(|| parts::restricted(&source, "OLE缺少Word文本位置"))?;
                if xml.nodes.iter().any(|n| {
                    n.parent == xml.nodes.iter().position(|n| n.start == node.start)
                        && !["rPr", "object"].contains(&n.local())
                }) {
                    return Err(parts::restricted(
                        &source,
                        "OLE与其他正文共用文本位置，无法安全映射",
                    ));
                }
                let mut bookmark_id = 1000000 + plan.objects.len();
                while xml.nodes.iter().any(|n| {
                    n.local() == "bookmarkStart"
                        && n.attrs.get("w:id") == Some(&bookmark_id.to_string())
                }) {
                    bookmark_id += 1;
                }
                let extent = word_placeholder_extent(&xml, node)?;
                word_extent = Some(extent);
                (
                    Kind::Word,
                    node,
                    word_placeholder(&marker, bookmark_id, extent).into_bytes(),
                )
            } else if source.starts_with("ppt/") {
                let node = ancestor(&xml, reference, "graphicFrame")
                    .ok_or_else(|| parts::restricted(&source, "OLE缺少幻灯片位置"))?;
                let nv = xml
                    .nodes
                    .iter()
                    .find(|n| n.local() == "cNvPr" && n.start > node.start && n.end < node.end)
                    .ok_or("CORRUPT: OLE形状标识缺失")?;
                let sid = nv.attrs.get("id").ok_or("CORRUPT: OLE形状Id缺失")?;
                let xfrm = xml
                    .nodes
                    .iter()
                    .find(|n| {
                        n.local() == "xfrm"
                            && n.parent == xml.nodes.iter().position(|n| n.start == node.start)
                    })
                    .ok_or("CORRUPT: OLE位置缺失")?;
                let transform = std::str::from_utf8(&source_bytes[xfrm.start..xfrm.end])
                    .map_err(|_| "CORRUPT")?
                    .replace("<p:xfrm", "<a:xfrm")
                    .replace("</p:xfrm", "</a:xfrm");
                let placeholder=format!("<p:sp xmlns:p=\"{P}\" xmlns:a=\"{A}\"><p:nvSpPr><p:cNvPr id=\"{}\" name=\"{marker}\"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>{transform}<a:prstGeom prst=\"rect\"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val=\"F7F8FA\"/></a:solidFill><a:ln><a:prstDash val=\"dash\"/></a:ln></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang=\"zh-CN\" sz=\"1250\"/><a:t>{LABEL}</a:t></a:r></a:p></p:txBody></p:sp>",escape(sid));
                (Kind::Slide, node, placeholder.into_bytes())
            } else {
                // 工作表以DrawingML文本形状覆盖原对象锚点，保留原单元格内容。
                let anchor = xml
                    .nodes
                    .iter()
                    .find(|n| {
                        n.local() == "anchor" && n.start > reference.start && n.end < reference.end
                    })
                    .ok_or_else(|| parts::restricted(&source, "OLE缺少工作表静态锚点"))?;
                if xml.nodes.iter().any(|n| n.local() == "legacyDrawing") {
                    return Err(parts::restricted(&source, "OLE旧式预览图形尚不能安全降级"));
                }
                let coordinate = |end: &str, local: &str| -> Result<u32, String> {
                    let at = xml
                        .nodes
                        .iter()
                        .find(|n| n.local() == end && n.start > anchor.start && n.end < anchor.end)
                        .ok_or("CORRUPT: OLE锚点无效")?;
                    let n = xml
                        .nodes
                        .iter()
                        .find(|n| n.local() == local && n.start > at.start && n.end < at.end)
                        .ok_or("CORRUPT: OLE锚点无效")?;
                    text_of(&source_bytes, n)?
                        .parse()
                        .map_err(|_| "CORRUPT: OLE锚点无效".into())
                };
                let mut positions = String::new();
                for end in ["from", "to"] {
                    positions.push_str(&format!("<xdr:{end}>"));
                    for local in ["col", "colOff", "row", "rowOff"] {
                        let v = coordinate(end, local)?;
                        if local == "col" && v >= 16384 || local == "row" && v >= 1048576 {
                            return Err("CORRUPT: OLE锚点越界".into());
                        }
                        positions.push_str(&format!("<xdr:{local}>{v}</xdr:{local}>"));
                    }
                    positions.push_str(&format!("</xdr:{end}>"));
                }
                let sid = 1000000 + plan.objects.len();
                let shape=format!("<xdr:twoCellAnchor xmlns:xdr=\"http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing\" xmlns:a=\"{A}\">{positions}<xdr:sp><xdr:nvSpPr><xdr:cNvPr id=\"{sid}\" name=\"{marker}\"/><xdr:cNvSpPr/></xdr:nvSpPr><xdr:spPr><a:prstGeom prst=\"rect\"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val=\"F7F8FA\"/></a:solidFill><a:ln><a:prstDash val=\"dash\"/></a:ln></xdr:spPr><xdr:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang=\"zh-CN\" sz=\"1250\"/><a:t>{LABEL}</a:t></a:r></a:p></xdr:txBody></xdr:sp><xdr:clientData/></xdr:twoCellAnchor>");
                sheet_drawings
                    .entry(source.clone())
                    .or_default()
                    .push(shape.into_bytes());
                (Kind::Sheet, reference, Vec::new())
            };
            let mut dependencies = Vec::new();
            let refs: HashSet<String> = xml
                .nodes
                .iter()
                .filter(|n| n.start >= node.start && n.end <= node.end)
                .flat_map(|n| {
                    n.attrs
                        .iter()
                        .filter(|(k, _)| k.ends_with(":id") || k.ends_with(":embed"))
                        .map(|(_, v)| v.clone())
                })
                .filter(|i| i != relation_id)
                .collect();
            for dep_id in refs {
                let dep = relationships
                    .nodes
                    .iter()
                    .find(|n| n.local() == "Relationship" && n.attrs.get("id") == Some(&dep_id))
                    .ok_or("CORRUPT: OLE预览关系缺失")?;
                let kind = dep.attrs.get("type").ok_or("CORRUPT")?;
                if !parts::relationship_is(kind, "image") {
                    return Err(parts::restricted(&source, "OLE包含未知预览关系"));
                }
                let target = parts::relationship_target(
                    relation_name,
                    dep.attrs.get("target").ok_or("CORRUPT")?,
                    &name_set,
                )?
                .ok_or("CORRUPT")?;
                dependencies.push(Dependency {
                    id: dep_id,
                    target: target.clone(),
                    kind: kind.clone(),
                    content_type: content_types
                        .kind(&target)
                        .ok_or("CORRUPT: OLE预览类型缺失")?
                        .into(),
                    bytes: read(archive, &target)?,
                });
            }
            edits
                .entry(source.clone())
                .or_default()
                .push((node.range(), placeholder));
            originals.insert(source.clone(), source_bytes.clone());
            edits
                .entry(relation_name.clone())
                .or_default()
                .push((relation.range(), Vec::new()));
            originals.insert(relation_name.clone(), relation_bytes.clone());
            let bytes = read(archive, &target)?;
            parts::validate_ole(&bytes)?;
            plan.objects.push(Object {
                source,
                target: target.clone(),
                bytes,
                fragment: self_contained(&source_bytes, &xml, node)?,
                relationship: relation.attrs.clone(),
                marker,
                kind,
                dependencies,
                word_extent,
            });
            changes.insert(target, Replacement::Remove);
        }
    }
    if bound != targets {
        return Err("UNSUPPORTED_RESTRICTED: OLE对象缺少合法位置与关系".into());
    }
    for (name, list) in edits {
        let bytes = replace(originals.get(&name).ok_or("CORRUPT")?, list)?;

        changes.insert(name, Replacement::Bytes(bytes));
    }
    content_type_remove(archive, &targets, changes)?;
    for (source, shapes) in sheet_drawings {
        let source_bytes = match changes.get(&source) {
            Some(Replacement::Bytes(b)) => b.clone(),
            _ => read(archive, &source)?,
        };
        let sx = parse(&source_bytes)?;
        let rel_name = rels(&source)?;
        let mut rb = match changes.get(&rel_name) {
            Some(Replacement::Bytes(b)) => b.clone(),
            _ => read(archive, &rel_name)?,
        };
        let rx = parse(&rb)?;
        let drawing = sx.nodes.iter().find(|n| n.local() == "drawing");
        let drawing_name = if let Some(drawing) = drawing {
            let relation = rx
                .nodes
                .iter()
                .find(|n| {
                    n.local() == "Relationship"
                        && n.attrs.get("id").map(String::as_str) == id(drawing)
                })
                .ok_or("CORRUPT: 工作表图形关系缺失")?;
            if !relation
                .attrs
                .get("type")
                .is_some_and(|k| parts::relationship_is(k, "drawing"))
            {
                return Err("CORRUPT: 工作表图形关系类型无效".into());
            }
            parts::relationship_target(
                &rel_name,
                relation.attrs.get("target").ok_or("CORRUPT")?,
                &name_set,
            )?
            .ok_or("CORRUPT")?
        } else {
            let name = format!(
                "xl/drawings/nestcraftOle{}.xml",
                uuid::Uuid::new_v4().simple()
            );
            let mut i = 1;
            let rid = loop {
                let v = format!("rIdNestCraftOleDrawing{i}");
                if !rx.nodes.iter().any(|n| n.attrs.get("id") == Some(&v)) {
                    break v;
                }
                i += 1;
            };
            rb=insert_child(&rb,&rx,format!("<Relationship xmlns=\"{REL_NS}\" Id=\"{rid}\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing\" Target=\"/{name}\"/>").as_bytes(),vec![])?;
            let root = sx.nodes.first().ok_or("CORRUPT")?;
            let at = sx
                .nodes
                .iter()
                .find(|n| {
                    ["legacyDrawing", "oleObjects", "controls", "extLst"].contains(&n.local())
                        && n.parent == Some(0)
                })
                .map(|n| n.start)
                .unwrap_or(root.close_start);
            changes.insert(source.clone(),Replacement::Bytes(replace(&source_bytes,vec![(at..at,format!("<drawing xmlns=\"{X}\" xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\" r:id=\"{rid}\"/>").into_bytes())])?));
            name
        };
        let db = match changes.get(&drawing_name) {
            Some(Replacement::Bytes(b)) => b.clone(),
            _ => {
                if names.contains(&drawing_name) {
                    read(archive, &drawing_name)?
                } else {
                    b"<xdr:wsDr xmlns:xdr=\"http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing\"/>".to_vec()
                }
            }
        };
        let dx = parse(&db)?;
        let all: Vec<u8> = shapes.into_iter().flatten().collect();
        changes.insert(
            drawing_name.clone(),
            Replacement::Bytes(insert_child(&db, &dx, &all, vec![])?),
        );
        changes.insert(rel_name, Replacement::Bytes(rb));
        let cb = match changes.get("[Content_Types].xml") {
            Some(Replacement::Bytes(b)) => b.clone(),
            _ => return Err("CORRUPT".into()),
        };
        let cx = parse(&cb)?;
        if !cx
            .nodes
            .iter()
            .any(|n| n.attrs.get("partname") == Some(&format!("/{drawing_name}")))
        {
            changes.insert("[Content_Types].xml".into(),Replacement::Bytes(insert_child(&cb,&cx,format!("<Override xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\" PartName=\"/{drawing_name}\" ContentType=\"application/vnd.openxmlformats-officedocument.drawing+xml\"/>").as_bytes(),vec![])?));
        }
    }
    Ok(plan)
}
fn remap_fragment(object: &Object, ids: &HashMap<String, String>) -> Result<Vec<u8>, String> {
    let xml = parse(&object.fragment)?;
    let mut edits = Vec::new();
    for node in &xml.nodes {
        if node
            .attrs
            .iter()
            .any(|(k, v)| (k.ends_with(":id") || k.ends_with(":embed")) && ids.contains_key(v))
        {
            let raw = std::str::from_utf8(&object.fragment[node.start..node.open_end])
                .map_err(|_| "CORRUPT")?;
            // Rewrite only the XML relation attribute, preserving every other object attribute.
            let mut reader = quick_xml::Reader::from_reader(raw.as_bytes());
            if let Event::Start(tag) | Event::Empty(tag) =
                reader.read_event().map_err(|_| "CORRUPT")?
            {
                let mut text = format!("<{}", node.name);
                for attr in tag.attributes() {
                    let attr = attr.map_err(|_| "CORRUPT")?;
                    let key = std::str::from_utf8(attr.key.as_ref()).map_err(|_| "CORRUPT")?;
                    let value = attr.unescape_value().map_err(|_| "CORRUPT")?;
                    text.push_str(&format!(
                        " {key}=\"{}\"",
                        escape(if key.ends_with(":id") || key.ends_with(":embed") {
                            ids.get(value.as_ref())
                                .map(String::as_str)
                                .unwrap_or(&value)
                        } else {
                            &value
                        })
                    ));
                }
                text.push_str(if node.open_end == node.end { "/>" } else { ">" });
                edits.push((node.start..node.open_end, text.into_bytes()));
            }
        }
    }
    replace(&object.fragment, edits)
}
pub(super) fn restore<R: Read + std::io::Seek>(
    plan: &Plan,
    archive: &mut zip::ZipArchive<R>,
    names: &[String],
    changes: &mut HashMap<String, Replacement>,
) -> Result<(), String> {
    if plan.is_empty() {
        return Ok(());
    }
    // Scan every XML part: copied markers and a marker moved to another document are ambiguity, not a match.
    let mut xmls = HashMap::new();
    for name in names.iter().filter(|n| n.ends_with(".xml")) {
        let bytes = read(archive, name)?;
        let xml = parse(&bytes)?;
        xmls.insert(name.clone(), (bytes, xml));
    }
    let mut edits: HashMap<String, Vec<(Range<usize>, Vec<u8>)>> = HashMap::new();
    let mut relationships: HashMap<String, Vec<u8>> = HashMap::new();
    let mut sheet_objects: HashMap<String, Vec<Vec<u8>>> = HashMap::new();
    let mut types = read(archive, "[Content_Types].xml")?;
    for object in &plan.objects {
        checkpoint()?;
        let mut matches = Vec::new();
        for (name, (bytes, xml)) in &xmls {
            for node in &xml.nodes {
                let found = match object.kind {
                    Kind::Word => {
                        node.local() == "bookmarkStart"
                            && node
                                .attrs
                                .iter()
                                .any(|(k, v)| k.ends_with(":name") && v == &object.marker)
                    }
                    _ => node.local() == "cNvPr" && node.attrs.get("name") == Some(&object.marker),
                };
                if found {
                    matches.push((name, bytes, xml, node));
                }
            }
        }
        if matches.len() != 1 {
            return Err(CONFLICT.into());
        }
        let (mapped_source, bytes, xml, identity) = matches[0];
        let (range, edit_source) = match object.kind {
            Kind::Word => {
                if mapped_source != &object.source {
                    return Err(CONFLICT.into());
                }
                let bid = validate_word_bookmark(bytes, identity, Some(&object.marker))?;
                let ends: Vec<_> = xml
                    .nodes
                    .iter()
                    .filter(|n| {
                        n.local() == "bookmarkEnd"
                            && n.attrs.iter().any(|(k, v)| k.ends_with(":id") && v == &bid)
                    })
                    .collect();
                if ends.len() != 1
                    || ends[0].parent != identity.parent
                    || ends[0].start <= identity.end
                {
                    return Err(CONFLICT.into());
                }
                if validate_word_bookmark(bytes, ends[0], None)? != bid {
                    return Err(CONFLICT.into());
                }
                let span = Node {
                    name: String::new(),
                    attrs: HashMap::new(),
                    parent: identity.parent,
                    start: identity.end,
                    open_end: identity.end,
                    close_start: ends[0].start,
                    end: ends[0].start,
                };
                validate_word_placeholder(bytes, xml, &span, object.word_extent.ok_or(CONFLICT)?)?;
                (identity.start..ends[0].end, object.source.clone())
            }
            Kind::Slide => {
                if mapped_source != &object.source {
                    return Err(CONFLICT.into());
                }
                let shape = ancestor(xml, identity, "sp").ok_or(CONFLICT)?;
                if child_text(bytes, xml, shape)? != LABEL {
                    return Err(CONFLICT.into());
                }
                (shape.range(), object.source.clone())
            }
            Kind::Sheet => {
                let shape = ancestor(xml, identity, "twoCellAnchor").ok_or(CONFLICT)?;
                if child_text(bytes, xml, shape)? != LABEL {
                    return Err(CONFLICT.into());
                }
                let rel_name = rels(&object.source)?;
                let rb = read(archive, &rel_name)?;
                let rx = parse(&rb)?;
                let ns = names.iter().cloned().collect();
                let matches: Vec<_> = rx
                    .nodes
                    .iter()
                    .filter(|n| {
                        n.local() == "Relationship"
                            && n.attrs
                                .get("type")
                                .is_some_and(|k| parts::relationship_is(k, "drawing"))
                            && n.attrs
                                .get("target")
                                .and_then(|t| {
                                    parts::relationship_target(&rel_name, t, &ns).ok().flatten()
                                })
                                .as_ref()
                                == Some(mapped_source)
                    })
                    .collect();
                let (_, sx) = xmls.get(&object.source).ok_or(CONFLICT)?;
                if matches.len() != 1
                    || !sx.nodes.iter().any(|n| {
                        n.local() == "drawing"
                            && id(n) == matches[0].attrs.get("id").map(String::as_str)
                    })
                {
                    return Err(CONFLICT.into());
                }
                (shape.range(), mapped_source.clone())
            }
        };
        let rel_name = rels(&object.source)?;
        if !relationships.contains_key(&rel_name) {
            relationships.insert(
                rel_name.clone(),
                if names.contains(&rel_name) {
                    read(archive, &rel_name)?
                } else {
                    format!("<Relationships xmlns=\"{REL_NS}\"/>").into_bytes()
                },
            );
        }
        let rel_bytes = relationships.get_mut(&rel_name).unwrap();
        let rel_xml = parse(rel_bytes)?;
        let mut i = 1;
        let new_id = loop {
            let id = format!("rIdNestCraftOle{i}");
            if !rel_xml.nodes.iter().any(|n| n.attrs.get("id") == Some(&id)) {
                break id;
            }
            i += 1;
        };
        if names.contains(&object.target) {
            return Err(CONFLICT.into());
        }
        let relation = format!(
            "<Relationship xmlns=\"{REL_NS}\" Id=\"{new_id}\" Type=\"{}\" Target=\"/{}\"/>",
            escape(object.relationship.get("type").ok_or(CONFLICT)?),
            escape(&object.target)
        );
        *rel_bytes = insert_child(rel_bytes, &rel_xml, relation.as_bytes(), vec![])?;
        let mut ids = HashMap::from([(
            object.relationship.get("id").ok_or(CONFLICT)?.clone(),
            new_id,
        )]);
        for (di, dep) in object.dependencies.iter().enumerate() {
            let dep_target =
                if names.contains(&dep.target) && read(archive, &dep.target)? == dep.bytes {
                    dep.target.clone()
                } else {
                    let ext = dep
                        .target
                        .rsplit_once('.')
                        .map(|(_, e)| e)
                        .ok_or(CONFLICT)?;
                    let root = object.source.split('/').next().ok_or(CONFLICT)?;
                    let target = format!(
                        "{root}/media/nestcraft-ole-{}-{di}.{ext}",
                        uuid::Uuid::new_v4().simple()
                    );
                    changes.insert(target.clone(), Replacement::Bytes(dep.bytes.clone()));
                    target
                };
            let rx = parse(rel_bytes)?;
            let mut index = 1;
            let dep_id = loop {
                let v = format!("rIdNestCraftOleImage{index}");
                if !rx.nodes.iter().any(|n| n.attrs.get("id") == Some(&v)) {
                    break v;
                }
                index += 1;
            };
            let rel = format!(
                "<Relationship xmlns=\"{REL_NS}\" Id=\"{dep_id}\" Type=\"{}\" Target=\"/{}\"/>",
                escape(&dep.kind),
                escape(&dep_target)
            );
            *rel_bytes = insert_child(rel_bytes, &rx, rel.as_bytes(), vec![])?;
            ids.insert(dep.id.clone(), dep_id);
            let tx = parse(&types)?;
            if !tx.nodes.iter().any(|n| {
                n.local() == "Override"
                    && n.attrs.get("partname") == Some(&format!("/{dep_target}"))
            }) {
                let d=format!("<Override xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\" PartName=\"/{}\" ContentType=\"{}\"/>",escape(&dep_target),escape(&dep.content_type));
                types = insert_child(&types, &tx, d.as_bytes(), vec![])?;
            }
        }
        let fragment = remap_fragment(object, &ids)?;
        let replacement = if matches!(object.kind, Kind::Sheet) {
            sheet_objects
                .entry(object.source.clone())
                .or_default()
                .push(fragment);
            Vec::new()
        } else {
            fragment
        };
        edits
            .entry(edit_source)
            .or_default()
            .push((range, replacement));
        changes.insert(
            object.target.clone(),
            Replacement::Bytes(object.bytes.clone()),
        );
        let tx = parse(&types)?;
        let declaration=format!("<Override xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\" PartName=\"/{}\" ContentType=\"application/vnd.openxmlformats-officedocument.oleObject\"/>",escape(&object.target));
        if tx.nodes.iter().any(|n| {
            n.local() == "Override"
                && n.attrs.get("partname") == Some(&format!("/{}", object.target))
        }) {
            return Err(CONFLICT.into());
        }
        types = insert_child(&types, &tx, declaration.as_bytes(), vec![])?;
    }
    for (name, list) in edits {
        let mut bytes = replace(&xmls.get(&name).ok_or(CONFLICT)?.0, list)?;
        if let Some(objects) = sheet_objects.remove(&name) {
            let xml = parse(&bytes)?;
            let content: Vec<u8> = objects.iter().flatten().copied().collect();
            if let Some(container) = xml.nodes.iter().find(|n| n.local() == "oleObjects") {
                let cx = Xml {
                    nodes: vec![container.clone()],
                    signature: None,
                    comparable_signature: None,
                };
                bytes = insert_child(&bytes, &cx, &content, vec![])?;
            } else {
                let child = [
                    format!("<oleObjects xmlns=\"{X}\">").as_bytes(),
                    content.as_slice(),
                    b"</oleObjects>",
                ]
                .concat();
                bytes = insert_child(&bytes, &xml, &child, vec![])?;
            }
        }
        changes.insert(name, Replacement::Bytes(bytes));
    }
    for (name, objects) in sheet_objects {
        let bytes = match changes.get(&name) {
            Some(Replacement::Bytes(b)) => b.clone(),
            _ => xmls.get(&name).ok_or(CONFLICT)?.0.clone(),
        };
        let xml = parse(&bytes)?;
        let content: Vec<u8> = objects.into_iter().flatten().collect();
        let restored = if let Some(container) = xml.nodes.iter().find(|n| n.local() == "oleObjects")
        {
            let cx = Xml {
                nodes: vec![container.clone()],
                signature: None,
                comparable_signature: None,
            };
            insert_child(&bytes, &cx, &content, vec![])?
        } else {
            insert_child(
                &bytes,
                &xml,
                &[
                    format!("<oleObjects xmlns=\"{X}\">").as_bytes(),
                    content.as_slice(),
                    b"</oleObjects>",
                ]
                .concat(),
                vec![],
            )?
        };
        changes.insert(name, Replacement::Bytes(restored));
    }
    for (name, bytes) in relationships {
        changes.insert(name, Replacement::Bytes(bytes));
    }
    changes.insert("[Content_Types].xml".into(), Replacement::Bytes(types));
    Ok(())
}

#[cfg(test)]
mod visual_guard_tests {
    use super::*;
    fn fixture(mode: u8) -> Vec<u8> {
        let placeholder = word_placeholder("NCOLE_unit", 1000000, [5334000, 787400]);
        let drawing_start = placeholder.find("<w:drawing>").unwrap();
        let drawing_end = placeholder.find("</w:drawing>").unwrap() + 12;
        let drawing = &placeholder[drawing_start..drawing_end];
        let fallback = format!(
            r##"<w:pict><v:shape o:spt="202" type="#_x0000_t202" style="width:420.00pt;height:62.00pt"><v:textbox><w:txbxContent><w:p><w:r><w:t>▣</w:t></w:r></w:p><w:p><w:r><w:t>{LABEL}</w:t></w:r></w:p><w:p><w:r><w:t>{DETAIL}</w:t></w:r></w:p></w:txbxContent></v:textbox></v:shape></w:pict>"##
        );
        let content = if mode == 0 {
            placeholder
        } else {
            let mut fallback = fallback;
            let mut choice = drawing.to_string();
            match mode {
                2 => fallback = fallback.replace(DETAIL, "Changed fallback detail"),
                3 => choice = choice.replace("<wps:wsp>", "<wps:wsp><r:Reference/>"),
                4 => choice = choice.replace("<wps:wsp>", "<wps:wsp><wps:foreignObject/>"),
                5 => choice = choice.replace("cx=\"5334000\"", "cx=\"5334001\""),
                6 => choice = choice.replace("<wps:wsp>", "<wps:wsp r:embed=\"image-ref\">"),
                7 => {
                    fallback = fallback
                        .replace("<v:textbox>", "<v:textbox><w:r><w:t>extra text</w:t></w:r>")
                }
                8 => choice = choice.replace("<wps:wsp>", "<wps:wsp><wps:wsp/>"),
                11 => choice=choice.replace("<wps:spPr>","<wps:spPr bwMode=\"auto\">").replace("<w:tblPr>","<w:tblPr><w:tblLook w:val=\"04A0\" w:firstRow=\"1\" w:lastRow=\"0\" w:firstColumn=\"1\" w:lastColumn=\"0\" w:noHBand=\"0\" w:noVBand=\"1\"/>").replace("<w:tcPr>","<w:tcPr><w:tcBorders></w:tcBorders>").replace("<w:pPr>","<w:pPr><w:ind/>"),
                12 => choice=choice.replace("<wps:spPr>","<wps:spPr bwMode=\"javascript:invalid\">"),
                13 => choice=choice.replace("<wps:spPr>","<wps:spPr r:bwMode=\"auto\">"),
                14 => choice=choice.replace("<wps:txbx>","<wps:txbx bwMode=\"auto\">"),
                15 => choice=choice.replace("<w:tblPr>","<w:tblPr><w:tblLook w:val=\"unknown\"/>"),
                16 => choice=choice.replace("<w:tcPr>","<w:tcPr><w:tcBorders><r:Reference/></w:tcBorders>"),
                17 => choice=choice.replace("<wps:spPr>","<wps:spPr bwMode=\"auto\" r:embed=\"ref\">"),
                _ => {}
            }
            let requires = if mode == 9 { "unknown" } else { "wpg" };
            format!("<w:bookmarkStart w:id=\"1000000\" w:name=\"NCOLE_unit\"/><w:r><mc:AlternateContent><mc:Choice Requires=\"{requires}\">{choice}</mc:Choice><mc:Fallback>{fallback}</mc:Fallback></mc:AlternateContent></w:r><w:bookmarkEnd w:id=\"1000000\"/>")
        };
        let namespace = if mode == 10 {
            "urn:wrong:compat"
        } else {
            "http://schemas.openxmlformats.org/markup-compatibility/2006"
        };
        format!("<w:document xmlns:w=\"{W}\" xmlns:mc=\"{namespace}\" xmlns:wp=\"http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing\" xmlns:a=\"{A}\" xmlns:wps=\"http://schemas.microsoft.com/office/word/2010/wordprocessingShape\" xmlns:wpg=\"http://schemas.microsoft.com/office/word/2010/wordprocessingGroup\" xmlns:v=\"urn:schemas-microsoft-com:vml\" xmlns:o=\"urn:schemas-microsoft-com:office:office\" xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\"><w:body><w:p>{content}</w:p></w:body></w:document>").into_bytes()
    }
    fn validate(mode: u8) -> Result<(), String> {
        let bytes = fixture(mode);
        let xml = parse(&bytes)?;
        let start = xml
            .nodes
            .iter()
            .find(|n| n.local() == "bookmarkStart")
            .unwrap();
        let end = xml
            .nodes
            .iter()
            .find(|n| n.local() == "bookmarkEnd")
            .unwrap();
        let span = Node {
            name: String::new(),
            attrs: HashMap::new(),
            parent: start.parent,
            start: start.end,
            open_end: start.end,
            close_start: end.start,
            end: end.start,
        };
        validate_word_placeholder(&bytes, &xml, &span, [5334000, 787400])
    }
    #[test]
    fn visual_plain_static_shape_is_strictly_valid() {
        validate(0).unwrap();
    }
    #[test]
    fn visual_equivalent_static_choice_fallback_is_strictly_valid() {
        validate(1).unwrap();
    }
    #[test]
    fn visual_changed_detail_or_extra_text_is_rejected() {
        for mode in [2, 7] {
            assert!(validate(mode).is_err(), "mode {mode}");
        }
    }
    #[test]
    fn visual_foreign_namespace_or_reference_is_rejected() {
        for mode in [3, 4, 6, 9, 10] {
            assert!(validate(mode).is_err(), "mode {mode}");
        }
    }
    #[test]
    fn visual_changed_extent_is_rejected() {
        assert!(validate(5).is_err());
    }
    #[test]
    fn visual_real_static_normalization_is_context_bound() {
        validate(11).unwrap();
    }
    #[test]
    fn visual_normalization_unknown_value_namespace_parent_and_reference_are_rejected() {
        for mode in [12, 13, 14, 15, 16, 17] {
            assert!(validate(mode).is_err(), "mode {mode}");
        }
    }
    #[test]
    fn visual_multiple_shapes_are_rejected() {
        assert!(validate(8).is_err());
    }
}
