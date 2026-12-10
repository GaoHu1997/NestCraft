use crate::commands::{execution, orchestration, projects};
use crate::models::{new_id, now_ms};
use orchestration::types::{FlowDefinition, SaveFlowInput};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

static GENERATING: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
const CONTEXT_BYTES: usize = 4 * 1024 * 1024;
const SNAPSHOT_VERSION: u32 = 2;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RequirementScope {
    pub kind: String,
    pub id: String,
    #[serde(default)]
    pub version: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GenerateInput {
    pub project_id: String,
    pub scope: RequirementScope,
    pub name: String,
    pub request_id: String,
    pub expected_scope_hash: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ExcludedStory {
    pub story_id: String,
    pub reasons: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScopePreview {
    pub scope_hash: String,
    pub scope_version: String,
    pub title: String,
    pub selected_story_ids: Vec<String>,
    pub planning_story_ids: Vec<String>,
    pub eligible_story_ids: Vec<String>,
    pub excluded: Vec<ExcludedStory>,
    pub execution_blockers: Vec<ExcludedStory>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerateResult {
    pub flow_id: String,
    pub scope_hash: String,
    pub existing: bool,
    pub selected_story_ids: Vec<String>,
    pub planning_story_ids: Vec<String>,
    pub eligible_story_ids: Vec<String>,
    pub excluded: Vec<ExcludedStory>,
    pub execution_blockers: Vec<ExcludedStory>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct FrozenDocument {
    relative_uri: String,
    hash: String,
    content: String,
}

#[derive(Debug)]
struct ScopeSnapshot {
    schema_version: u32,
    root: PathBuf,
    preview: ScopePreview,
    context: Value,
    frozen_sources: Value,
    baseline: String,
    story_titles: BTreeMap<String, String>,
}

impl ScopeSnapshot {
    fn displayed_stories(&self, stories: &[ExcludedStory]) -> Value {
        json!(stories
            .iter()
            .map(|story| json!({
                "storyId": story.story_id,
                "title": self.story_titles.get(&story.story_id).unwrap_or(&story.story_id),
                "reasons": story.reasons,
            }))
            .collect::<Vec<_>>())
    }

    fn receipt(&self) -> Value {
        let planning_ids = if self.schema_version == 1 {
            &self.preview.eligible_story_ids
        } else {
            &self.preview.planning_story_ids
        };
        let mut receipt = json!({
            "schemaVersion": self.schema_version,
            "scope": self.context["scope"],
            "title": self.preview.title,
            "scopeHash": self.preview.scope_hash,
            "rootUri": self.root,
            "baseline": self.baseline,
            "storyIds": if self.schema_version == 1 { &self.preview.eligible_story_ids } else { &self.preview.selected_story_ids },
            "excluded": self.displayed_stories(&self.preview.excluded),
            "sources": self.frozen_sources,
            "planningStoryTitles": planning_ids.iter().map(|id| json!({"storyId": id, "title": self.story_titles.get(id).unwrap_or(id)})).collect::<Vec<_>>(),
        });
        if self.schema_version >= 2 {
            receipt["planningStoryIds"] = json!(self.preview.planning_story_ids);
            receipt["eligibleStoryIds"] = json!(self.preview.eligible_story_ids);
            receipt["executionBlockers"] = self.displayed_stories(&self.preview.execution_blockers);
        }
        receipt
    }

    fn result(&self, flow_id: String, existing: bool) -> GenerateResult {
        GenerateResult {
            flow_id,
            scope_hash: self.preview.scope_hash.clone(),
            existing,
            selected_story_ids: self.preview.selected_story_ids.clone(),
            planning_story_ids: self.preview.planning_story_ids.clone(),
            eligible_story_ids: self.preview.eligible_story_ids.clone(),
            excluded: self.preview.excluded.clone(),
            execution_blockers: self.preview.execution_blockers.clone(),
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RequirementReceipt {
    schema_version: u32,
    scope: RequirementScope,
    scope_hash: String,
    root_uri: PathBuf,
    baseline: String,
    story_ids: Vec<String>,
    #[serde(default)]
    planning_story_ids: Vec<String>,
    #[serde(default)]
    eligible_story_ids: Vec<String>,
    #[serde(default)]
    excluded: Vec<ExcludedStory>,
    #[serde(default)]
    execution_blockers: Vec<ExcludedStory>,
    sources: Value,
}

impl RequirementReceipt {
    fn result(self, flow_id: String) -> GenerateResult {
        let legacy = self.schema_version == 1;
        let selected_story_ids = if legacy {
            self.story_ids
                .iter()
                .cloned()
                .chain(self.excluded.iter().map(|item| item.story_id.clone()))
                .collect::<BTreeSet<_>>()
                .into_iter()
                .collect()
        } else {
            self.story_ids.clone()
        };
        GenerateResult {
            flow_id,
            scope_hash: self.scope_hash,
            existing: true,
            selected_story_ids,
            planning_story_ids: if legacy {
                self.story_ids.clone()
            } else {
                self.planning_story_ids
            },
            eligible_story_ids: if legacy {
                self.story_ids
            } else {
                self.eligible_story_ids
            },
            excluded: self.excluded,
            execution_blockers: self.execution_blockers,
        }
    }
}

struct GenerationPermit(String);
impl Drop for GenerationPermit {
    fn drop(&mut self) {
        if let Ok(mut running) = GENERATING.get_or_init(Default::default).lock() {
            running.remove(&self.0);
        }
    }
}

fn generation_permit(project_id: &str) -> Result<GenerationPermit, String> {
    let mut running = GENERATING
        .get_or_init(Default::default)
        .lock()
        .map_err(|_| "REQUIREMENT_GENERATION_BUSY")?;
    if !running.insert(project_id.into()) {
        return Err(
            "REQUIREMENT_GENERATION_BUSY：本项目正在生成流程，请保留当前输入并稍后重试".into(),
        );
    }
    Ok(GenerationPermit(project_id.into()))
}

pub fn ensure_schema(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS requirement_flow_request (
          projectId TEXT NOT NULL REFERENCES project(id) ON DELETE RESTRICT,
          requestId TEXT NOT NULL, requestHash TEXT NOT NULL, scopeHash TEXT NOT NULL,
          snapshotJson TEXT NOT NULL CHECK(json_valid(snapshotJson)),
          state TEXT NOT NULL CHECK(state IN ('planning','failed','saved')),
          flowId TEXT, errorCode TEXT, createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL,
          PRIMARY KEY(projectId,requestId),
          CHECK((state='saved' AND flowId IS NOT NULL) OR (state!='saved' AND flowId IS NULL)),
          FOREIGN KEY(flowId,projectId) REFERENCES orchestration_flow(id,projectId) ON DELETE RESTRICT
        );
        CREATE INDEX IF NOT EXISTS requirement_flow_scope ON requirement_flow_request(projectId,scopeHash,state);
        CREATE INDEX IF NOT EXISTS requirement_flow_origin ON requirement_flow_request(projectId,flowId,state);",
    )
    .map_err(|error| error.to_string())
}

fn validate_scope(scope: &RequirementScope) -> Result<(), String> {
    if !matches!(scope.kind.as_str(), "epic" | "feature" | "story")
        || scope.id.trim().is_empty()
        || scope.id.len() > 120
        || scope.id.chars().any(char::is_control)
    {
        return Err("REQUIREMENT_SCOPE_INVALID：请选择当前项目的史诗、特性或用户故事".into());
    }
    Ok(())
}

fn validate_input(input: &GenerateInput) -> Result<(), String> {
    validate_scope(&input.scope)?;
    if input.name.trim().is_empty() || input.name.chars().count() > 100 {
        return Err("REQUIREMENT_NAME_INVALID：名称需1～100字".into());
    }
    if input.request_id.is_empty()
        || input.request_id.len() > 160
        || input.request_id.chars().any(char::is_control)
        || input.expected_scope_hash.is_empty()
    {
        return Err("REQUIREMENT_REQUEST_INVALID：缺少原请求或范围版本，请重新核对".into());
    }
    Ok(())
}

fn git_bytes(root: &Path, args: &[&str]) -> Result<Vec<u8>, String> {
    let mut command = Command::new("git");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut child = command
        .arg("-C")
        .arg(root)
        .args(args)
        .env_remove("GIT_DIR")
        .env_remove("GIT_COMMON_DIR")
        .env_remove("GIT_WORK_TREE")
        .env_remove("GIT_INDEX_FILE")
        .env_remove("GIT_OBJECT_DIRECTORY")
        .env_remove("GIT_ALTERNATE_OBJECT_DIRECTORIES")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "REQUIREMENT_BASELINE_UNAVAILABLE：无法读取Git基线")?;
    let stdout = child
        .stdout
        .take()
        .ok_or("REQUIREMENT_BASELINE_UNAVAILABLE")?;
    let reader = std::thread::spawn(move || {
        let mut data = Vec::new();
        stdout
            .take(8 * 1024 * 1024 + 1)
            .read_to_end(&mut data)
            .map(|_| data)
    });
    let started = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Ok(status),
            Ok(None) if started.elapsed() < Duration::from_secs(10) => {
                std::thread::sleep(Duration::from_millis(10));
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                break Err("REQUIREMENT_BASELINE_TIMEOUT");
            }
        }
    };
    let data = reader
        .join()
        .map_err(|_| "REQUIREMENT_BASELINE_UNAVAILABLE")?
        .map_err(|_| "REQUIREMENT_BASELINE_UNAVAILABLE")?;
    if data.len() > 8 * 1024 * 1024 {
        return Err("REQUIREMENT_BASELINE_BUDGET：Git基线资料过大，请整理工作区后重试".into());
    }
    if !status.map_err(str::to_string)?.success() {
        return Err("REQUIREMENT_BASELINE_UNAVAILABLE：需要具有正式提交的Git项目".into());
    }
    Ok(data)
}

fn code_baseline(root: &Path) -> Result<String, String> {
    let git_root = git_bytes(root, &["rev-parse", "--show-toplevel"])?;
    let git_root = String::from_utf8(git_root).map_err(|_| "REQUIREMENT_BASELINE_PATH_INVALID")?;
    let git_root =
        std::fs::canonicalize(git_root.trim()).map_err(|_| "REQUIREMENT_BASELINE_PATH_INVALID")?;
    if git_root != root {
        return Err("REQUIREMENT_BASELINE_ROOT_MISMATCH：项目目录必须是已登记的Git根目录".into());
    }
    let head = git_bytes(root, &["rev-parse", "--verify", "HEAD"])?;
    let diff = git_bytes(
        root,
        &[
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--binary",
            "HEAD",
            "--",
        ],
    )?;
    let status = git_bytes(
        root,
        &["status", "--porcelain=v1", "-z", "--untracked-files=all"],
    )?;
    let mut facts = vec![head, diff, status];
    let untracked = git_bytes(root, &["ls-files", "--others", "--exclude-standard", "-z"])?;
    for raw in untracked
        .split(|byte| *byte == 0)
        .filter(|raw| !raw.is_empty())
    {
        let relative = std::str::from_utf8(raw).map_err(|_| "REQUIREMENT_BASELINE_PATH_INVALID")?;
        let pin = crate::commands::fs::guard::RootedPath::new(
            root.to_str().ok_or("REQUIREMENT_ROOT_INVALID")?,
            relative,
            false,
        )?;
        let mut file = pin.read()?;
        let mut bytes = Vec::new();
        (&mut file)
            .take(8 * 1024 * 1024 + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| "REQUIREMENT_BASELINE_UNREADABLE")?;
        if bytes.len() > 8 * 1024 * 1024 {
            return Err("REQUIREMENT_BASELINE_BUDGET：未跟踪文件过大，无法冻结当前基线".into());
        }
        pin.verify()?;
        facts.push(raw.to_vec());
        facts.push(orchestration::store::hash(&bytes).into_bytes());
    }
    Ok(orchestration::store::hash(
        serde_json::to_vec(&facts).map_err(|error| error.to_string())?,
    ))
}

fn read_document(root: &Path, relative: &str) -> Result<FrozenDocument, String> {
    let relative = relative.replace('\\', "/");
    let pin = crate::commands::fs::guard::RootedPath::new(
        root.to_str().ok_or("REQUIREMENT_ROOT_INVALID")?,
        &relative,
        false,
    )?;
    let mut file = pin.read()?;
    let mut content = String::new();
    (&mut file)
        .take(1024 * 1024 + 1)
        .read_to_string(&mut content)
        .map_err(|_| "REQUIREMENT_SOURCE_UNREADABLE")?;
    if content.len() > 1024 * 1024 {
        return Err("REQUIREMENT_SOURCE_BUDGET：单份需求或设计超过1MiB".into());
    }
    pin.verify()?;
    Ok(FrozenDocument {
        relative_uri: relative,
        hash: projects::document_hash(&content),
        content,
    })
}

fn unique_source<'a>(
    sources: &'a BTreeMap<String, Vec<&projects::RequirementSource>>,
    id: &str,
) -> Result<&'a projects::RequirementSource, String> {
    let matches = sources
        .get(id)
        .ok_or_else(|| format!("REQUIREMENT_SOURCE_MISSING：{id}"))?;
    if matches.len() != 1 || matches[0].error.is_some() {
        return Err(format!("REQUIREMENT_SOURCE_AMBIGUOUS：{id}"));
    }
    Ok(matches[0])
}

fn source_document(
    root: &Path,
    source: &projects::RequirementSource,
) -> Result<FrozenDocument, String> {
    let document = read_document(root, &source.relative_uri)?;
    if source.document_hash.as_deref() != Some(document.hash.as_str()) {
        return Err("REQUIREMENT_BASELINE_CHANGED：需求在读取期间已变化，请重新核对".into());
    }
    Ok(document)
}

fn validate_source_identity(
    sources: &BTreeMap<String, Vec<&projects::RequirementSource>>,
    source: &projects::RequirementSource,
) -> Result<(), String> {
    let node = source
        .node
        .as_ref()
        .ok_or("REQUIREMENT_SOURCE_UNREADABLE")?;
    let expected_kind = [
        ("VISION-", "vision"),
        ("EPIC-", "epic"),
        ("FEAT-", "feature"),
        ("STORY-", "story"),
        ("BUG-", "bug"),
    ]
    .into_iter()
    .find_map(|(prefix, kind)| {
        node.entity_id
            .strip_prefix(prefix)
            .filter(|number| !number.is_empty() && number.bytes().all(|byte| byte.is_ascii_digit()))
            .map(|_| kind)
    });
    if expected_kind != Some(node.kind.as_str()) {
        return Err(format!(
            "REQUIREMENT_SOURCE_INVALID：编号{}与类型{}不一致",
            node.entity_id, node.kind
        ));
    }
    let required_parent = match node.kind.as_str() {
        "feature" => Some("epic"),
        "story" | "bug" => Some("feature"),
        "epic" if node.parent_id.is_some() => Some("vision"),
        "vision" if node.parent_id.is_some() => {
            return Err("REQUIREMENT_PARENT_INVALID：愿景不能声明父项".into())
        }
        _ => None,
    };
    if let Some(kind) = required_parent {
        let parent = node.parent_id.as_deref().ok_or_else(|| {
            format!(
                "REQUIREMENT_PARENT_INVALID：{}没有声明所属父项",
                node.entity_id
            )
        })?;
        if unique_source(sources, parent)?
            .node
            .as_ref()
            .is_none_or(|node| node.kind != kind)
        {
            return Err(format!(
                "REQUIREMENT_PARENT_INVALID：{parent}不是有效的{kind}"
            ));
        }
    }
    Ok(())
}

fn terminal_story(status: Option<&str>) -> bool {
    matches!(
        status,
        Some(
            "已完成" | "完成" | "done" | "completed" | "取消" | "已取消" | "cancelled" | "canceled"
        )
    )
}

fn unidentified_entity(root: &Path, source: &projects::RequirementSource) -> Result<bool, String> {
    let document = read_document(root, &source.relative_uri)?;
    let stem = Path::new(&source.relative_uri)
        .file_stem()
        .and_then(|value| value.to_str())
        .unwrap_or("");
    let entity_prefix = |value: &str| {
        ["VISION-", "EPIC-", "FEAT-", "STORY-", "BUG-"]
            .iter()
            .any(|prefix| value.trim_start_matches(['\'', '"']).starts_with(prefix))
    };
    if entity_prefix(stem)
        || source.relative_uri.starts_with("docs/Plan/Epic/")
        || source.relative_uri.starts_with("docs/Plan/Feature/")
        || source.relative_uri.starts_with("docs/Plan/Story/")
    {
        return Ok(true);
    }
    let mut lines = document.content.lines();
    if lines
        .next()
        .is_some_and(|line| line.trim_start_matches('\u{feff}').trim() == "---")
    {
        for line in lines.take_while(|line| line.trim() != "---") {
            if let Some((field, value)) = line.split_once(':') {
                if field.trim() == "id" && entity_prefix(value.trim()) {
                    return Ok(true);
                }
                if matches!(field.trim(), "type" | "kind")
                    && matches!(
                        value
                            .trim()
                            .trim_matches(['\'', '"'])
                            .to_ascii_lowercase()
                            .as_str(),
                        "vision" | "epic" | "feature" | "story" | "bug"
                    )
                {
                    return Ok(true);
                }
            }
        }
    }
    Ok(false)
}

fn build_snapshot(
    root: &Path,
    scope: &RequirementScope,
    baseline: String,
) -> Result<ScopeSnapshot, String> {
    build_snapshot_version(root, scope, baseline, SNAPSHOT_VERSION)
}

fn build_snapshot_version(
    root: &Path,
    scope: &RequirementScope,
    baseline: String,
    schema_version: u32,
) -> Result<ScopeSnapshot, String> {
    validate_scope(scope)?;
    let sources = projects::collect_requirement_sources(root)?;
    if !sources.complete {
        return Err("REQUIREMENT_SOURCE_INCOMPLETE：需求来源不完整，无法证明当前范围".into());
    }
    let mut by_id = BTreeMap::<String, Vec<&projects::RequirementSource>>::new();
    for source in &sources.sources {
        // 排期、导航等可读辅助文档不是需求实体；不可读来源由complete明确拒绝。
        let Some(node) = source.node.as_ref() else {
            if schema_version == 1 || unidentified_entity(root, source)? {
                return Err(format!(
                    "REQUIREMENT_SOURCE_INCOMPLETE：{}存在无法识别的需求实体，未忽略其义务",
                    source.relative_uri
                ));
            }
            continue;
        };
        by_id
            .entry(node.entity_id.clone())
            .or_default()
            .push(source);
    }
    let selected = unique_source(&by_id, &scope.id)?;
    let selected_node = selected.node.as_ref().unwrap();
    if selected_node.kind != scope.kind && !(scope.kind == "story" && selected_node.kind == "bug") {
        return Err("REQUIREMENT_SCOPE_INVALID：选中编号与层级不一致".into());
    }
    let scope_version = selected
        .document_hash
        .clone()
        .ok_or("REQUIREMENT_SOURCE_UNREADABLE")?;
    if scope
        .version
        .as_ref()
        .is_some_and(|version| *version != scope_version)
    {
        return Err("REQUIREMENT_BASELINE_CHANGED：选中的需求版本已经变化，请重新读取".into());
    }
    let mut ancestors = Vec::new();
    let mut next = Some(scope.id.as_str());
    let mut visited = BTreeSet::new();
    let mut documents = BTreeMap::<String, FrozenDocument>::new();
    while let Some(id) = next {
        if !visited.insert(id.to_string()) {
            return Err("REQUIREMENT_PARENT_CYCLE：需求父项成环".into());
        }
        let source = unique_source(&by_id, id)?;
        validate_source_identity(&by_id, source)?;
        if schema_version == 1 && !source.issues.is_empty() {
            return Err(format!(
                "REQUIREMENT_PARENT_INVALID：{}",
                source.issues.join("；")
            ));
        }
        let node = source.node.as_ref().unwrap();
        let document = source_document(root, source)?;
        ancestors
            .push(json!({"id":id,"kind":node.kind,"title":node.title,"sourceHash":document.hash}));
        documents.insert(document.relative_uri.clone(), document);
        next = node.parent_id.as_deref();
    }
    let mut selected_ids = BTreeSet::from([scope.id.clone()]);
    loop {
        let before = selected_ids.len();
        for source in &sources.sources {
            let Some(node) = source.node.as_ref() else {
                continue;
            };
            if node
                .parent_id
                .as_ref()
                .is_some_and(|parent| selected_ids.contains(parent))
            {
                selected_ids.insert(node.entity_id.clone());
            }
        }
        if selected_ids.len() == before {
            break;
        }
    }
    let mut story_sources = BTreeMap::new();
    for id in &selected_ids {
        let source = unique_source(&by_id, id)?;
        let node = source.node.as_ref().unwrap();
        validate_source_identity(&by_id, source)?;
        let document = source_document(root, source)?;
        documents.insert(document.relative_uri.clone(), document);
        if matches!(node.kind.as_str(), "story" | "bug") {
            story_sources.insert(id.clone(), source);
        } else if schema_version == 1 && !source.issues.is_empty() {
            return Err(format!(
                "REQUIREMENT_SCOPE_INVALID：{}",
                source.issues.join("；")
            ));
        }
    }
    if story_sources.is_empty() {
        return Err("REQUIREMENT_SCOPE_EMPTY：选中范围没有用户故事".into());
    }
    let mut excluded = BTreeMap::<String, Vec<String>>::new();
    let mut blockers = BTreeMap::<String, Vec<String>>::new();
    let mut dependency_edges = BTreeSet::new();
    let mut dependencies = Vec::new();
    let mut declarations = BTreeSet::new();
    let mut designs_by_story = BTreeMap::<String, BTreeSet<String>>::new();
    for (id, source) in &story_sources {
        let node = source.node.as_ref().unwrap();
        if schema_version >= 2 && terminal_story(node.status.as_deref()) {
            excluded.insert(
                id.clone(),
                vec![format!(
                    "当前状态为{}，不纳入本次规划或执行",
                    node.status.as_deref().unwrap_or("未登记")
                )],
            );
        }
        let mut issues = source.issues.clone();
        if !matches!(node.status.as_deref(), Some("已就绪" | "ready")) {
            issues.push(format!(
                "当前状态为{}，尚未就绪",
                node.status.as_deref().unwrap_or("未登记")
            ));
        }
        if source.acceptance_criteria.is_empty() {
            issues.push("缺少可执行验收标准".into());
        }
        if source.scenarios.is_empty() {
            issues.push("缺少可执行设计场景".into());
        }
        for criterion in &source.acceptance_criteria {
            if !source
                .scenarios
                .iter()
                .any(|scenario| scenario.acceptance_criteria.contains(&criterion.id))
            {
                issues.push(format!("{}缺少设计场景覆盖", criterion.id));
            }
        }
        for scenario in &source.scenarios {
            for design in [
                &scenario.design.ui,
                &scenario.design.lld,
                &scenario.design.db,
            ] {
                if design.refs.is_empty()
                    && design
                        .not_applicable
                        .as_deref()
                        .is_none_or(|reason| reason.trim().is_empty())
                {
                    issues.push(format!("{}缺少设计或不适用依据", scenario.id));
                }
                for reference in &design.refs {
                    let relative = reference.split('#').next().unwrap_or("").replace('\\', "/");
                    if !relative.starts_with("docs/")
                        || relative.starts_with("docs/tmp/")
                        || relative.starts_with("docs/参考/")
                    {
                        issues.push(format!("设计引用不是正式项目资料：{reference}"));
                        continue;
                    }
                    match read_document(root, &relative) {
                        Ok(document) => {
                            designs_by_story
                                .entry(id.clone())
                                .or_default()
                                .insert(relative.clone());
                            documents.insert(relative, document);
                        }
                        Err(_) => issues.push(format!("设计资料不可读取：{reference}")),
                    }
                }
            }
            for dependency in &scenario.artifact_dependencies {
                let predecessor = unique_source(&by_id, &dependency.predecessor_story_id)?;
                validate_source_identity(&by_id, predecessor)?;
                if (schema_version == 1 && !predecessor.issues.is_empty())
                    || predecessor
                        .node
                        .as_ref()
                        .is_none_or(|node| !matches!(node.kind.as_str(), "story" | "bug"))
                    || !declarations.insert((
                        id.clone(),
                        dependency.predecessor_story_id.clone(),
                        dependency.artifact_key.clone(),
                    ))
                {
                    return Err("REQUIREMENT_DEPENDENCY_INVALID：前置来源无效或依赖声明重复".into());
                }
                let outputs = predecessor
                    .scenarios
                    .iter()
                    .flat_map(|item| &item.artifact_outputs)
                    .filter(|output| output.artifact_key == dependency.artifact_key)
                    .collect::<Vec<_>>();
                if outputs.len() != 1 && schema_version == 1 {
                    return Err(format!(
                        "REQUIREMENT_DEPENDENCY_INVALID：{}的{}没有唯一输出声明",
                        dependency.predecessor_story_id, dependency.artifact_key
                    ));
                }
                if outputs.len() != 1 {
                    issues.push(format!(
                        "前置{}／{}没有唯一可消费输出声明",
                        dependency.predecessor_story_id, dependency.artifact_key
                    ));
                }
                if dependency
                    .expected_revision
                    .as_deref()
                    .is_some_and(|revision| !execution::published_inputs::valid_hash(revision))
                {
                    return Err("REQUIREMENT_DEPENDENCY_INVALID：前置修订无效".into());
                }
                dependencies.push(json!({"successor":id,"predecessor":dependency.predecessor_story_id,"artifactKey":dependency.artifact_key,"expectedRevision":dependency.expected_revision,"internal":story_sources.contains_key(&dependency.predecessor_story_id)}));
                if story_sources.contains_key(&dependency.predecessor_story_id) {
                    dependency_edges.insert((dependency.predecessor_story_id.clone(), id.clone()));
                } else {
                    issues.push(format!(
                        "外部依赖{}／{}缺少已确认的精确发布修订，未扩大本次范围",
                        dependency.predecessor_story_id, dependency.artifact_key
                    ));
                    let document = source_document(root, predecessor)?;
                    documents.insert(document.relative_uri.clone(), document);
                }
            }
        }
        if !issues.is_empty() {
            if schema_version == 1 {
                excluded.insert(id.clone(), issues);
            } else if !excluded.contains_key(id) {
                blockers.insert(
                    id.clone(),
                    issues
                        .into_iter()
                        .collect::<BTreeSet<_>>()
                        .into_iter()
                        .collect(),
                );
            }
        }
    }
    let mut remaining = story_sources.keys().cloned().collect::<BTreeSet<_>>();
    while !remaining.is_empty() {
        let ready = remaining
            .iter()
            .filter(|id| {
                !dependency_edges
                    .iter()
                    .any(|(from, to)| to == *id && remaining.contains(from))
            })
            .cloned()
            .collect::<Vec<_>>();
        if ready.is_empty() {
            return Err("REQUIREMENT_DEPENDENCY_CYCLE：选中范围前置关系成环".into());
        }
        for id in ready {
            remaining.remove(&id);
        }
    }
    loop {
        let mut changed = false;
        for (from, to) in &dependency_edges {
            if schema_version == 1 && excluded.contains_key(from) && !excluded.contains_key(to) {
                excluded.insert(to.clone(), vec![format!("范围内前置{from}尚未就绪")]);
                changed = true;
            } else if schema_version >= 2
                && (excluded.contains_key(from) || blockers.contains_key(from))
                && !excluded.contains_key(to)
                && !blockers.contains_key(to)
            {
                blockers.insert(to.clone(), vec![format!("范围内前置{from}尚未就绪")]);
                changed = true;
            }
        }
        if !changed {
            break;
        }
    }
    let eligible_story_ids = story_sources
        .keys()
        .filter(|id| !excluded.contains_key(*id) && !blockers.contains_key(*id))
        .cloned()
        .collect::<Vec<_>>();
    let selected_story_ids = story_sources.keys().cloned().collect::<Vec<_>>();
    let planning_story_ids = story_sources
        .keys()
        .filter(|id| !excluded.contains_key(*id))
        .cloned()
        .collect::<Vec<_>>();
    // 显示名称属于当前冻结源版本，不接受客户端scope提供的名称。
    // 与typed范围／hash分开存放，保留旧回执的摘要域及准入语义。
    let story_titles = story_sources
        .iter()
        .map(|(id, source)| (id.clone(), source.node.as_ref().unwrap().title.clone()))
        .collect::<BTreeMap<_, _>>();
    let execution_blockers = blockers
        .into_iter()
        .map(|(story_id, reasons)| ExcludedStory { story_id, reasons })
        .collect::<Vec<_>>();
    let excluded = excluded
        .into_iter()
        .map(|(story_id, reasons)| ExcludedStory { story_id, reasons })
        .collect::<Vec<_>>();
    let rules = read_document(root, "AGENTS.md")?;
    documents.insert(rules.relative_uri.clone(), rules);
    let facts = documents
        .values()
        .map(|document| json!({"relativeUri":document.relative_uri,"hash":document.hash}))
        .collect::<Vec<_>>();
    let scope_hash_payload = if schema_version == 1 {
        serde_json::to_string(&(
            1,
            &scope.kind,
            &scope.id,
            &scope_version,
            &eligible_story_ids,
            &excluded,
            &facts,
            &baseline,
        ))
    } else {
        serde_json::to_string(&(
            schema_version,
            &scope.kind,
            &scope.id,
            &scope_version,
            &selected_story_ids,
            &planning_story_ids,
            &eligible_story_ids,
            &excluded,
            &execution_blockers,
            &facts,
            &baseline,
        ))
    }
    .map_err(|error| error.to_string())?;
    let scope_hash = projects::document_hash(&scope_hash_payload);
    let stories = planning_story_ids.iter().map(|id| {
        let source = story_sources[id];
        let node = source.node.as_ref().unwrap();
        let document = documents.get(&source.relative_uri).unwrap();
        json!({"id":id,"kind":node.kind,"title":node.title,"status":node.status,"sourceHash":document.hash,"content":document.content,"acceptanceCriteria":source.acceptance_criteria,"scenarios":source.scenarios,"executionBlockers":execution_blockers.iter().find(|item| item.story_id == *id).map(|item| &item.reasons)})
    }).collect::<Vec<_>>();
    let eligible_designs = planning_story_ids
        .iter()
        .filter_map(|id| designs_by_story.get(id))
        .flatten()
        .collect::<BTreeSet<_>>();
    let context = json!({"schemaVersion":schema_version,"scope":{"kind":scope.kind,"id":scope.id,"version":scope_version},"scopeHash":scope_hash,"ancestors":ancestors,"selectedStoryIds":selected_story_ids,"planningStoryIds":planning_story_ids,"eligibleStoryIds":eligible_story_ids,"stories":stories,"excluded":excluded,"executionBlockers":execution_blockers,"sources":facts,"designDocuments":documents.values().filter(|document| eligible_designs.contains(&document.relative_uri)).collect::<Vec<_>>(),"dependencies":dependencies,"baseline":baseline,"boundary":"只根据所列规划成员生成可编辑草稿；保留未确认、验收与设计缺口，禁止把它们当作已就绪或可执行。终态成员不纳入目标，未选范围不扩大，不自动执行，不把生成等同于已授权或已验收。"});
    if serde_json::to_vec(&context)
        .map_err(|error| error.to_string())?
        .len()
        > CONTEXT_BYTES
    {
        return Err(
            "REQUIREMENT_CONTEXT_BUDGET：本次完整需求资料超过4MiB，请缩小选中范围；未截断资料"
                .into(),
        );
    }
    Ok(ScopeSnapshot {
        schema_version,
        root: root.to_path_buf(),
        preview: ScopePreview {
            scope_hash,
            scope_version,
            title: selected_node.title.clone(),
            selected_story_ids,
            planning_story_ids,
            eligible_story_ids,
            excluded,
            execution_blockers,
        },
        context,
        frozen_sources: json!(facts),
        baseline,
        story_titles,
    })
}

fn project_root(project_id: &str) -> Result<PathBuf, String> {
    orchestration::with_conn(|conn| execution::authority::project_root(conn, project_id))
}

fn load_snapshot(project_id: &str, scope: &RequirementScope) -> Result<ScopeSnapshot, String> {
    load_snapshot_version(project_id, scope, SNAPSHOT_VERSION)
}

fn load_snapshot_version(
    project_id: &str,
    scope: &RequirementScope,
    schema_version: u32,
) -> Result<ScopeSnapshot, String> {
    let root = project_root(project_id)?;
    build_snapshot_version(&root, scope, code_baseline(&root)?, schema_version)
}

fn request_hash(input: &GenerateInput) -> Result<String, String> {
    Ok(projects::document_hash(
        &serde_json::to_string(&(
            1,
            &input.project_id,
            &input.scope.kind,
            &input.scope.id,
            input.name.trim(),
            &input.expected_scope_hash,
        ))
        .map_err(|error| error.to_string())?,
    ))
}

fn parse_receipt(receipt: &str, scope_hash: &str) -> Result<RequirementReceipt, String> {
    let receipt: RequirementReceipt = serde_json::from_str(receipt)
        .map_err(|_| "REQUIREMENT_RECEIPT_INVALID：需求来源回执无效")?;
    if !matches!(receipt.schema_version, 1 | SNAPSHOT_VERSION)
        || receipt.scope_hash != scope_hash
        || receipt.story_ids.is_empty()
    {
        return Err("REQUIREMENT_RECEIPT_INVALID：需求来源回执无效".into());
    }
    if receipt.schema_version >= 2 {
        let selected = receipt.story_ids.iter().collect::<BTreeSet<_>>();
        let planning = receipt.planning_story_ids.iter().collect::<BTreeSet<_>>();
        let eligible = receipt.eligible_story_ids.iter().collect::<BTreeSet<_>>();
        let excluded = receipt
            .excluded
            .iter()
            .map(|item| &item.story_id)
            .collect::<BTreeSet<_>>();
        let blocked = receipt
            .execution_blockers
            .iter()
            .map(|item| &item.story_id)
            .collect::<BTreeSet<_>>();
        if selected.len() != receipt.story_ids.len()
            || planning.len() != receipt.planning_story_ids.len()
            || eligible.len() != receipt.eligible_story_ids.len()
            || excluded.len() != receipt.excluded.len()
            || blocked.len() != receipt.execution_blockers.len()
            || !planning.is_subset(&selected)
            || !eligible.is_subset(&planning)
            || !excluded.is_subset(&selected)
            || !blocked.is_subset(&planning)
            || !planning.is_disjoint(&excluded)
            || selected != planning.union(&excluded).copied().collect()
            || eligible != planning.difference(&blocked).copied().collect()
            || receipt
                .excluded
                .iter()
                .chain(&receipt.execution_blockers)
                .any(|item| item.reasons.is_empty())
        {
            return Err("REQUIREMENT_RECEIPT_INVALID：需求成员或阻断范围不一致".into());
        }
    }
    Ok(receipt)
}

fn prior_request(
    conn: &Connection,
    input: &GenerateInput,
) -> Result<Option<GenerateResult>, String> {
    let saved: Option<(String, String, String, Option<String>, String)> = conn.query_row(
        "SELECT requestHash,scopeHash,state,flowId,snapshotJson FROM requirement_flow_request WHERE projectId=?1 AND requestId=?2",
        params![input.project_id, input.request_id], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)),
    ).optional().map_err(|error| error.to_string())?;
    let Some((hash, scope_hash, state, flow_id, receipt)) = saved else {
        return Ok(None);
    };
    if hash != request_hash(input)? {
        return Err(
            "REQUIREMENT_IDEMPOTENCY_MISMATCH：同一请求号对应了不同的名称、范围或版本".into(),
        );
    }
    if state == "saved" {
        let flow_id = flow_id.ok_or("REQUIREMENT_RECEIPT_INVALID")?;
        orchestration::flow::get(conn, &input.project_id, &flow_id)?;
        return Ok(Some(parse_receipt(&receipt, &scope_hash)?.result(flow_id)));
    }
    Ok(None)
}

fn request_snapshot_version(conn: &Connection, input: &GenerateInput) -> Result<u32, String> {
    let stored: Option<(String, String, String)> = conn.query_row("SELECT requestHash,scopeHash,snapshotJson FROM requirement_flow_request WHERE projectId=?1 AND requestId=?2", params![input.project_id, input.request_id], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?))).optional().map_err(|error| error.to_string())?;
    let Some((hash, scope_hash, receipt)) = stored else {
        return Ok(SNAPSHOT_VERSION);
    };
    if hash != request_hash(input)? {
        return Err(
            "REQUIREMENT_IDEMPOTENCY_MISMATCH：同一请求号对应了不同的名称、范围或版本".into(),
        );
    }
    Ok(parse_receipt(&receipt, &scope_hash)?.schema_version)
}

fn active_tasks(conn: &Connection, project: &str, stories: &[String]) -> Result<(), String> {
    let table: bool = conn.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='execution_task')", [], |row| row.get(0)).map_err(|error| error.to_string())?;
    if !table {
        return Ok(());
    }
    let mut active = Vec::new();
    for story in stories {
        let mut statement = conn.prepare("SELECT id FROM execution_task WHERE projectId=?1 AND storyId=?2 AND activeKeyHeld=1 ORDER BY id").map_err(|error| error.to_string())?;
        active.extend(
            statement
                .query_map(params![project, story], |row| row.get::<_, String>(0))
                .map_err(|error| error.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|error| error.to_string())?,
        );
    }
    if active.len() == 1 {
        return Err(format!("REQUIREMENT_ACTIVE_TASK:{}", active[0]));
    }
    if !active.is_empty() {
        return Err(format!(
            "REQUIREMENT_ACTIVE_TASKS:{}",
            serde_json::to_string(&active).unwrap_or_default()
        ));
    }
    Ok(())
}

pub(crate) fn verify_definition_scope(
    conn: &Connection,
    project_id: &str,
    flow_id: &str,
    definition: &FlowDefinition,
) -> Result<(), String> {
    let tagged = definition
        .nodes
        .iter()
        .any(|node| node.kind == "start" && node.config.get("requirementSource").is_some());
    let exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='requirement_flow_request')",
        [], |row| row.get(0),
    ).map_err(|error| error.to_string())?;
    let stored: Option<(String, String)> = if exists {
        conn.query_row(
            "SELECT scopeHash,snapshotJson FROM requirement_flow_request WHERE projectId=?1 AND flowId=?2 AND state='saved' ORDER BY createdAt,requestId LIMIT 1",
            params![project_id, flow_id], |row| Ok((row.get(0)?, row.get(1)?)),
        ).optional().map_err(|error| error.to_string())?
    } else {
        None
    };
    let Some((scope_hash, receipt)) = stored else {
        if tagged {
            return Err("REQUIREMENT_RECEIPT_MISSING：未找到当前流程的需求来源回执".into());
        }
        return Ok(());
    };
    let receipt = parse_receipt(&receipt, &scope_hash)?;
    let root = execution::authority::project_root(conn, project_id)?;
    if root != receipt.root_uri {
        return Err("REQUIREMENT_BASELINE_CHANGED：项目根目录已变化，请重新生成流程".into());
    }
    // 启动时当前代码输入由编排器冻结；这里复核生成时所选需求/设计来源。
    let current = build_snapshot_version(
        &root,
        &receipt.scope,
        receipt.baseline.clone(),
        receipt.schema_version,
    )
    .map_err(|error| format!("REQUIREMENT_BASELINE_CHANGED：无法复核原需求来源。{error}"))?;
    let member_changed = if receipt.schema_version == 1 {
        current.preview.eligible_story_ids != receipt.story_ids
    } else {
        current.preview.selected_story_ids != receipt.story_ids
            || current.preview.planning_story_ids != receipt.planning_story_ids
            || current.preview.eligible_story_ids != receipt.eligible_story_ids
            || current.preview.excluded != receipt.excluded
            || current.preview.execution_blockers != receipt.execution_blockers
    };
    if current.preview.scope_hash != receipt.scope_hash
        || member_changed
        || current.frozen_sources != receipt.sources
    {
        return Err(
            "REQUIREMENT_BASELINE_CHANGED：当前需求范围、验收或设计资料已变化，请重新生成流程"
                .into(),
        );
    }
    if !current.preview.execution_blockers.is_empty()
        || current.preview.planning_story_ids.is_empty()
    {
        return Err(format!(
            "REQUIREMENT_EXECUTION_NOT_READY：当前流程可继续编辑，需求确认或可执行设计尚未齐备。{}",
            serde_json::to_string(&current.preview.execution_blockers).unwrap_or_default()
        ));
    }
    active_tasks(conn, project_id, &current.preview.planning_story_ids)
}

fn reuse_scope(
    conn: &Connection,
    input: &GenerateInput,
    snapshot: &ScopeSnapshot,
) -> Result<Option<GenerateResult>, String> {
    let flow_id: Option<String> = conn.query_row(
        "SELECT r.flowId FROM requirement_flow_request r JOIN orchestration_flow f ON f.id=r.flowId AND f.projectId=r.projectId WHERE r.projectId=?1 AND r.scopeHash=?2 AND r.state='saved' ORDER BY r.createdAt,r.requestId LIMIT 1",
        params![input.project_id, snapshot.preview.scope_hash], |row| row.get(0),
    ).optional().map_err(|error| error.to_string())?;
    let Some(flow_id) = flow_id else {
        return Ok(None);
    };
    conn.execute(
        "INSERT INTO requirement_flow_request(projectId,requestId,requestHash,scopeHash,snapshotJson,state,flowId,createdAt,updatedAt) VALUES(?1,?2,?3,?4,?5,'saved',?6,?7,?7) ON CONFLICT(projectId,requestId) DO UPDATE SET state='saved',flowId=excluded.flowId,errorCode=NULL,updatedAt=excluded.updatedAt",
        params![input.project_id, input.request_id, request_hash(input)?, snapshot.preview.scope_hash, snapshot.receipt().to_string(), flow_id, now_ms()],
    ).map_err(|error| error.to_string())?;
    Ok(Some(snapshot.result(flow_id, true)))
}

fn prepare_request(
    conn: &mut Connection,
    input: &GenerateInput,
    snapshot: &ScopeSnapshot,
) -> Result<Option<GenerateResult>, String> {
    let transaction = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| error.to_string())?;
    if let Some(result) = prior_request(&transaction, input)? {
        transaction.commit().map_err(|error| error.to_string())?;
        return Ok(Some(result));
    }
    active_tasks(
        &transaction,
        &input.project_id,
        &snapshot.preview.planning_story_ids,
    )?;
    if let Some(result) = reuse_scope(&transaction, input, snapshot)? {
        transaction.commit().map_err(|error| error.to_string())?;
        return Ok(Some(result));
    }
    transaction.execute(
        "INSERT INTO requirement_flow_request(projectId,requestId,requestHash,scopeHash,snapshotJson,state,createdAt,updatedAt) VALUES(?1,?2,?3,?4,?5,'planning',?6,?6) ON CONFLICT(projectId,requestId) DO UPDATE SET state='planning',errorCode=NULL,updatedAt=excluded.updatedAt",
        params![input.project_id, input.request_id, request_hash(input)?, snapshot.preview.scope_hash, snapshot.receipt().to_string(), now_ms()],
    ).map_err(|error| error.to_string())?;
    transaction.commit().map_err(|error| error.to_string())?;
    Ok(None)
}

fn save_result(
    conn: &mut Connection,
    input: &GenerateInput,
    snapshot: &ScopeSnapshot,
    mut definition: FlowDefinition,
) -> Result<GenerateResult, String> {
    let transaction = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| error.to_string())?;
    if execution::authority::project_root(&transaction, &input.project_id)? != snapshot.root {
        return Err("REQUIREMENT_BASELINE_CHANGED：项目目录已变化".into());
    }
    if let Some(result) = prior_request(&transaction, input)? {
        transaction.commit().map_err(|error| error.to_string())?;
        return Ok(result);
    }
    let current = build_snapshot_version(
        &snapshot.root,
        &input.scope,
        code_baseline(&snapshot.root)?,
        snapshot.schema_version,
    )?;
    if current.preview.scope_hash != snapshot.preview.scope_hash
        || current.receipt() != snapshot.receipt()
    {
        return Err(
            "REQUIREMENT_BASELINE_CHANGED：保存前完整需求范围、设计或代码基线已变化".into(),
        );
    }
    active_tasks(
        &transaction,
        &input.project_id,
        &snapshot.preview.planning_story_ids,
    )?;
    if let Some(result) = reuse_scope(&transaction, input, snapshot)? {
        transaction.commit().map_err(|error| error.to_string())?;
        return Ok(result);
    }
    let start = definition
        .nodes
        .iter_mut()
        .find(|node| node.kind == "start")
        .ok_or("REQUIREMENT_PLAN_INVALID：生成流程缺少开始节点")?;
    if !start.config.is_object() {
        return Err("REQUIREMENT_PLAN_INVALID：开始节点配置无效".into());
    }
    start.config["trigger"] = json!("manual");
    start.config["templateRef"] = json!("forward");
    start.config["requirementSource"] = snapshot.receipt();
    start.config["requirementSource"]["requestId"] = json!(input.request_id);
    let base_name = input.name.trim();
    let duplicate: bool = transaction.query_row("SELECT EXISTS(SELECT 1 FROM orchestration_flow WHERE projectId=?1 AND scope='code' AND name=?2)", params![input.project_id, base_name], |row| row.get(0)).map_err(|error| error.to_string())?;
    let name = if duplicate {
        format!(
            "{} · {}",
            base_name.chars().take(75).collect::<String>(),
            &new_id("flow")[5..13]
        )
    } else {
        base_name.into()
    };
    let flow = orchestration::flow::save(
        &transaction,
        &SaveFlowInput {
            id: None,
            project_id: input.project_id.clone(),
            scope: "code".into(),
            name,
            description: format!("根据{}生成的可编辑流程", snapshot.preview.title),
            revision: 0,
            definition,
        },
    )?;
    let changed = transaction.execute("UPDATE requirement_flow_request SET state='saved',flowId=?1,errorCode=NULL,updatedAt=?2 WHERE projectId=?3 AND requestId=?4 AND requestHash=?5 AND scopeHash=?6", params![flow.summary.id, now_ms(), input.project_id, input.request_id, request_hash(input)?, snapshot.preview.scope_hash]).map_err(|error| error.to_string())?;
    if changed != 1 {
        return Err("REQUIREMENT_RECEIPT_CONFLICT：原生成请求已变化".into());
    }
    // 文件系统与SQLite不能共用锁；提交前再核范围，启动时仍按权威回执复检。
    let final_snapshot = build_snapshot_version(
        &snapshot.root,
        &input.scope,
        code_baseline(&snapshot.root)?,
        snapshot.schema_version,
    )?;
    if final_snapshot.receipt() != snapshot.receipt() {
        return Err("REQUIREMENT_BASELINE_CHANGED：提交前需求范围或代码基线已变化".into());
    }
    transaction.commit().map_err(|error| error.to_string())?;
    Ok(snapshot.result(flow.summary.id, false))
}

fn with_connection<T>(
    action: impl FnOnce(&mut Connection) -> Result<T, String>,
) -> Result<T, String> {
    let mut guard = crate::db::conn()?;
    action(guard.as_mut().ok_or("数据库尚未初始化")?)
}

fn generate_with(
    input: &GenerateInput,
    planner: impl FnOnce(&str) -> Result<FlowDefinition, String>,
) -> Result<GenerateResult, String> {
    validate_input(input)?;
    let _permit = generation_permit(&input.project_id)?;
    if let Some(result) = with_connection(|conn| {
        ensure_schema(conn)?;
        prior_request(conn, input)
    })? {
        return Ok(result);
    }
    let schema_version = with_connection(|conn| request_snapshot_version(conn, input))?;
    let snapshot = load_snapshot_version(&input.project_id, &input.scope, schema_version)?;
    if snapshot.preview.scope_hash != input.expected_scope_hash {
        return Err(
            "REQUIREMENT_BASELINE_CHANGED：当前需求、设计、资格或代码基线已变化，请重新核对".into(),
        );
    }
    if snapshot.preview.planning_story_ids.is_empty() {
        return Err(format!(
            "REQUIREMENT_SCOPE_EMPTY：当前范围没有可规划需求。{}",
            serde_json::to_string(&snapshot.preview.excluded).unwrap_or_default()
        ));
    }
    if let Some(result) = with_connection(|conn| prepare_request(conn, input, &snapshot))? {
        return Ok(result);
    }
    let result = (|| {
        let definition = planner(&snapshot.context.to_string())?;
        let current = load_snapshot_version(&input.project_id, &input.scope, schema_version)?;
        if current.root != snapshot.root
            || current.preview.scope_hash != snapshot.preview.scope_hash
        {
            return Err(
                "REQUIREMENT_BASELINE_CHANGED：规划期间来源已变化，未保存流程，请重新核对".into(),
            );
        }
        with_connection(|conn| save_result(conn, input, &snapshot, definition))
    })();
    if let Err(error) = &result {
        let code = error
            .split(['：', ':', ' '])
            .next()
            .unwrap_or("REQUIREMENT_PLAN_FAILED");
        let _ = with_connection(|conn| {
            conn.execute("UPDATE requirement_flow_request SET state='failed',errorCode=?1,updatedAt=?2 WHERE projectId=?3 AND requestId=?4 AND state='planning'", params![code, now_ms(), input.project_id, input.request_id]).map(|_| ()).map_err(|error| error.to_string())
        });
    }
    result
}

fn require_main(window: &tauri::Window) -> Result<(), String> {
    if window.label() == "main" {
        Ok(())
    } else {
        Err("TRUSTED_MAIN_WINDOW_REQUIRED".into())
    }
}

#[tauri::command]
pub async fn requirement_orchestration_preview(
    window: tauri::Window,
    project_id: String,
    scope: RequirementScope,
) -> Result<ScopePreview, String> {
    require_main(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        load_snapshot(&project_id, &scope).map(|snapshot| snapshot.preview)
    })
    .await
    .map_err(|_| "REQUIREMENT_PREVIEW_INTERRUPTED")?
}

#[tauri::command]
pub async fn requirement_orchestration_generate(
    window: tauri::Window,
    app: tauri::AppHandle,
    input: GenerateInput,
) -> Result<GenerateResult, String> {
    require_main(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        generate_with(&input, |context| {
            let planning = orchestration::with_conn(|conn| {
                orchestration::planner::default_input(
                    conn,
                    &input.project_id,
                    "为当前选定需求生成可编辑的执行与验证流程",
                )
            })?;
            let context =
                serde_json::from_str(context).map_err(|_| "REQUIREMENT_SNAPSHOT_INVALID")?;
            orchestration::planner::draft_with_context(&app, &planning, &context)
                .map(|result| result.definition)
        })
    })
    .await
    .map_err(|_| "REQUIREMENT_GENERATION_INTERRUPTED")?
}

#[cfg(test)]
#[path = "requirement_orchestration_tests.rs"]
mod tests;
