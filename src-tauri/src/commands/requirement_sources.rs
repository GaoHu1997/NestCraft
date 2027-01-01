//! CR045/CR107：完整需求源清单与磁盘权威义务，不依赖索引投影的完整性。
use super::requirement_scan::Fingerprint;
use super::semantics::acceptance_criteria_with_issues;
use super::{parse_scenarios, RequirementCriterion, RequirementScenario};
use crate::models::RequirementNode;
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    path::{Path, PathBuf},
};

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RequirementSource {
    pub source_uri: String,
    pub node: Option<RequirementNode>,
    pub error: Option<String>,
    pub warning: Option<String>,
    pub relative_uri: String,
    pub document_hash: Option<String>,
    pub metadata_origin: String,
    pub acceptance_criteria: Vec<RequirementCriterion>,
    pub scenarios: Vec<RequirementScenario>,
    pub issues: Vec<String>,
}
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RequirementSources {
    pub root_uri: String,
    pub sources: Vec<RequirementSource>,
    pub warnings: Vec<String>,
    /// Enumeration/byte-read completeness. Semantic readiness is a separate manifest result.
    pub complete: bool,
    pub manifest_hash: String,
}
fn inferred_id(path: &Path) -> Option<String> {
    let stem = path.file_stem()?.to_str()?;
    let mut parts = stem.split('-');
    let prefix = parts.next()?;
    let number = parts.next()?;
    if !["VISION", "EPIC", "FEAT", "STORY", "BUG"].contains(&prefix)
        || number.is_empty()
        || !number.chars().all(|c| c.is_ascii_digit())
    {
        return None;
    }
    Some(format!("{}-{}", prefix, number))
}
fn kind_from_id(id: &str) -> &'static str {
    if id.starts_with("VISION-") {
        "vision"
    } else if id.starts_with("EPIC-") {
        "epic"
    } else if id.starts_with("FEAT-") {
        "feature"
    } else if id.starts_with("BUG-") {
        "bug"
    } else {
        "story"
    }
}
fn source_node(path: &Path, text: &str) -> Option<RequirementNode> {
    let fm = super::parse_front_matter(text);
    let id = fm
        .get("id")
        .filter(|id| !id.is_empty())
        .cloned()
        .or_else(|| inferred_id(path))?;
    let kind = fm
        .get("type")
        .or_else(|| fm.get("kind"))
        .map(|kind| kind.to_ascii_lowercase())
        .unwrap_or_else(|| kind_from_id(&id).into());
    if !["vision", "epic", "feature", "story", "bug"].contains(&kind.as_str()) {
        return None;
    }
    let heading = text
        .lines()
        .find_map(|line| line.strip_prefix("# "))
        .map(str::trim);
    Some(RequirementNode {
        entity_id: id,
        kind,
        parent_id: fm.get("parent").filter(|value| !value.is_empty()).cloned(),
        title: fm
            .get("title")
            .cloned()
            .or_else(|| heading.map(str::to_string))
            .unwrap_or_else(|| {
                path.file_stem()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .to_string()
            }),
        status: fm.get("status").cloned(),
        owner: fm.get("owner").cloned(),
        source_uri: path.to_string_lossy().to_string(),
        children: vec![],
    })
}
fn safe_file(root: &Path, path: &Path, plan_only: bool) -> Result<PathBuf, String> {
    let canonical_root = std::fs::canonicalize(root).map_err(|_| "项目目录不可访问")?;
    #[cfg(windows)]
    fn lexical_path(path: &Path) -> PathBuf {
        let text = path.to_string_lossy();
        if let Some(unc) = text.strip_prefix(r"\\?\UNC\") {
            PathBuf::from(format!(r"\\{unc}"))
        } else {
            PathBuf::from(text.strip_prefix(r"\\?\").unwrap_or(&text))
        }
    }
    #[cfg(not(windows))]
    fn lexical_path(path: &Path) -> PathBuf {
        path.to_path_buf()
    }
    let lexical_root = lexical_path(&canonical_root);
    let candidate = if path.is_absolute() {
        // 绝对路径可能来自 8.3 短名（如 CI 的 RUNNER~1）或大小写别名；存在时先
        // 解析为真实路径，避免与 canonical_root 的纯词法差异被误判为“路径越界”。
        match std::fs::canonicalize(path) {
            Ok(resolved) => lexical_path(&resolved),
            Err(_) => lexical_path(path),
        }
    } else {
        lexical_root.join(path)
    };
    let relative = candidate
        .strip_prefix(&lexical_root)
        .map_err(|_| "需求源路径越界")?;
    if relative
        .components()
        .any(|component| !matches!(component, std::path::Component::Normal(_)))
    {
        return Err("需求源路径包含非法相对段".into());
    }
    let mut current = lexical_root;
    for component in relative.components() {
        current.push(component);
        if std::fs::symlink_metadata(&current)
            .map_err(|error| format!("源不可访问：{error}"))?
            .file_type()
            .is_symlink()
        {
            return Err("源路径包含符号链接".into());
        }
    }
    let checked = std::fs::canonicalize(&candidate).map_err(|error| error.to_string())?;
    if !checked.starts_with(&canonical_root)
        || (plan_only && !checked.starts_with(canonical_root.join("docs/Plan")))
    {
        return Err("需求源必须位于项目 docs/Plan 内".into());
    }
    let metadata = std::fs::metadata(&checked).map_err(|error| error.to_string())?;
    if !metadata.is_file() {
        return Err("源不是普通文件".into());
    }
    if metadata.len() > 1024 * 1024 {
        return Err("需求源超过1MiB，未读取；清单仍保留".into());
    }
    Ok(checked)
}

fn source_from_text(path: &Path, relative_uri: String, text: &str) -> RequirementSource {
    let node = source_node(path, text);
    let fm = super::parse_front_matter(text);
    let metadata_origin = if fm.get("id").map(|id| !id.is_empty()).unwrap_or(false) {
        "front-matter"
    } else if node.is_some() {
        "filename"
    } else {
        "unidentified"
    };
    let warning = if node.is_none() {
        Some("文档无可识别稳定需求编号；可读原文，不推断父项".into())
    } else if metadata_origin == "filename" {
        Some("编号由文件名读取；未自动推断父项或状态".into())
    } else {
        None
    };
    let (criteria, mut issues) = acceptance_criteria_with_issues(text);
    let mut ids = HashSet::new();
    if criteria.iter().any(|criterion| !ids.insert(&criterion.id)) {
        issues.push("验收标准编号重复".into());
    }
    let scenarios = match parse_scenarios(
        node.as_ref().map(|node| node.entity_id.as_str()),
        text,
        &criteria,
    ) {
        Ok(scenarios) => scenarios,
        Err(error) => {
            issues.push(error);
            Vec::new()
        }
    };
    if let Some(node) = &node {
        if node.kind != kind_from_id(&node.entity_id) {
            issues.push(format!(
                "编号 {} 与类型 {} 不一致",
                node.entity_id, node.kind
            ));
        }
    }
    RequirementSource {
        source_uri: path.to_string_lossy().to_string(),
        node,
        error: None,
        warning,
        relative_uri,
        document_hash: Some(super::document_hash(text)),
        metadata_origin: metadata_origin.into(),
        acceptance_criteria: criteria,
        scenarios,
        issues,
    }
}

/// CR-190：源清单指纹缓存。指纹 = 每篇文档相对路径 + 修改时间 + 字节数；
/// 磁盘未变化时直接复用上次完整结果，不再逐篇读盘、解析 AC/场景与重复序列化。
struct ManifestCacheEntry {
    fingerprint: Fingerprint,
    sources: RequirementSources,
}
static SOURCES_CACHE: std::sync::OnceLock<std::sync::Mutex<HashMap<String, ManifestCacheEntry>>> =
    std::sync::OnceLock::new();

struct SourceFile {
    path: PathBuf,
    uri: String,
    relative_uri: String,
}

/// 只枚举并采集指纹，不做任何文件内容读取；安全校验（链接/重解析点拒绝、深度、
/// 条目与文件上限）与逐篇读取时保持一致。
fn enumerate_sources(
    root: &Path,
    plan_dir: &Path,
) -> Result<(Vec<SourceFile>, Fingerprint), String> {
    let mut files: Vec<SourceFile> = Vec::new();
    let mut fingerprint: Fingerprint = Vec::new();
    for (visited, result) in walkdir::WalkDir::new(plan_dir)
        .follow_links(false)
        .into_iter()
        .enumerate()
    {
        if visited >= super::requirement_scan::MAX_VISITED {
            return Err("REQUIREMENTS_ENTRY_LIMIT: 需求目录条目过多".into());
        }
        let entry =
            result.map_err(|error| format!("REQUIREMENTS_UNREADABLE: 源目录读取失败：{error}"))?;
        if entry.depth() > 12 {
            return Err("REQUIREMENTS_DEPTH_LIMIT: 需求源目录超过12层".into());
        }
        let path = entry.path();
        let metadata =
            std::fs::symlink_metadata(path).map_err(|e| format!("REQUIREMENTS_UNREADABLE: {e}"))?;
        if crate::commands::fs::guard::reparse(&metadata) {
            return Err(format!(
                "REQUIREMENTS_PATH_LINK: 不读取链接或重解析点：{}",
                path.display()
            ));
        }
        if !entry.file_type().is_file()
            || !path
                .extension()
                .and_then(|x| x.to_str())
                .map(|x| x.eq_ignore_ascii_case("md") || x.eq_ignore_ascii_case("markdown"))
                .unwrap_or(false)
        {
            continue;
        }
        if files.len() >= super::requirement_scan::MAX_FILES {
            return Err("REQUIREMENTS_FILE_LIMIT: 源清单超过5000文件，未发布不完整结果".into());
        }
        let uri = path.to_string_lossy().to_string();
        let relative_uri = path
            .strip_prefix(root)
            .map_err(|_| "REQUIREMENTS_PATH_INVALID: 需求源不在项目根目录内")?
            .to_string_lossy()
            .replace('\\', "/");
        let (mtime, size) = super::requirement_scan::file_stats(&metadata);
        fingerprint.push((relative_uri.clone(), mtime, size));
        files.push(SourceFile {
            path: path.to_path_buf(),
            uri,
            relative_uri,
        });
    }
    files.sort_by(|a, b| a.relative_uri.cmp(&b.relative_uri));
    fingerprint.sort_by(|a, b| a.0.cmp(&b.0));
    Ok((files, fingerprint))
}

fn unreadable_source(uri: String, relative_uri: String, error: String) -> RequirementSource {
    RequirementSource {
        source_uri: uri,
        node: None,
        error: Some(error),
        warning: None,
        relative_uri,
        document_hash: None,
        metadata_origin: "unreadable".into(),
        acceptance_criteria: Vec::new(),
        scenarios: Vec::new(),
        issues: Vec::new(),
    }
}

pub fn collect_requirement_sources(root: &Path) -> Result<RequirementSources, String> {
    collect_requirement_sources_with_fingerprint(root).map(|(sources, _)| sources)
}

fn collect_requirement_sources_with_fingerprint(
    root: &Path,
) -> Result<(RequirementSources, Fingerprint), String> {
    let pinned = super::requirement_scan::plan_scope(root)?;
    let root = match &pinned {
        Some(plan) => plan.root.clone(),
        None => std::fs::canonicalize(root).map_err(|e| format!("项目目录不可访问：{e}"))?,
    };
    let mut out = RequirementSources {
        root_uri: root.to_string_lossy().to_string(),
        sources: vec![],
        warnings: vec![],
        complete: true,
        manifest_hash: String::new(),
    };
    let Some(pinned) = pinned else {
        out.warnings
            .push("项目尚无 docs/Plan 目录；需求全集未知".into());
        out.complete = false;
        out.manifest_hash = super::document_hash("missing:docs/Plan");
        return Ok((out, Vec::new()));
    };
    let (files, fingerprint) = enumerate_sources(&root, &pinned.path)?;
    let cache_key = root.to_string_lossy().to_string();
    if let Ok(cache) = SOURCES_CACHE.get_or_init(Default::default).lock() {
        if let Some(hit) = cache.get(&cache_key) {
            if hit.fingerprint == fingerprint {
                pinned.verify()?;
                return Ok((hit.sources.clone(), fingerprint));
            }
        }
    }
    let mut response_bytes = 2usize;
    let mut index = 0usize;
    while index < files.len() {
        let dir_path = files[index]
            .path
            .parent()
            .ok_or("REQUIREMENTS_PATH_INVALID")?
            .to_path_buf();
        let mut end = index;
        while end < files.len() && files[end].path.parent() == Some(dir_path.as_path()) {
            end += 1;
        }
        // CR-190：同一目录的文档共享一次祖先句柄钉扎；文件读取仍拒绝重解析点。
        match super::requirement_scan::PinnedDir::open(&root, &dir_path) {
            Ok(dir) => {
                for file in &files[index..end] {
                    match dir.read(&file.path) {
                        Ok(text) => out.sources.push(source_from_text(
                            &file.path,
                            file.relative_uri.clone(),
                            &text,
                        )),
                        Err(error) => {
                            out.complete = false;
                            out.sources.push(unreadable_source(
                                file.uri.clone(),
                                file.relative_uri.clone(),
                                error,
                            ));
                        }
                    }
                    response_bytes +=
                        super::requirement_scan::response_bytes(out.sources.last().unwrap())? + 1;
                    if response_bytes > super::requirement_scan::MAX_RESPONSE {
                        return Err("REQUIREMENTS_RESPONSE_LIMIT: 需求源清单响应过大".into());
                    }
                }
                dir.verify()?;
            }
            Err(error) => {
                out.complete = false;
                for file in &files[index..end] {
                    out.sources.push(unreadable_source(
                        file.uri.clone(),
                        file.relative_uri.clone(),
                        error.clone(),
                    ));
                    response_bytes +=
                        super::requirement_scan::response_bytes(out.sources.last().unwrap())? + 1;
                    if response_bytes > super::requirement_scan::MAX_RESPONSE {
                        return Err("REQUIREMENTS_RESPONSE_LIMIT: 需求源清单响应过大".into());
                    }
                }
            }
        }
        index = end;
    }
    let mut ids = HashMap::<String, Vec<usize>>::new();
    for (index, source) in out.sources.iter().enumerate() {
        if let Some(node) = &source.node {
            ids.entry(node.entity_id.clone()).or_default().push(index);
        }
    }
    for (id, entries) in &ids {
        if entries.len() > 1 {
            for index in entries {
                let error = format!("需求编号冲突：{} 对应多个源文件", id);
                out.sources[*index].issues.push(error.clone());
                out.sources[*index].error = Some(error);
            }
        }
    }
    let parents: HashMap<String, Vec<(Option<String>, String)>> = out
        .sources
        .iter()
        .filter_map(|source| {
            source.node.as_ref().map(|node| {
                (
                    node.entity_id.clone(),
                    (node.parent_id.clone(), node.kind.clone()),
                )
            })
        })
        .fold(
            HashMap::<String, Vec<(Option<String>, String)>>::new(),
            |mut map, (id, node)| {
                map.entry(id).or_default().push(node);
                map
            },
        );
    for source in &mut out.sources {
        let Some(node) = &source.node else {
            continue;
        };
        if let Some(parent) = &node.parent_id {
            let parent_kind = out_kind(&parents, parent);
            let valid = match node.kind.as_str() {
                "vision" => false,
                "epic" => parent_kind == Some("vision"),
                "feature" => parent_kind == Some("epic"),
                "story" | "bug" => parent_kind == Some("feature"),
                _ => false,
            };
            if !valid {
                source.issues.push(format!(
                    "父项 {parent} 缺失或类型不符合 {} 的单一父项规则",
                    node.kind
                ));
            }
        } else if matches!(node.kind.as_str(), "feature" | "story" | "bug") {
            source
                .issues
                .push("父项未声明，归属未知；不自动推断".into());
        }
        let mut seen = HashSet::new();
        let mut next = Some(node.entity_id.clone());
        while let Some(id) = next {
            if !seen.insert(id.clone()) {
                source.error = Some("源父项关系成环；保留源文件，不隐藏节点".into());
                source.issues.push("源父项关系成环".into());
                break;
            }
            next = parents
                .get(&id)
                .and_then(|matches| (matches.len() == 1).then(|| matches[0].0.clone()).flatten());
            if let Some(parent) = &next {
                if !parents.contains_key(parent) {
                    source.warning = Some(format!("父项{}缺源；保留孤立节点", parent));
                    break;
                }
            }
        }
    }
    let facts: Vec<_> = out
        .sources
        .iter()
        .map(|source| {
            (
                &source.relative_uri,
                &source.document_hash,
                &source.error,
                &source.issues,
            )
        })
        .collect();
    out.manifest_hash = super::document_hash(
        &serde_json::to_string(&(2, out.complete, facts)).map_err(|error| error.to_string())?,
    );
    pinned.verify()?;
    super::requirement_scan::response_budget(&out)?;
    // CR-190：只缓存完整读取的结果；读取失败/不完整下次仍完整重扫。
    if out.complete {
        if let Ok(mut cache) = SOURCES_CACHE.get_or_init(Default::default).lock() {
            cache.insert(
                cache_key,
                ManifestCacheEntry {
                    fingerprint: fingerprint.clone(),
                    sources: out.clone(),
                },
            );
        }
    }
    Ok((out, fingerprint))
}

fn out_kind<'a>(
    parents: &'a HashMap<String, Vec<(Option<String>, String)>>,
    id: &str,
) -> Option<&'a str> {
    let matches = parents.get(id)?;
    if matches.len() == 1 {
        Some(matches[0].1.as_str())
    } else {
        None
    }
}

pub fn requirement_sources_for_project(
    conn: &rusqlite::Connection,
    project_id: &str,
) -> Result<RequirementSources, String> {
    let root: String = conn
        .query_row(
            "SELECT rootUri FROM project WHERE id=?1",
            [project_id],
            |row| row.get(0),
        )
        .map_err(|_| "项目不存在")?;
    collect_requirement_sources(Path::new(&root))
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RequirementSourceContent {
    pub content: String,
    pub document_hash: String,
    pub source: RequirementSource,
}

pub fn read_requirement_source(
    root: &Path,
    source_uri: &str,
    expected_document_hash: Option<&str>,
) -> Result<RequirementSourceContent, String> {
    let checked = safe_file(root, Path::new(source_uri), true)?;
    let content = std::fs::read_to_string(&checked).map_err(|error| error.to_string())?;
    let document_hash = super::document_hash(&content);
    if expected_document_hash.is_some_and(|expected| expected != document_hash) {
        return Err(format!(
            "DOCUMENT_CHANGED: 原件已变化（{document_hash}），请重新读取"
        ));
    }
    let root = std::fs::canonicalize(root).map_err(|error| error.to_string())?;
    let relative = checked
        .strip_prefix(root)
        .map_err(|_| "源越界")?
        .to_string_lossy()
        .replace('\\', "/");
    let source = source_from_text(&checked, relative, &content);
    Ok(RequirementSourceContent {
        content,
        document_hash,
        source,
    })
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RequirementFrozenSource {
    pub source_uri: String,
    pub relative_uri: String,
    pub source_hash: String,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RequirementObligation {
    pub obligation_id: String,
    pub owner_story_id: String,
    pub kind: String,
    pub source_uri: String,
    pub source_hash: String,
    pub line: usize,
    pub text: String,
    pub item_hash: String,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RequirementFeatureManifest {
    pub feature_id: String,
    pub manifest_hash: String,
    pub complete: bool,
    pub ready: bool,
    pub stories: Vec<RequirementSource>,
    pub obligations: Vec<RequirementObligation>,
    pub frozen_sources: Vec<RequirementFrozenSource>,
    pub blocking_issues: Vec<String>,
}

/// Independent authority denominator. The caller must compare every obligation, not a self-reported subset.
/// CR-190：特性清单编译结果缓存。命中条件 = 全部 `docs/Plan` 文档指纹一致，
/// 且所有冻结源（Feature／Story／祖先、设计引用文档、AGENTS.md）的 `(mtime, size)` 一致。
/// 只缓存 `ready == true` 的清单，避免把「引用文件缺失」这类阻断状态缓存成过期结论。
struct FeatureCacheEntry {
    plan_fingerprint: Fingerprint,
    frozen_stats: Vec<(String, Option<(u64, u64)>)>,
    manifest: RequirementFeatureManifest,
}
static FEATURE_CACHE: std::sync::OnceLock<std::sync::Mutex<HashMap<String, FeatureCacheEntry>>> =
    std::sync::OnceLock::new();

fn path_stats(path: &str) -> Option<(u64, u64)> {
    std::fs::symlink_metadata(path)
        .ok()
        .map(|meta| super::requirement_scan::file_stats(&meta))
}

pub fn compile_feature_manifest(
    root: &Path,
    feature_id: &str,
) -> Result<RequirementFeatureManifest, String> {
    let (sources, plan_fingerprint) = collect_requirement_sources_with_fingerprint(root)?;
    let cache_key = format!("{}\u{0}{feature_id}", sources.root_uri);
    if let Ok(cache) = FEATURE_CACHE.get_or_init(Default::default).lock() {
        if let Some(hit) = cache.get(&cache_key) {
            if hit.plan_fingerprint == plan_fingerprint
                && hit
                    .frozen_stats
                    .iter()
                    .all(|(path, expected)| path_stats(path) == *expected)
            {
                return Ok(hit.manifest.clone());
            }
        }
    }
    let manifest = compile_feature_manifest_from(&sources, feature_id)?;
    if manifest.ready {
        let frozen_stats: Vec<(String, Option<(u64, u64)>)> = manifest
            .frozen_sources
            .iter()
            .map(|source| (source.source_uri.clone(), path_stats(&source.source_uri)))
            .collect();
        if let Ok(mut cache) = FEATURE_CACHE.get_or_init(Default::default).lock() {
            cache.insert(
                cache_key,
                FeatureCacheEntry {
                    plan_fingerprint,
                    frozen_stats,
                    manifest: manifest.clone(),
                },
            );
        }
    }
    Ok(manifest)
}

fn compile_feature_manifest_from(
    sources: &RequirementSources,
    feature_id: &str,
) -> Result<RequirementFeatureManifest, String> {
    let root = PathBuf::from(&sources.root_uri);
    let mut blocking = Vec::new();
    if !sources.complete {
        blocking.push("需求源枚举或读取不完整".into());
    }
    let features: Vec<_> = sources
        .sources
        .iter()
        .filter(|source| {
            source
                .node
                .as_ref()
                .is_some_and(|node| node.entity_id == feature_id && node.kind == "feature")
        })
        .collect();
    if features.len() != 1 {
        blocking.push(format!("特性 {feature_id} 缺源或编号不唯一"));
    }
    // Unknown story ownership can hide a member of this Feature: never guess or silently omit it.
    for source in &sources.sources {
        if let Some(node) = &source.node {
            if matches!(node.kind.as_str(), "story" | "bug") && node.parent_id.is_none() {
                blocking.push(format!("{} 归属未知，无法证明特性全集完整", node.entity_id));
            }
        } else {
            blocking.push(format!(
                "{} 未识别需求元信息，无法证明全集完整",
                source.relative_uri
            ));
        }
        if source.error.is_some() {
            blocking.push(format!(
                "{}：{}",
                source.relative_uri,
                source.error.as_deref().unwrap()
            ));
        }
    }
    let stories: Vec<_> = sources
        .sources
        .iter()
        .filter(|source| {
            source.node.as_ref().is_some_and(|node| {
                matches!(node.kind.as_str(), "story" | "bug")
                    && node.parent_id.as_deref() == Some(feature_id)
            })
        })
        .cloned()
        .collect();
    if stories.is_empty() {
        blocking.push(format!(
            "{feature_id} 没有显式归属的 Story，不能以空全集放行"
        ));
    }
    let mut frozen = BTreeMap::<String, RequirementFrozenSource>::new();
    let mut obligations = Vec::new();
    let mut all_ids = HashSet::new();
    for source in features.iter().copied().chain(stories.iter()) {
        for issue in &source.issues {
            blocking.push(format!("{}：{issue}", source.relative_uri));
        }
        if let Some(hash) = &source.document_hash {
            frozen.insert(
                source.relative_uri.clone(),
                RequirementFrozenSource {
                    source_uri: source.source_uri.clone(),
                    relative_uri: source.relative_uri.clone(),
                    source_hash: hash.clone(),
                },
            );
        }
    }
    // Freeze every declared parent chain of the target Feature; ancestors are part of its scope context.
    if let Some(feature) = features.first().and_then(|source| source.node.as_ref()) {
        let by_id: HashMap<&str, &RequirementSource> = sources
            .sources
            .iter()
            .filter_map(|source| {
                source
                    .node
                    .as_ref()
                    .map(|node| (node.entity_id.as_str(), source))
            })
            .collect();
        let mut parent = feature.parent_id.as_deref();
        let mut seen = HashSet::new();
        while let Some(id) = parent {
            if !seen.insert(id) {
                blocking.push(format!("{feature_id} 的父项链成环"));
                break;
            }
            let Some(source) = by_id.get(id).copied() else {
                blocking.push(format!("{feature_id} 的祖先 {id} 缺源，无法冻结范围依据"));
                break;
            };
            let Some(hash) = source.document_hash.as_deref() else {
                blocking.push(format!("{id} 的原件不可读，无法冻结范围依据"));
                break;
            };
            for issue in &source.issues {
                blocking.push(format!("{}：{issue}", source.relative_uri));
            }
            frozen.insert(
                source.relative_uri.clone(),
                RequirementFrozenSource {
                    source_uri: source.source_uri.clone(),
                    relative_uri: source.relative_uri.clone(),
                    source_hash: hash.into(),
                },
            );
            parent = source
                .node
                .as_ref()
                .and_then(|node| node.parent_id.as_deref());
        }
    }
    for source in &stories {
        let story = &source.node.as_ref().unwrap().entity_id;
        let hash = source.document_hash.as_deref().unwrap_or("");
        if source.acceptance_criteria.is_empty() {
            blocking.push(format!("{story} 未定义 AC"));
        }
        if source.scenarios.is_empty() {
            blocking.push(format!("{story} 未提供可编译的结构化场景"));
        }
        for criterion in &source.acceptance_criteria {
            if !all_ids.insert(criterion.id.clone()) {
                blocking.push(format!("义务编号重复 {}", criterion.id));
            }
            obligations.push(RequirementObligation {
                obligation_id: criterion.id.clone(),
                owner_story_id: story.clone(),
                kind: "ac".into(),
                source_uri: source.source_uri.clone(),
                source_hash: hash.into(),
                line: criterion.line,
                text: criterion.text.clone(),
                item_hash: super::document_hash(&format!(
                    "{}\0{}\0{}",
                    criterion.id, hash, criterion.text
                )),
            });
            if !source
                .scenarios
                .iter()
                .any(|scenario| scenario.acceptance_criteria.contains(&criterion.id))
            {
                blocking.push(format!("{story} 的 {} 没有场景覆盖", criterion.id));
            }
        }
        /* CR-163：原实现把 `read_requirement_source` 放在场景循环内，每个场景都重跑
         * 一次路径安全校验 + 全文读取 + SHA-256，只为用行号定位。改为整篇只读一次。 */
        let source_body = if source.scenarios.is_empty() {
            None
        } else {
            Some(read_requirement_source(&root, &source.source_uri, Some(hash))?.content)
        };
        for scenario in &source.scenarios {
            if !all_ids.insert(scenario.id.clone()) {
                blocking.push(format!("义务编号重复 {}", scenario.id));
            }
            let text = serde_json::to_string(scenario).map_err(|error| error.to_string())?;
            let line = source_body
                .as_deref()
                .unwrap_or_default()
                .lines()
                .position(|line| line.contains(&format!("\"{}\"", scenario.id)))
                .map(|line| line + 1)
                .unwrap_or(1);
            obligations.push(RequirementObligation {
                obligation_id: scenario.id.clone(),
                owner_story_id: story.clone(),
                kind: "scenario".into(),
                source_uri: source.source_uri.clone(),
                source_hash: hash.into(),
                line,
                item_hash: super::document_hash(&format!("{}\0{}\0{}", scenario.id, hash, text)),
                text,
            });
            for design in [
                &scenario.design.ui,
                &scenario.design.lld,
                &scenario.design.db,
            ] {
                for reference in &design.refs {
                    let file = reference.split('#').next().unwrap_or("");
                    let path = Path::new(file);
                    let checked = safe_file(&root, path, false).and_then(|path| {
                        if !path.starts_with(root.join("docs"))
                            || path.starts_with(root.join("docs/参考"))
                            || path.starts_with(root.join("docs/tmp"))
                        {
                            return Err("设计义务引用必须是项目正式 docs 原件".into());
                        }
                        Ok(path)
                    });
                    match checked.and_then(|checked| {
                        std::fs::read_to_string(&checked)
                            .map(|text| (checked, text))
                            .map_err(|error| error.to_string())
                    }) {
                        Ok((path, text)) => {
                            let relative = path
                                .strip_prefix(&root)
                                .unwrap()
                                .to_string_lossy()
                                .replace('\\', "/");
                            frozen.insert(
                                relative.clone(),
                                RequirementFrozenSource {
                                    source_uri: path.to_string_lossy().to_string(),
                                    relative_uri: relative,
                                    source_hash: super::document_hash(&text),
                                },
                            );
                        }
                        Err(error) => blocking.push(format!(
                            "{} 的设计源 {reference} 不可冻结：{error}",
                            scenario.id
                        )),
                    }
                }
            }
        }
    }
    match safe_file(&root, &root.join("AGENTS.md"), false)
        .and_then(|path| std::fs::read_to_string(path).map_err(|error| error.to_string()))
    {
        Ok(text) => {
            frozen.insert(
                "AGENTS.md".into(),
                RequirementFrozenSource {
                    source_uri: root.join("AGENTS.md").to_string_lossy().to_string(),
                    relative_uri: "AGENTS.md".into(),
                    source_hash: super::document_hash(&text),
                },
            );
        }
        Err(error) => blocking.push(format!("项目执行规则原件缺失：{error}")),
    }
    obligations.sort_by(|a, b| a.obligation_id.cmp(&b.obligation_id));
    blocking.sort();
    blocking.dedup();
    let frozen_sources: Vec<_> = frozen.into_values().collect();
    let relative_facts: Vec<_> = frozen_sources
        .iter()
        .map(|source| (&source.relative_uri, &source.source_hash))
        .collect();
    let obligation_facts: Vec<_> = obligations
        .iter()
        .map(|obligation| {
            (
                &obligation.obligation_id,
                &obligation.owner_story_id,
                &obligation.item_hash,
            )
        })
        .collect();
    let manifest_hash = super::document_hash(
        &serde_json::to_string(&(
            1,
            feature_id,
            &sources.manifest_hash,
            relative_facts,
            obligation_facts,
            &blocking,
        ))
        .map_err(|error| error.to_string())?,
    );
    Ok(RequirementFeatureManifest {
        feature_id: feature_id.into(),
        manifest_hash,
        complete: sources.complete,
        ready: blocking.is_empty(),
        stories,
        obligations,
        frozen_sources,
        blocking_issues: blocking,
    })
}
pub fn read_requirement_sources(project_id: String) -> Result<RequirementSources, String> {
    let _permit = super::requirement_scan::admission()?;
    read_inner(&project_id)
}
fn read_inner(project_id: &str) -> Result<RequirementSources, String> {
    let root = super::requirement_scan::root_snapshot(project_id)?;
    let result = collect_requirement_sources(Path::new(&root))?;
    super::requirement_scan::verify_root(project_id, &root)?;
    Ok(result)
}
#[tauri::command(rename = "read_requirement_sources")]
pub async fn read_requirement_sources_ipc(
    project_id: String,
) -> Result<RequirementSources, String> {
    let permit = super::requirement_scan::admission()?;
    tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        read_inner(&project_id)
    })
    .await
    .map_err(|e| format!("REQUIREMENTS_WORKER_FAILED: {e}"))?
}
#[cfg(test)]
mod tests {
    use super::*;

    fn fixture_root() -> PathBuf {
        let root = std::env::temp_dir().join(format!("nestcraft-req-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(root.join("docs/Plan/Epic")).unwrap();
        std::fs::create_dir_all(root.join("docs/Plan/Feature")).unwrap();
        std::fs::create_dir_all(root.join("docs/Plan/Story")).unwrap();
        std::fs::write(root.join("AGENTS.md"), "# Isolated execution rules\n").unwrap();
        std::fs::write(
            root.join("docs/Plan/Epic/EPIC-001-target.md"),
            "---\nid: EPIC-001\ntype: epic\n---\n# Epic\n",
        )
        .unwrap();
        std::fs::write(
            root.join("docs/Plan/Feature/FEAT-001-capability.md"),
            "---\nid: FEAT-001\ntype: feature\nparent: EPIC-001\n---\n# Feature\n",
        )
        .unwrap();
        root
    }

    fn story_text(ac: &str, scenario: &str) -> String {
        format!("---\nid: STORY-001\ntype: story\nparent: FEAT-001\n---\n# Story\n\n{ac}: 可观察行为\n\n```requirement-scenarios\n[{scenario}]\n```\n")
    }

    fn scenario_json(ac: &str) -> String {
        format!(
            r#"{{"id":"SC-STORY-001-01","title":"正常场景","kind":"normal","given":"项目有效","when":"读取清单","then":"返回当前源","acceptanceCriteria":["{ac}"],"design":{{"ui":{{"refs":[],"notApplicable":"后台服务，无UI变化"}},"lld":{{"refs":["docs/LLD/fixture.md"],"notApplicable":null}},"db":{{"refs":[],"notApplicable":"无需迁移"}}}},"implementationRefs":[],"verification":{{"method":"隔离单测","status":"not-run","evidenceRefs":[]}},"provenance":"explicit"}}"#
        )
    }

    #[test]
    fn knowledge_independent_requirement_manifest_keeps_unindexed_sources() {
        let root = std::env::temp_dir().join(format!("nestcraft-req-{}", uuid::Uuid::new_v4()));
        let plan = root.join("docs/Plan/Epic");
        std::fs::create_dir_all(&plan).unwrap();
        std::fs::write(plan.join("EPIC-001-目标.md"), "# 源目标\n\n完整正文").unwrap();
        std::fs::write(plan.join("未登记.md"), "# 未登记全文").unwrap();
        let result = collect_requirement_sources(&root).unwrap();
        assert_eq!(result.sources.len(), 2);
        assert!(result
            .sources
            .iter()
            .any(|s| s.node.as_ref().map(|n| n.entity_id.as_str()) == Some("EPIC-001")));
        assert!(result
            .sources
            .iter()
            .any(|s| s.node.is_none() && s.warning.is_some()));
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn knowledge_independent_requirement_manifest_reports_duplicate_and_cycle() {
        let root = std::env::temp_dir().join(format!("nestcraft-req-{}", uuid::Uuid::new_v4()));
        let plan = root.join("docs/Plan");
        std::fs::create_dir_all(&plan).unwrap();
        std::fs::write(
            plan.join("EPIC-001-a.md"),
            "---\nid: EPIC-001\ntype: epic\nparent: FEAT-001\n---\n# A",
        )
        .unwrap();
        std::fs::write(plan.join("EPIC-001-b.md"), "# B").unwrap();
        std::fs::write(
            plan.join("FEAT-001-a.md"),
            "---\nid: FEAT-001\ntype: feature\nparent: EPIC-001\n---\n# F",
        )
        .unwrap();
        let result = collect_requirement_sources(&root).unwrap();
        assert_eq!(result.sources.len(), 3);
        assert!(result.sources.iter().filter(|s| s.error.is_some()).count() >= 2);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn full_sources_keep_missing_metadata_and_checked_reads_fail_on_change_or_escape() {
        let root = fixture_root();
        let story = root.join("docs/Plan/Story/STORY-001-story.md");
        std::fs::write(
            &story,
            story_text("AC-STORY-001-01", &scenario_json("AC-STORY-001-01")),
        )
        .unwrap();
        std::fs::write(
            root.join("docs/Plan/unknown.md"),
            "# Unclassified document\n",
        )
        .unwrap();
        let manifest = collect_requirement_sources(&root).unwrap();
        let unidentified = manifest
            .sources
            .iter()
            .find(|source| source.relative_uri.ends_with("unknown.md"))
            .unwrap();
        assert_eq!(unidentified.metadata_origin, "unidentified");
        assert!(unidentified.document_hash.is_some());
        assert!(manifest.complete);
        let hash = manifest
            .sources
            .iter()
            .find(|source| source.relative_uri.ends_with("story.md"))
            .unwrap()
            .document_hash
            .clone()
            .unwrap();
        let read = read_requirement_source(&root, story.to_str().unwrap(), Some(&hash)).unwrap();
        assert_eq!(read.source.scenarios.len(), 1);
        assert!(
            read_requirement_source(&root, story.to_str().unwrap(), Some("sha256:stale"))
                .unwrap_err()
                .contains("DOCUMENT_CHANGED")
        );
        assert!(
            read_requirement_source(&root, root.join("AGENTS.md").to_str().unwrap(), None).is_err()
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn feature_authority_manifest_contains_every_ac_and_scenario_and_detects_omissions_and_source_changes(
    ) {
        let root = fixture_root();
        std::fs::create_dir_all(root.join("docs/LLD")).unwrap();
        let story = root.join("docs/Plan/Story/STORY-001-story.md");
        std::fs::write(
            &story,
            story_text("AC-STORY-001-01", &scenario_json("AC-STORY-001-01")),
        )
        .unwrap();
        std::fs::write(root.join("docs/LLD/fixture.md"), "# LLD fixture\n").unwrap();
        let complete = compile_feature_manifest(&root, "FEAT-001").unwrap();
        assert!(complete.ready, "{:?}", complete.blocking_issues);
        assert_eq!(complete.obligations.len(), 2);
        assert_eq!(
            complete
                .obligations
                .iter()
                .filter(|item| item.kind == "ac")
                .count(),
            1
        );
        assert_eq!(
            complete
                .obligations
                .iter()
                .filter(|item| item.kind == "scenario")
                .count(),
            1
        );
        assert!(complete
            .frozen_sources
            .iter()
            .any(|source| source.relative_uri == "AGENTS.md"));
        let old_hash = complete.manifest_hash;

        std::fs::write(
            &story,
            story_text("AC-STORY-001-01", &scenario_json("AC-STORY-001-01"))
                .replace("SC-STORY-001-01", "SC-STORY-001-02"),
        )
        .unwrap();
        let changed = compile_feature_manifest(&root, "FEAT-001").unwrap();
        assert!(changed.ready);
        assert_ne!(old_hash, changed.manifest_hash, "源修订须使冻结hash变化");

        std::fs::write(&story, "---\nid: STORY-001\ntype: story\nparent: FEAT-001\n---\n# Story\n\nAC-STORY-001-01: 有标准但无场景\n").unwrap();
        let incomplete = compile_feature_manifest(&root, "FEAT-001").unwrap();
        assert!(!incomplete.ready);
        assert!(incomplete
            .blocking_issues
            .iter()
            .any(|issue| issue.contains("没有场景覆盖")
                || issue.contains("未提供可编译的结构化场景")));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn feature_authority_manifest_blocks_uncovered_parenthetic_and_unrecognized_criteria() {
        let root = fixture_root();
        std::fs::create_dir_all(root.join("docs/LLD")).unwrap();
        std::fs::write(root.join("docs/LLD/fixture.md"), "# LLD fixture\n").unwrap();
        let story = root.join("docs/Plan/Story/STORY-001-story.md");
        let colon_id = "AC-STORY-001-01";
        let parenthetic_id = "AC-STORY-001-CR068-02";
        let parenthetic_line = format!("- **{parenthetic_id}**（J10）：另一个可观察行为");
        let content = story_text(colon_id, &scenario_json(colon_id)).replace(
            "\n```requirement-scenarios\n",
            &format!("{parenthetic_line}\n\n```requirement-scenarios\n"),
        );
        std::fs::write(&story, &content).unwrap();
        let uncovered = compile_feature_manifest(&root, "FEAT-001").unwrap();
        assert!(uncovered.complete);
        assert!(!uncovered.ready);
        assert!(uncovered.obligations.iter().any(|item| {
            item.obligation_id == parenthetic_id
                && item.kind == "ac"
                && item.text == parenthetic_line
        }));
        assert!(uncovered.blocking_issues.iter().any(|issue| {
            issue.contains(parenthetic_id) && issue.contains("没有场景覆盖")
        }));

        let covered_content = content.replace(
            &format!(r#""acceptanceCriteria":["{colon_id}"]"#),
            &format!(r#""acceptanceCriteria":["{colon_id}","{parenthetic_id}"]"#),
        );
        std::fs::write(&story, &covered_content).unwrap();
        let covered = compile_feature_manifest(&root, "FEAT-001").unwrap();
        assert!(covered.ready, "{:?}", covered.blocking_issues);
        assert_eq!(covered.obligations.len(), 3);

        std::fs::write(
            &story,
            format!("{covered_content}\n- AC-STORY-001-03【未支持的分隔符】：尚未覆盖的行为\n"),
        )
        .unwrap();
        let unknown = compile_feature_manifest(&root, "FEAT-001").unwrap();
        assert!(unknown.complete);
        assert!(!unknown.ready);
        assert!(unknown.blocking_issues.iter().any(|issue| {
            issue.contains("STORY-001-story.md")
                && issue.contains("行验收标准写法无法识别：AC-STORY-001-03")
        }));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn unreadable_or_unknown_ownership_never_becomes_a_complete_ready_manifest() {
        let root = fixture_root();
        std::fs::create_dir_all(root.join("docs/LLD")).unwrap();
        std::fs::write(root.join("docs/LLD/fixture.md"), "# LLD\n").unwrap();
        let story = root.join("docs/Plan/Story/STORY-001-story.md");
        std::fs::write(
            &story,
            story_text("AC-STORY-001-01", &scenario_json("AC-STORY-001-01")),
        )
        .unwrap();
        let before = std::fs::read(&story).unwrap();
        std::fs::write(
            root.join("docs/Plan/Story/STORY-002-owner-unknown.md"),
            "# Unknown parent\n",
        )
        .unwrap();
        let unknown = compile_feature_manifest(&root, "FEAT-001").unwrap();
        assert!(!unknown.ready);
        assert!(unknown
            .blocking_issues
            .iter()
            .any(|issue| issue.contains("归属未知")));
        assert_eq!(
            std::fs::read(&story).unwrap(),
            before,
            "枚举和编译不得改写原件"
        );
        std::fs::write(
            root.join("docs/Plan/Story/STORY-003-large.md"),
            vec![b'x'; 1024 * 1024 + 1],
        )
        .unwrap();
        let failed = collect_requirement_sources(&root).unwrap();
        assert!(!failed.complete);
        assert!(failed
            .sources
            .iter()
            .any(|source| source.relative_uri.ends_with("large.md")
                && source
                    .error
                    .as_deref()
                    .is_some_and(|error| error.contains("1MiB"))));
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE project(id TEXT PRIMARY KEY,rootUri TEXT);")
            .unwrap();
        conn.execute(
            "INSERT INTO project VALUES('p1',?1)",
            [root.to_str().unwrap()],
        )
        .unwrap();
        assert!(requirement_sources_for_project(&conn, "p2").is_err());
        assert_eq!(
            requirement_sources_for_project(&conn, "p1")
                .unwrap()
                .sources
                .len(),
            failed.sources.len()
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    /// CR-190：清单指纹缓存命中返回等价结果，源内容/文件集合变化后必须失效并反映最新内容。
    #[test]
    fn cr190_manifest_cache_reuses_and_invalidates_on_source_changes() {
        let root = fixture_root();
        std::fs::create_dir_all(root.join("docs/LLD")).unwrap();
        std::fs::write(root.join("docs/LLD/fixture.md"), "# LLD\n").unwrap();
        let story = root.join("docs/Plan/Story/STORY-001.md");
        std::fs::write(
            &story,
            story_text("AC-STORY-001-01", &scenario_json("AC-STORY-001-01")),
        )
        .unwrap();
        let first = collect_requirement_sources(&root).unwrap();
        let second = collect_requirement_sources(&root).unwrap();
        assert_eq!(first.manifest_hash, second.manifest_hash);
        assert_eq!(first.sources.len(), second.sources.len());
        assert!(first.complete && second.complete);

        // 修改 Story 内容（大小变化 + mtime 变化）后缓存必须失效。
        std::fs::write(
            &story,
            story_text("AC-STORY-001-01", &scenario_json("AC-STORY-001-01"))
                + "\n补充说明：内容已更新。\n",
        )
        .unwrap();
        let changed = collect_requirement_sources(&root).unwrap();
        assert_ne!(first.manifest_hash, changed.manifest_hash);
        let node = changed
            .sources
            .iter()
            .find(|s| s.node.as_ref().map(|n| n.entity_id.as_str()) == Some("STORY-001"))
            .unwrap();
        assert_eq!(
            node.document_hash.as_deref(),
            Some(super::super::document_hash(&std::fs::read_to_string(&story).unwrap()).as_str())
        );

        // 新增一篇文档后文件集合变化，缓存同样失效。
        std::fs::write(
            root.join("docs/Plan/Story/STORY-002.md"),
            "---\nid: STORY-002\ntype: story\nparent: FEAT-001\n---\n# 新增故事\n",
        )
        .unwrap();
        let added = collect_requirement_sources(&root).unwrap();
        assert_eq!(added.sources.len(), changed.sources.len() + 1);
        assert_ne!(changed.manifest_hash, added.manifest_hash);
        std::fs::remove_dir_all(root).unwrap();
    }

    /// CR-190：特性清单编译结果按清单指纹 + 冻结源指纹复用；设计引用或 AGENTS.md 变化后重新编译。
    #[test]
    fn cr190_feature_manifest_cache_tracks_design_ref_and_agents_changes() {
        let root = fixture_root();
        std::fs::create_dir_all(root.join("docs/LLD")).unwrap();
        let lld = root.join("docs/LLD/fixture.md");
        std::fs::write(&lld, "# LLD v1\n").unwrap();
        std::fs::write(
            root.join("docs/Plan/Story/STORY-001.md"),
            story_text("AC-STORY-001-01", &scenario_json("AC-STORY-001-01")),
        )
        .unwrap();
        let first = compile_feature_manifest(&root, "FEAT-001").unwrap();
        let second = compile_feature_manifest(&root, "FEAT-001").unwrap();
        assert_eq!(first.manifest_hash, second.manifest_hash);
        assert_eq!(first.frozen_sources.len(), second.frozen_sources.len());

        std::fs::write(&lld, "# LLD v2 设计已更新\n").unwrap();
        let after_design = compile_feature_manifest(&root, "FEAT-001").unwrap();
        assert_ne!(first.manifest_hash, after_design.manifest_hash);

        std::fs::write(root.join("AGENTS.md"), "# Isolated execution rules v2\n").unwrap();
        let after_agents = compile_feature_manifest(&root, "FEAT-001").unwrap();
        assert_ne!(after_design.manifest_hash, after_agents.manifest_hash);
        std::fs::remove_dir_all(root).unwrap();
    }
}
