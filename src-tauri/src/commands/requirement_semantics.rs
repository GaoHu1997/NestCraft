//! CR-107 FEAT-003: source-owned acceptance criteria, scenario and state contracts.
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RequirementCriterion {
    pub id: String,
    pub text: String,
    pub line: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ScenarioDesign {
    #[serde(default)]
    pub refs: Vec<String>,
    pub not_applicable: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ScenarioDesigns {
    pub ui: ScenarioDesign,
    pub lld: ScenarioDesign,
    pub db: ScenarioDesign,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ScenarioVerification {
    pub method: String,
    pub status: String,
    #[serde(default)]
    pub evidence_refs: Vec<String>,
}

/// A source declaration, not proof that a predecessor or its artifact revision exists.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ScenarioArtifactDependency {
    pub predecessor_story_id: String,
    pub artifact_key: String,
    #[serde(
        default,
        deserialize_with = "deserialize_expected_revision",
        skip_serializing_if = "Option::is_none"
    )]
    pub expected_revision: Option<String>,
}

fn deserialize_expected_revision<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<String>, D::Error> {
    String::deserialize(deserializer).map(Some)
}

/// A declared output path, validated against actual worker files at delivery time.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ScenarioArtifactOutput {
    pub artifact_key: String,
    pub relative_uri: String,
    #[serde(default)]
    pub allow_empty: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RequirementScenario {
    pub id: String,
    pub title: String,
    pub kind: String,
    pub given: String,
    pub when: String,
    pub then: String,
    pub acceptance_criteria: Vec<String>,
    pub design: ScenarioDesigns,
    #[serde(default)]
    pub artifact_dependencies: Vec<ScenarioArtifactDependency>,
    #[serde(default)]
    pub artifact_outputs: Vec<ScenarioArtifactOutput>,
    #[serde(default)]
    pub implementation_refs: Vec<String>,
    pub verification: ScenarioVerification,
    pub provenance: String,
}

/// Only leading labels define ACs. Inline links and narrative mentions do not.
pub fn acceptance_criteria(text: &str) -> Vec<RequirementCriterion> {
    acceptance_criteria_with_issues(text).0
}

pub(super) fn acceptance_criteria_with_issues(
    text: &str,
) -> (Vec<RequirementCriterion>, Vec<String>) {
    static LABEL: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(r"^AC-[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*").unwrap()
    });
    let mut out = Vec::new();
    let mut issues = Vec::new();
    let mut fence = None;
    for (index, line) in text.lines().enumerate() {
        let mut trimmed = line.trim();
        if let Some(marker @ (b'`' | b'~')) = trimmed.as_bytes().first().copied() {
            let length = trimmed.bytes().take_while(|ch| *ch == marker).count();
            if length >= 3 {
                match fence {
                    None => fence = Some((marker, length)),
                    Some((open_marker, open_length))
                        if marker == open_marker
                            && length >= open_length
                            && trimmed[length..].trim().is_empty() =>
                    {
                        fence = None;
                    }
                    _ => {}
                }
                continue;
            }
        }
        if fence.is_some() {
            continue;
        }
        let table = trimmed.starts_with('|');
        if table {
            trimmed = trimmed.trim_start_matches('|').trim_start();
        }
        trimmed = trimmed
            .strip_prefix("- ")
            .or_else(|| trimmed.strip_prefix("* "))
            .or_else(|| trimmed.strip_prefix("+ "))
            .unwrap_or(trimmed)
            .trim_start_matches('#')
            .trim_start();
        let emphasis = ["**", "__", "*", "_"]
            .into_iter()
            .find(|marker| trimmed.starts_with(*marker));
        if let Some(marker) = emphasis {
            trimmed = &trimmed[marker.len()..];
        }
        let Some(found) = LABEL.find(trimmed) else {
            continue;
        };
        let id = found.as_str();
        let rest = &trimmed[found.end()..];
        let rest = emphasis
            .and_then(|marker| rest.strip_prefix(marker))
            .unwrap_or(rest);
        let body = rest.trim_start();
        // A range or a group of IDs names existing criteria rather than defining one.
        if body.starts_with(['~', '～', '、', '／'])
            || (table && body.starts_with([',', '，', '/']))
        {
            continue;
        }
        let has_definition_separator = rest.is_empty()
            || rest.starts_with(char::is_whitespace)
            || rest.starts_with(['：', ':', '|', '（', '(']);
        if !has_definition_separator || !id[3..].contains('-') {
            // A short ID in an evidence table is an existing reference; a leading
            // label with a body outside a table is a definition we cannot compile.
            if !table || id[3..].contains('-') {
                issues.push(format!("第 {} 行验收标准写法无法识别：{id}", index + 1));
            }
            continue;
        }
        out.push(RequirementCriterion {
            id: id.to_string(),
            text: line.trim().to_string(),
            line: index + 1,
        });
    }
    (out, issues)
}

pub fn parse_scenarios(
    entity_id: Option<&str>,
    text: &str,
    criteria: &[RequirementCriterion],
) -> Result<Vec<RequirementScenario>, String> {
    let mut payload = None;
    let mut current = None::<String>;
    let mut other_fence: Option<(u8, usize)> = None;
    for line in text.lines() {
        let trimmed = line.trim();
        if current.is_some() {
            if trimmed == "```" {
                if payload.is_some() {
                    return Err(
                        "SCENARIO_INVALID: 一个 Story 只能有一个 requirement-scenarios 块".into(),
                    );
                }
                payload = current.take();
            } else {
                current.as_mut().unwrap().push_str(line);
                current.as_mut().unwrap().push('\n');
            }
        } else if let Some(marker @ (b'`' | b'~')) = trimmed.as_bytes().first().copied() {
            let length = trimmed.bytes().take_while(|ch| *ch == marker).count();
            if length < 3 {
                continue;
            }
            let tag = trimmed[length..].trim();
            if let Some((open_marker, open_length)) = other_fence {
                if marker == open_marker && length >= open_length && tag.is_empty() {
                    other_fence = None;
                }
            } else if trimmed == "```requirement-scenarios" {
                current = Some(String::new());
            } else if tag.starts_with("requirement-scenarios") {
                return Err(
                    "SCENARIO_INVALID: 不支持的 requirement-scenarios 块版本或围栏写法".into(),
                );
            } else {
                other_fence = Some((marker, length));
            }
        }
    }
    if current.is_some() {
        return Err("SCENARIO_INVALID: 场景块未闭合".into());
    }
    let Some(payload) = payload else {
        return Ok(Vec::new());
    };
    let Some(number) = entity_id.and_then(|id| id.strip_prefix("STORY-")) else {
        return Err("SCENARIO_INVALID: 结构化场景必须属于稳定 STORY 编号".into());
    };
    if number.is_empty() || !number.chars().all(|ch| ch.is_ascii_digit()) {
        return Err("SCENARIO_INVALID: Story 编号非法".into());
    }
    let scenarios: Vec<RequirementScenario> =
        serde_json::from_str(&payload).map_err(|error| format!("SCENARIO_INVALID: {error}"))?;
    let prefix = format!("SC-STORY-{number}-");
    let known: HashSet<&str> = criteria
        .iter()
        .map(|criterion| criterion.id.as_str())
        .collect();
    let mut ids = HashSet::new();
    let mut output_keys = HashSet::new();
    let mut output_paths = HashSet::new();
    for scenario in &scenarios {
        let suffix = scenario.id.strip_prefix(&prefix).unwrap_or("");
        if suffix.len() != 2 || !suffix.chars().all(|ch| ch.is_ascii_digit()) || suffix == "00" {
            return Err(format!(
                "SCENARIO_INVALID: {} 不属于 {prefix}<两位非零序号>",
                scenario.id
            ));
        }
        if !ids.insert(&scenario.id) {
            return Err(format!("SCENARIO_INVALID: 场景编号重复 {}", scenario.id));
        }
        if [
            &scenario.title,
            &scenario.given,
            &scenario.when,
            &scenario.then,
            &scenario.verification.method,
        ]
        .iter()
        .any(|value| value.trim().is_empty())
        {
            return Err(format!(
                "SCENARIO_INVALID: {} 缺少标题、Given/When/Then 或验证方法",
                scenario.id
            ));
        }
        if !["normal", "error", "permission", "boundary"].contains(&scenario.kind.as_str()) {
            return Err(format!("SCENARIO_INVALID: {} 类型非法", scenario.id));
        }
        if !["explicit", "observed", "inferred", "unknown"].contains(&scenario.provenance.as_str())
        {
            return Err(format!("SCENARIO_INVALID: {} 来源类型非法", scenario.id));
        }
        if !["not-run", "passed", "failed", "blocked"]
            .contains(&scenario.verification.status.as_str())
        {
            return Err(format!("SCENARIO_INVALID: {} 验证状态非法", scenario.id));
        }
        if scenario.verification.status == "passed"
            && scenario.verification.evidence_refs.is_empty()
        {
            return Err(format!(
                "SCENARIO_INVALID: {} 声称验证通过但没有证据引用",
                scenario.id
            ));
        }
        if scenario.acceptance_criteria.is_empty()
            || scenario
                .acceptance_criteria
                .iter()
                .any(|id| !known.contains(id.as_str()))
        {
            return Err(format!(
                "SCENARIO_INVALID: {} 引用了未定义 AC 或没有关联 AC",
                scenario.id
            ));
        }
        if scenario
            .acceptance_criteria
            .iter()
            .collect::<HashSet<_>>()
            .len()
            != scenario.acceptance_criteria.len()
        {
            return Err(format!("SCENARIO_INVALID: {} 重复关联 AC", scenario.id));
        }
        validate_artifact_dependencies(entity_id.unwrap(), scenario)?;
        for output in &scenario.artifact_outputs {
            if !valid_artifact_key(&output.artifact_key)
                || !valid_artifact_path(&output.relative_uri)
            {
                return Err(format!(
                    "SCENARIO_OUTPUT_INVALID: {} 的输出逻辑键或相对产物路径非法",
                    scenario.id
                ));
            }
            if !output_keys.insert(output.artifact_key.as_str())
                || !output_paths.insert(output.relative_uri.to_lowercase())
            {
                return Err(format!(
                    "SCENARIO_OUTPUT_DUPLICATE: {} 的输出逻辑键或规范路径在同一 Story 内重复",
                    scenario.id
                ));
            }
        }
        for (kind, design) in [
            ("ui", &scenario.design.ui),
            ("lld", &scenario.design.lld),
            ("db", &scenario.design.db),
        ] {
            let no_reason = design
                .not_applicable
                .as_deref()
                .map(str::trim)
                .unwrap_or("")
                .is_empty();
            if (design.refs.is_empty() && no_reason)
                || (!design.refs.is_empty() && !no_reason)
                || design.refs.iter().any(|value| value.trim().is_empty())
            {
                return Err(format!(
                    "SCENARIO_INVALID: {} 的 {kind} 必须提供引用或不适用理由（不能同时提供）",
                    scenario.id
                ));
            }
        }
    }
    Ok(scenarios)
}

fn valid_artifact_key(key: &str) -> bool {
    static ARTIFACT_KEY: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(r"^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$").unwrap()
    });
    key.len() <= 128 && ARTIFACT_KEY.is_match(key)
}

fn valid_artifact_path(relative: &str) -> bool {
    if relative.len() > 4096
        || relative.chars().any(|ch| {
            ch.is_control() || matches!(ch, '\\' | ':' | '"' | '<' | '>' | '|' | '?' | '*')
        })
    {
        return false;
    }
    let mut parts = relative.split('/');
    if [".git", ".nestcraft-evidence", ".nestcraft-verification"]
        .iter()
        .any(|host| {
            relative
                .split('/')
                .next()
                .is_some_and(|p| p.eq_ignore_ascii_case(host))
        })
    {
        return false;
    }
    parts.all(|part| {
        if part.is_empty() || part.ends_with([' ', '.']) {
            return false;
        }
        let stem = part
            .split('.')
            .next()
            .unwrap_or_default()
            .trim_end_matches(' ')
            .to_ascii_uppercase();
        !matches!(
            stem.as_str(),
            "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
        ) && !stem
            .strip_prefix("COM")
            .or_else(|| stem.strip_prefix("LPT"))
            .is_some_and(|suffix| {
                matches!(
                    suffix,
                    "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
                )
            })
    })
}

fn validate_artifact_dependencies(
    owner_story_id: &str,
    scenario: &RequirementScenario,
) -> Result<(), String> {
    let mut declared = HashSet::new();
    for dependency in &scenario.artifact_dependencies {
        let number = dependency
            .predecessor_story_id
            .strip_prefix("STORY-")
            .unwrap_or("");
        if number.len() < 3
            || !number.bytes().all(|ch| ch.is_ascii_digit())
            || number.bytes().all(|ch| ch == b'0')
        {
            return Err(format!(
                "SCENARIO_DEPENDENCY_INVALID: {} 的前置 Story 编号非法",
                scenario.id
            ));
        }
        let owner_number = owner_story_id.strip_prefix("STORY-").unwrap_or("");
        if dependency.predecessor_story_id == owner_story_id
            || number.trim_start_matches('0') == owner_number.trim_start_matches('0')
        {
            return Err(format!(
                "SCENARIO_DEPENDENCY_INVALID: {} 不能依赖所属 Story 自身",
                scenario.id
            ));
        }
        if !valid_artifact_key(&dependency.artifact_key) {
            return Err(format!(
                "SCENARIO_DEPENDENCY_INVALID: {} 的 artifactKey 必须是安全的稳定逻辑名称，不能是路径",
                scenario.id
            ));
        }
        if !declared.insert((
            dependency.predecessor_story_id.as_str(),
            dependency.artifact_key.as_str(),
        )) {
            return Err(format!(
                "SCENARIO_DEPENDENCY_INVALID: {} 重复声明同一前置 Story 和 artifactKey",
                scenario.id
            ));
        }
        if let Some(revision) = &dependency.expected_revision {
            let digest = revision.strip_prefix("sha256:").unwrap_or("");
            if digest.len() != 64
                || !digest
                    .bytes()
                    .all(|ch| ch.is_ascii_digit() || (b'a'..=b'f').contains(&ch))
            {
                return Err(format!(
                    "SCENARIO_DEPENDENCY_INVALID: {} 的 expectedRevision 必须是规范 SHA-256 标识；实际修订仍须由宿主核验",
                    scenario.id
                ));
            }
        }
    }
    Ok(())
}

/// A content writer cannot create or perform business approval/acceptance transitions.
pub fn validate_ai_requirement_status(
    current: Option<&str>,
    requested: Option<&str>,
    creating: bool,
) -> Result<Option<String>, String> {
    if !creating {
        if requested.is_some() && requested != current {
            return Err("REQUIREMENT_STATUS_FORBIDDEN: AI 内容编辑不能修改需求业务状态，请使用可信用户决定入口".into());
        }
        return Ok(current.map(str::to_string));
    }
    let next = requested.unwrap_or("待确认");
    if !["待澄清", "待确认", "draft", "pending_confirmation"].contains(&next) {
        return Err("REQUIREMENT_STATUS_FORBIDDEN: AI 新建需求只能处于待澄清或待确认，不能自行确认、开发或验收".into());
    }
    Ok(Some(next.to_string()))
}

pub fn validate_ai_requirement_edit(previous: Option<&str>, next: &str) -> Result<(), String> {
    let after = super::parse_front_matter(next);
    let before = previous.map(super::parse_front_matter).unwrap_or_default();
    validate_ai_requirement_status(
        before.get("status").map(String::as_str),
        after.get("status").map(String::as_str),
        previous.is_none(),
    )?;
    if previous.is_some() && before.get("status") != after.get("status") {
        return Err(
            "REQUIREMENT_STATUS_FORBIDDEN: AI 内容编辑必须保留原业务状态（包括未声明状态）".into(),
        );
    }
    let criteria = acceptance_criteria(next);
    let mut ids = HashSet::new();
    if criteria.iter().any(|criterion| !ids.insert(&criterion.id)) {
        return Err("REQUIREMENT_AC_DUPLICATE: 验收标准编号重复".into());
    }
    let next_scenarios = parse_scenarios(after.get("id").map(String::as_str), next, &criteria)?;
    let previous_criteria = previous.map(acceptance_criteria).unwrap_or_default();
    let previous_scenarios = match previous {
        Some(text) => parse_scenarios(
            before.get("id").map(String::as_str),
            text,
            &previous_criteria,
        )?,
        None => Vec::new(),
    };
    for scenario in &next_scenarios {
        match previous_scenarios.iter().find(|old| old.id == scenario.id) {
            Some(old)
                if old.verification.status != scenario.verification.status
                    || old.verification.evidence_refs != scenario.verification.evidence_refs =>
            {
                return Err(format!(
                    "REQUIREMENT_VERIFICATION_FORBIDDEN: AI 内容编辑不能修改 {} 的验证状态或证据，请使用可信评审入口",
                    scenario.id
                ));
            }
            None if scenario.verification.status != "not-run"
                || !scenario.verification.evidence_refs.is_empty() =>
            {
                return Err(format!(
                    "REQUIREMENT_VERIFICATION_FORBIDDEN: AI 新建场景 {} 只能未执行且无验证证据",
                    scenario.id
                ));
            }
            _ => {}
        }
    }
    // A content edit must not erase an existing result or attach it to different
    // behavior/criteria under the same stable ID. Evidence is decided elsewhere.
    for old in previous_scenarios.iter().filter(|scenario| {
        scenario.verification.status != "not-run" || !scenario.verification.evidence_refs.is_empty()
    }) {
        if next_scenarios.iter().find(|scenario| scenario.id == old.id) != Some(old)
            || old.acceptance_criteria.iter().any(|id| {
                let old_definitions: Vec<&str> = previous_criteria
                    .iter()
                    .filter(|criterion| &criterion.id == id)
                    .map(|criterion| criterion.text.as_str())
                    .collect();
                let next_definitions: Vec<&str> = criteria
                    .iter()
                    .filter(|criterion| &criterion.id == id)
                    .map(|criterion| criterion.text.as_str())
                    .collect();
                old_definitions != next_definitions
            })
        {
            return Err(format!(
                "REQUIREMENT_VERIFICATION_FORBIDDEN: AI 内容编辑必须保留 {} 的已有验证事实、场景及关联验收标准",
                old.id
            ));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scenario(id: &str, ac: &str) -> RequirementScenario {
        RequirementScenario {
            id: id.into(),
            title: "拒绝越权状态".into(),
            kind: "permission".into(),
            given: "AI 没有用户验收授权".into(),
            when: "AI 编辑 Story".into(),
            then: "状态不变".into(),
            acceptance_criteria: vec![ac.into()],
            design: ScenarioDesigns {
                ui: ScenarioDesign {
                    refs: vec![],
                    not_applicable: Some("仅后台契约".into()),
                },
                lld: ScenarioDesign {
                    refs: vec!["docs/LLD/example.md#boundary".into()],
                    not_applicable: None,
                },
                db: ScenarioDesign {
                    refs: vec![],
                    not_applicable: Some("复用现行结构，无迁移".into()),
                },
            },
            artifact_dependencies: vec![],
            artifact_outputs: vec![],
            implementation_refs: vec![],
            verification: ScenarioVerification {
                method: "Rust单测".into(),
                status: "not-run".into(),
                evidence_refs: vec![],
            },
            provenance: "explicit".into(),
        }
    }

    #[test]
    fn scenarios_require_story_local_ids_known_ac_design_and_evidence() {
        let criteria = vec![RequirementCriterion {
            id: "AC-STORY-017-11".into(),
            text: "AC-STORY-017-11：样例".into(),
            line: 2,
        }];
        let valid = format!(
            "# Story\n\nAC-STORY-017-11：样例\n\n```requirement-scenarios\n{}\n```",
            serde_json::to_string(&vec![scenario("SC-STORY-017-01", "AC-STORY-017-11")]).unwrap()
        );
        assert_eq!(
            parse_scenarios(Some("STORY-017"), &valid, &criteria)
                .unwrap()
                .len(),
            1
        );

        let wrong_story = valid.replace("SC-STORY-017-01", "SC-STORY-018-01");
        assert!(parse_scenarios(Some("STORY-017"), &wrong_story, &criteria)
            .unwrap_err()
            .contains("不属于"));
        let unknown_ac = valid.replace("AC-STORY-017-11\"", "AC-STORY-017-99\"");
        assert!(parse_scenarios(Some("STORY-017"), &unknown_ac, &criteria)
            .unwrap_err()
            .contains("未定义 AC"));
        let duplicate = format!(
            "# Story\n\n```requirement-scenarios\n{}\n```",
            serde_json::to_string(&vec![
                scenario("SC-STORY-017-01", "AC-STORY-017-11"),
                scenario("SC-STORY-017-01", "AC-STORY-017-11")
            ])
            .unwrap()
        );
        assert!(parse_scenarios(Some("STORY-017"), &duplicate, &criteria)
            .unwrap_err()
            .contains("重复"));
        let mut missing_given = scenario("SC-STORY-017-01", "AC-STORY-017-11");
        missing_given.given.clear();
        let missing = format!(
            "```requirement-scenarios\n{}\n```",
            serde_json::to_string(&vec![missing_given]).unwrap()
        );
        assert!(parse_scenarios(Some("STORY-017"), &missing, &criteria)
            .unwrap_err()
            .contains("缺少标题"));
        let mut passed_without_evidence = scenario("SC-STORY-017-01", "AC-STORY-017-11");
        passed_without_evidence.verification.status = "passed".into();
        let no_evidence = format!(
            "```requirement-scenarios\n{}\n```",
            serde_json::to_string(&vec![passed_without_evidence]).unwrap()
        );
        assert!(parse_scenarios(Some("STORY-017"), &no_evidence, &criteria)
            .unwrap_err()
            .contains("没有证据"));
    }

    fn dependency(
        predecessor: &str,
        key: &str,
        revision: Option<&str>,
    ) -> ScenarioArtifactDependency {
        ScenarioArtifactDependency {
            predecessor_story_id: predecessor.into(),
            artifact_key: key.into(),
            expected_revision: revision.map(str::to_string),
        }
    }

    #[test]
    fn scenario_artifact_dependencies_are_optional_explicit_and_camel_case() {
        let criteria = vec![RequirementCriterion {
            id: "AC-STORY-017-11".into(),
            text: "AC-STORY-017-11：场景依赖声明".into(),
            line: 2,
        }];
        let legacy = story(&[scenario("SC-STORY-017-01", "AC-STORY-017-11")]);
        let legacy = format!("{legacy}\n先读取 STORY-016 的 project.design-index。\n```json\n{{\"artifactDependencies\":[{{\"predecessorStoryId\":\"STORY-016\",\"artifactKey\":\"project.design-index\"}}]}}\n```\n");
        let legacy = parse_scenarios(Some("STORY-017"), &legacy, &criteria).unwrap();
        assert!(legacy[0].artifact_dependencies.is_empty());

        let mut item = scenario("SC-STORY-017-01", "AC-STORY-017-11");
        item.artifact_dependencies = vec![
            dependency("STORY-016", "project.design-index", None),
            dependency("STORY-023", "release.bundle", None),
        ];
        let parsed =
            parse_scenarios(Some("STORY-017"), &story(&[item.clone()]), &criteria).unwrap();
        assert_eq!(parsed[0].artifact_dependencies, item.artifact_dependencies);
        let json = serde_json::to_value(&parsed[0]).unwrap();
        let dependencies = json["artifactDependencies"].as_array().unwrap();
        assert_eq!(dependencies.len(), 2);
        assert_eq!(dependencies[0]["predecessorStoryId"], "STORY-016");
        assert_eq!(dependencies[0]["artifactKey"], "project.design-index");
        assert!(dependencies[0].get("expectedRevision").is_none());
        assert!(json.get("artifact_dependencies").is_none());
        assert!(dependencies[1].get("expectedRevision").is_none());
        let declared_revision = dependency(
            "STORY-023",
            "release.bundle",
            Some(&format!("sha256:{}", "a".repeat(64))),
        );
        let json = serde_json::to_string(&declared_revision).unwrap();
        let round_trip: ScenarioArtifactDependency = serde_json::from_str(&json).unwrap();
        assert_eq!(
            round_trip, declared_revision,
            "未知预期声明不能被静默删字段"
        );
        item.artifact_dependencies = vec![declared_revision];
        assert_eq!(
            parse_scenarios(Some("STORY-017"), &story(&[item.clone()]), &criteria).unwrap(),
            [item]
        );

        let missing = story(&[scenario("SC-STORY-017-01", "AC-STORY-017-11")]);
        let raw = missing
            .replace(",\"artifactDependencies\":[]", "")
            .replace("\"artifactDependencies\":[],", "");
        // Deserialize an explicitly null field as malformed; it is not an empty declaration.
        let null_field = story(&[scenario("SC-STORY-017-01", "AC-STORY-017-11")]).replace(
            "\"artifactDependencies\":[]",
            "\"artifactDependencies\":null",
        );
        assert!(parse_scenarios(Some("STORY-017"), &null_field, &criteria).is_err());
        assert_eq!(
            parse_scenarios(Some("STORY-017"), &raw, &criteria).unwrap()[0]
                .artifact_dependencies
                .len(),
            0
        );
    }

    #[test]
    fn scenario_artifact_dependencies_reject_bad_ids_keys_revisions_and_duplicates() {
        let valid_owner = "STORY-017";
        let base = scenario("SC-STORY-017-01", "AC-STORY-017-11");
        let validate = |scenario: &RequirementScenario| {
            let criteria = vec![RequirementCriterion {
                id: "AC-STORY-017-11".into(),
                text: "AC-STORY-017-11：依赖".into(),
                line: 2,
            }];
            parse_scenarios(Some(valid_owner), &story(&[scenario.clone()]), &criteria)
        };

        for invalid in [
            "",
            "STORY-12",
            "STORY-000",
            "STORY-ABC",
            "../STORY-016",
            " STORY-016",
        ] {
            let mut value = base.clone();
            value.artifact_dependencies = vec![dependency(invalid, "docs.plan", None)];
            assert!(validate(&value).is_err(), "accepted {invalid}");
        }
        let mut self_dependency = base.clone();
        self_dependency.artifact_dependencies = vec![dependency(valid_owner, "docs.plan", None)];
        assert!(validate(&self_dependency).unwrap_err().contains("自身"));
        self_dependency.artifact_dependencies = vec![dependency("STORY-0017", "docs.plan", None)];
        assert!(validate(&self_dependency).unwrap_err().contains("自身"));

        for invalid in [
            "",
            "../file",
            "a/b",
            "a\\b",
            "C:artifact",
            "Upper",
            "a..b",
            "a--b",
            "a_",
            "a ",
            "雪",
        ] {
            let mut value = base.clone();
            value.artifact_dependencies = vec![dependency("STORY-016", invalid, None)];
            assert!(validate(&value).is_err(), "accepted key {invalid:?}");
        }
        let mut too_long = base.clone();
        too_long.artifact_dependencies = vec![dependency(
            "STORY-016",
            &format!("a{}", "b".repeat(128)),
            None,
        )];
        assert!(validate(&too_long).is_err());

        for invalid in [
            "",
            "sha256:abc",
            &format!("sha256:{}", "A".repeat(64)),
            &format!("sha256:{}x", "a".repeat(64)),
        ] {
            let mut value = base.clone();
            value.artifact_dependencies = vec![dependency("STORY-016", "docs.plan", Some(invalid))];
            assert!(validate(&value).is_err(), "accepted revision {invalid}");
        }

        let mut duplicate = base.clone();
        duplicate.artifact_dependencies = vec![
            dependency("STORY-016", "docs.plan", None),
            dependency(
                "STORY-016",
                "docs.plan",
                Some(&format!("sha256:{}", "a".repeat(64))),
            ),
        ];
        assert!(validate(&duplicate).unwrap_err().contains("重复声明"));

        let encoded = serde_json::to_string(&vec![base]).unwrap();
        let malformed = encoded.replace("\"artifactDependencies\":[]", "\"artifactDependencies\":[{\"predecessorStoryId\":\"STORY-016\",\"artifactKey\":\"docs.plan\",\"unexpected\":true}]");
        let text = format!(
            "# Story\n\nAC-STORY-017-11：依赖\n\n```requirement-scenarios\n{malformed}\n```\n"
        );
        assert!(parse_scenarios(
            Some(valid_owner),
            &text,
            &[RequirementCriterion {
                id: "AC-STORY-017-11".into(),
                text: "AC-STORY-017-11：依赖".into(),
                line: 2
            }]
        )
        .is_err());
    }

    #[test]
    fn requirement_scenario_versions_and_verified_dependency_meaning_are_protected() {
        let criteria = vec![RequirementCriterion {
            id: "AC-STORY-017-11".into(),
            text: "AC-STORY-017-11：场景版本".into(),
            line: 2,
        }];
        let input = story(&[scenario("SC-STORY-017-01", "AC-STORY-017-11")]);
        for block in [
            input.replace("```requirement-scenarios", "```requirement-scenarios-v2"),
            input.replace("```requirement-scenarios", "~~~requirement-scenarios"),
        ] {
            assert!(parse_scenarios(Some("STORY-017"), &block, &criteria).is_err());
        }

        let mut verified = scenario("SC-STORY-017-01", "AC-STORY-017-11");
        verified.verification.status = "passed".into();
        verified.verification.evidence_refs = vec!["trusted.md#case".into()];
        verified.artifact_dependencies =
            vec![dependency("STORY-016", "project.design-index", None)];
        let before = story(&[verified.clone()]);
        verified.artifact_dependencies[0].artifact_key = "project.other-index".into();
        assert!(validate_ai_requirement_edit(Some(&before), &story(&[verified])).is_err());

        let mut unrun = scenario("SC-STORY-017-01", "AC-STORY-017-11");
        unrun.artifact_dependencies = vec![dependency("STORY-016", "project.design-index", None)];
        let before = story(&[unrun.clone()]);
        unrun.artifact_dependencies[0].artifact_key = "project.updated-index".into();
        assert!(validate_ai_requirement_edit(Some(&before), &story(&[unrun])).is_ok());
    }

    fn output(key: &str, path: &str) -> ScenarioArtifactOutput {
        ScenarioArtifactOutput {
            artifact_key: key.into(),
            relative_uri: path.into(),
            allow_empty: false,
        }
    }

    fn parse_story(text: &str) -> Result<Vec<RequirementScenario>, String> {
        parse_scenarios(Some("STORY-017"), text, &acceptance_criteria(text))
    }

    #[test]
    fn scenario_outputs_only_come_from_authoritative_blocks_with_strict_defaults() {
        let base = scenario("SC-STORY-017-01", "AC-STORY-017-11");
        let empty = story(std::slice::from_ref(&base));
        let missing = empty.replace(",\"artifactOutputs\":[]", "");
        assert_eq!(parse_story(&empty).unwrap(), parse_story(&missing).unwrap());
        let mut with_outputs = base;
        let mut second = output("report.index", "成果/index.txt");
        second.allow_empty = true;
        with_outputs.artifact_outputs =
            vec![output("report.final", "deliverables/report.md"), second];
        let declared = story(std::slice::from_ref(&with_outputs));
        let defaulted = declared.replace(",\"allowEmpty\":false", "");
        assert_eq!(parse_story(&defaulted).unwrap(), [with_outputs]);
        let fake_example = format!("````markdown\n~~~json\n```\n{declared}\n````\n{missing}\n正文提到 deliverables/report.md。");
        assert!(parse_story(&fake_example).unwrap()[0]
            .artifact_outputs
            .is_empty());
        for bad in [
            empty.replace("\"artifactOutputs\":[]", "\"artifactOutputs\":null"),
            defaulted.replace("\"allowEmpty\":true", "\"allowEmpty\":null"),
            defaulted.replace("\"allowEmpty\":true", "\"extra\":true"),
            defaulted.replace(
                "\"id\":\"SC-STORY-017-01\"",
                "\"id\":\"SC-STORY-017-01\",\"extra\":0",
            ),
        ] {
            assert!(parse_story(&bad).is_err());
        }
        assert!(
            parse_scenarios(Some("FEAT-003"), &declared, &acceptance_criteria(&declared)).is_err()
        );
    }

    #[test]
    fn scenario_outputs_reject_unsafe_paths_and_story_wide_aliases() {
        let base = scenario("SC-STORY-017-01", "AC-STORY-017-11");
        let mut first = base.clone();
        for path in [
            "",
            "/absolute",
            "C:/file",
            "a\\b",
            "a/b:ads",
            "a//b",
            "a/./b",
            "a/../b",
            "a/",
            "a/b.",
            "a/b ",
            "a/b\n",
            "a/b?",
            "CON",
            "x/PRN.log",
            "x/LPT9.txt",
            "x/COM¹.txt",
            "x/AUX .txt",
            ".nestcraft-evidence",
            ".NESTCRAFT-EVIDENCE/file",
            ".nestcraft-verification/file",
            ".Git/config",
        ] {
            first.artifact_outputs = vec![output("report.final", path)];
            assert!(
                parse_story(&story(std::slice::from_ref(&first)))
                    .unwrap_err()
                    .contains("SCENARIO_OUTPUT_INVALID"),
                "accepted {path:?}"
            );
        }
        for key in [
            "",
            "report/final",
            "Report.Final",
            "report..final",
            &"a".repeat(129),
        ] {
            first.artifact_outputs = vec![output(key, "dir/file")];
            assert!(
                parse_story(&story(std::slice::from_ref(&first))).is_err(),
                "accepted {key:?}"
            );
        }
        first.artifact_outputs = vec![output("report.final", "Output/Report.md")];
        let mut second = base;
        second.id = "SC-STORY-017-02".into();
        for duplicate in [
            output("report.final", "other.md"),
            output("report.other", "output/REPORT.md"),
        ] {
            second.artifact_outputs = vec![duplicate];
            assert!(parse_story(&story(&[first.clone(), second.clone()]))
                .unwrap_err()
                .contains("SCENARIO_OUTPUT_DUPLICATE"));
        }
    }

    #[test]
    fn ai_output_edits_cannot_reuse_or_create_verification_facts() {
        let mut item = scenario("SC-STORY-017-01", "AC-STORY-017-11");
        item.artifact_outputs = vec![output("report.final", "a.md")];
        let new = story(std::slice::from_ref(&item));
        assert!(validate_ai_requirement_edit(None, &new).is_ok());
        item.verification.status = "passed".into();
        item.verification.evidence_refs = vec!["evidence.md".into()];
        let verified = story(std::slice::from_ref(&item));
        assert!(validate_ai_requirement_edit(None, &verified).is_err());
        assert!(
            validate_ai_requirement_edit(Some(&verified), &verified.replace("a.md", "b.md"))
                .is_err()
        );
        item.artifact_outputs.clear();
        assert!(validate_ai_requirement_edit(Some(&verified), &story(&[item])).is_err());
    }

    #[test]
    fn feature_manifest_freezes_outputs_dependencies_and_source_changes() {
        let root = std::env::temp_dir().join(format!(
            "nestcraft-req-dependencies-{}",
            uuid::Uuid::new_v4()
        ));
        let plan = root.join("docs/Plan");
        std::fs::create_dir_all(plan.join("Epic")).unwrap();
        std::fs::create_dir_all(plan.join("Feature")).unwrap();
        std::fs::create_dir_all(plan.join("Story")).unwrap();
        std::fs::create_dir_all(root.join("docs/LLD")).unwrap();
        std::fs::write(root.join("AGENTS.md"), "# isolated rules\n").unwrap();
        std::fs::write(root.join("docs/LLD/example.md"), "# LLD\n").unwrap();
        std::fs::write(
            plan.join("Epic/EPIC-001-target.md"),
            "---\nid: EPIC-001\ntype: epic\n---\n# Epic\n",
        )
        .unwrap();
        std::fs::write(
            plan.join("Feature/FEAT-003-capability.md"),
            "---\nid: FEAT-003\ntype: feature\nparent: EPIC-001\n---\n# Feature\n",
        )
        .unwrap();
        let mut scenario = scenario("SC-STORY-017-01", "AC-STORY-017-11");
        scenario.artifact_dependencies =
            vec![dependency("STORY-016", "project.design-index", None)];
        scenario.artifact_outputs = vec![output("report.final", "deliverables/report.md")];
        let content = format!(
            "---\nid: STORY-017\ntype: story\nparent: FEAT-003\n---\n# Story\n\nAC-STORY-017-11：依赖契约\n\n```requirement-scenarios\n{}\n```\n",
            serde_json::to_string(&[scenario.clone()]).unwrap()
        );
        let source = plan.join("Story/STORY-017-story.md");
        std::fs::write(&source, &content).unwrap();
        let another = content.replace("017", "018");
        std::fs::write(plan.join("Story/STORY-018-story.md"), another).unwrap();

        let before =
            crate::commands::projects::compile_feature_manifest(&root, "FEAT-003").unwrap();
        assert!(before.ready, "{:?}", before.blocking_issues);
        let frozen_text = &before
            .obligations
            .iter()
            .find(|item| item.kind == "scenario")
            .unwrap()
            .text;
        let frozen: RequirementScenario = serde_json::from_str(frozen_text).unwrap();
        assert_eq!(frozen.artifact_dependencies, scenario.artifact_dependencies);
        assert_eq!(frozen.artifact_outputs, scenario.artifact_outputs);
        assert_eq!(before.stories.len(), 2);
        assert!(before
            .stories
            .iter()
            .all(|s| s.scenarios[0].artifact_outputs == frozen.artifact_outputs));

        let changed_content = content.replace("deliverables/report.md", "deliverables/revised.md");
        std::fs::write(&source, changed_content).unwrap();
        let after = crate::commands::projects::compile_feature_manifest(&root, "FEAT-003").unwrap();
        assert!(after.ready, "{:?}", after.blocking_issues);
        assert_ne!(before.manifest_hash, after.manifest_hash);
        assert_ne!(
            before.stories[0].document_hash,
            after.stories[0].document_hash
        );
        assert_ne!(
            before
                .obligations
                .iter()
                .find(|item| item.kind == "scenario")
                .unwrap()
                .item_hash,
            after
                .obligations
                .iter()
                .find(|item| item.kind == "scenario")
                .unwrap()
                .item_hash
        );
        let pinned_content = content.replace(
            "\"artifactKey\":\"project.design-index\"",
            &format!(
                "\"artifactKey\":\"project.design-index\",\"expectedRevision\":\"sha256:{}\"",
                "a".repeat(64)
            ),
        );
        std::fs::write(&source, &pinned_content).unwrap();
        let pinned =
            crate::commands::projects::compile_feature_manifest(&root, "FEAT-003").unwrap();
        assert!(pinned.ready, "{:?}", pinned.blocking_issues);
        assert_eq!(
            pinned.stories[0].scenarios[0].artifact_dependencies[0].expected_revision,
            Some(format!("sha256:{}", "a".repeat(64)))
        );
        std::fs::write(
            &source,
            pinned_content.replace(&format!("\"sha256:{}\"", "a".repeat(64)), "null"),
        )
        .unwrap();
        let invalid =
            crate::commands::projects::compile_feature_manifest(&root, "FEAT-003").unwrap();
        assert!(!invalid.ready);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn ai_status_and_content_cannot_self_confirm_or_complete() {
        for forbidden in ["已确认", "开发中", "已完成", "completed", "accepted"] {
            assert!(validate_ai_requirement_status(None, Some(forbidden), true).is_err());
        }
        assert_eq!(
            validate_ai_requirement_status(None, None, true)
                .unwrap()
                .as_deref(),
            Some("待确认")
        );
        assert_eq!(
            validate_ai_requirement_status(Some("已完成"), None, false)
                .unwrap()
                .as_deref(),
            Some("已完成")
        );
        assert!(validate_ai_requirement_status(Some("已完成"), Some("开发中"), false).is_err());
        let previous = "---\nid: STORY-001\ntype: story\nstatus: 待确认\n---\n# Story\n";
        let forged = previous.replace("status: 待确认", "status: 已完成");
        assert!(validate_ai_requirement_edit(Some(previous), &forged).is_err());
        let statusless = "---\nid: STORY-001\ntype: story\n---\n# Story\n";
        let forged = statusless.replace("type: story\n", "type: story\nstatus: 已确认\n");
        assert!(validate_ai_requirement_edit(Some(statusless), &forged).is_err());
    }

    fn story(scenarios: &[RequirementScenario]) -> String {
        format!(
            "---\nid: STORY-017\ntype: story\nstatus: 待确认\n---\n# Story\n\nAC-STORY-017-11：拒绝未经可信评审的结果\n\n```requirement-scenarios\n{}\n```\n",
            serde_json::to_string(scenarios).unwrap()
        )
    }

    #[test]
    fn ai_cannot_self_sign_new_or_existing_scenario_results() {
        let initial = scenario("SC-STORY-017-01", "AC-STORY-017-11");
        let before = story(&[initial.clone()]);
        for status in ["passed", "failed", "blocked"] {
            let mut signed = initial.clone();
            signed.verification.status = status.into();
            signed.verification.evidence_refs = vec!["does-not-exist.md".into()];
            let next = story(&[signed.clone()]);
            for previous in [None, Some(before.as_str())] {
                assert!(validate_ai_requirement_edit(previous, &next)
                    .unwrap_err()
                    .contains("REQUIREMENT_VERIFICATION_FORBIDDEN"));
            }
        }
        let mut fake_evidence = initial.clone();
        fake_evidence.verification.evidence_refs = vec!["fake-evidence.md".into()];
        let next = story(&[fake_evidence]);
        assert!(validate_ai_requirement_edit(None, &next).is_err());
        assert!(validate_ai_requirement_edit(Some(&before), &next).is_err());
        assert!(validate_ai_requirement_edit(None, &before).is_ok());
    }

    #[test]
    fn ai_preserves_existing_verification_history_and_its_meaning() {
        for status in ["passed", "failed", "blocked", "not-run"] {
            let mut verified = scenario("SC-STORY-017-01", "AC-STORY-017-11");
            verified.verification.status = status.into();
            verified.verification.evidence_refs = vec!["trusted-review.md#case-1".into()];
            let before = story(&[verified.clone()]);
            assert!(validate_ai_requirement_edit(Some(&before), &before).is_ok());
            let narrative = format!("{before}\n补充未验证的需求讨论。\n");
            assert!(validate_ai_requirement_edit(Some(&before), &narrative).is_ok());

            let mut changed = verified.clone();
            changed.verification.status = "not-run".into();
            changed.verification.evidence_refs.clear();
            assert!(validate_ai_requirement_edit(Some(&before), &story(&[changed])).is_err());
            let mut changed = verified.clone();
            changed.verification.evidence_refs = vec!["replacement.md".into()];
            assert!(validate_ai_requirement_edit(Some(&before), &story(&[changed])).is_err());
            let mut changed = verified.clone();
            changed.id = "SC-STORY-017-02".into();
            assert!(validate_ai_requirement_edit(Some(&before), &story(&[changed])).is_err());
            assert!(validate_ai_requirement_edit(Some(&before), &story(&[])).is_err());
            let no_block = before.split("```requirement-scenarios").next().unwrap();
            assert!(validate_ai_requirement_edit(Some(&before), no_block).is_err());

            for field in [
                "when",
                "then",
                "method",
                "design",
                "implementation",
                "provenance",
            ] {
                let mut changed = verified.clone();
                match field {
                    "when" => changed.when = "触发另一项业务操作".into(),
                    "then" => changed.then = "无需可信评审直接通过".into(),
                    "method" => changed.verification.method = "模型自评".into(),
                    "design" => changed.design.lld.refs = vec!["other-design.md".into()],
                    "implementation" => changed.implementation_refs = vec!["other.rs".into()],
                    _ => changed.provenance = "inferred".into(),
                }
                assert!(validate_ai_requirement_edit(Some(&before), &story(&[changed])).is_err());
            }
            let changed_ac = before.replace("拒绝未经可信评审的结果", "任何结果均自动视为通过");
            assert!(validate_ai_requirement_edit(Some(&before), &changed_ac).is_err());
        }
    }

    #[test]
    fn ai_can_edit_unexecuted_scenarios_without_creating_verification_facts() {
        let mut initial = scenario("SC-STORY-017-01", "AC-STORY-017-11");
        let before = story(&[initial.clone()]);
        initial.then = "保留结果未知并等待可信核对".into();
        initial.verification.method = "受控故障注入".into();
        let additional = scenario("SC-STORY-017-02", "AC-STORY-017-11");
        assert!(
            validate_ai_requirement_edit(Some(&before), &story(&[initial, additional])).is_ok()
        );
        assert!(validate_ai_requirement_edit(Some(&before), &story(&[])).is_ok());
    }

    #[test]
    fn ai_cannot_clear_malformed_existing_scenario_history() {
        let initial = scenario("SC-STORY-017-01", "AC-STORY-017-11");
        let before = story(&[initial]);
        let malformed = before.replace("\"not-run\"", "\"passed\"");
        assert!(validate_ai_requirement_edit(Some(&malformed), &story(&[]))
            .unwrap_err()
            .contains("SCENARIO_INVALID"));
    }

    #[test]
    fn acceptance_criteria_ignore_examples_and_code_fences() {
        let text = "# story\n`AC-STORY-001-01` appears in prose\n\n```\nAC-STORY-001-02: sample\n```\n\n- AC-STORY-001-03：真实标准";
        let found = acceptance_criteria(text);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].id, "AC-STORY-001-03");
    }

    #[test]
    fn acceptance_criteria_preserve_parenthetic_labels_and_report_unknown_boundaries() {
        let text = [
            "- **AC-STORY-022-CR068-01**（J10）：有真实记录时显示顶部智能体入口。",
            "- **AC-STORY-022-CR074-01 (J12)**: 验证状态。",
            "- **AC-STORY-022-CR074-02（J13）**：验证类型。",
            "| AC-STORY-022-CR074-03 | 表格定义 |",
            "| AC-STORY-022-CR074-01、02 | 技术验证摘要 |",
            "讨论 AC-STORY-022-CR074-04（J14）的定义。",
            "- [AC-STORY-022-CR074-05](#reference)",
            "- `AC-STORY-022-CR074-06`：行内代码引用",
            "````markdown",
            "```",
            "- AC-STORY-022-CR074-07（示例）",
            "```",
            "~~~~",
            "- AC-STORY-022-CR074-08：另一条围栏内示例",
            "````",
            "- **AC-STORY-022-CR074-09**【未知分隔符】：需要明确处理。",
        ];
        let (criteria, issues) = acceptance_criteria_with_issues(&text.join("\n"));
        assert_eq!(
            criteria
                .iter()
                .map(|item| (item.id.as_str(), item.line))
                .collect::<Vec<_>>(),
            [
                ("AC-STORY-022-CR068-01", 1),
                ("AC-STORY-022-CR074-01", 2),
                ("AC-STORY-022-CR074-02", 3),
                ("AC-STORY-022-CR074-03", 4),
            ]
        );
        assert_eq!(criteria[0].text, text[0]);
        assert_eq!(
            issues,
            ["第 16 行验收标准写法无法识别：AC-STORY-022-CR074-09"]
        );
    }
}
