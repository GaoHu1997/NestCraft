//! CR-222：模型输出的 JSON 容错解析。
//!
//! 逆向文档 / 设计模型等节点的正文由外部 CLI 模型生成；模型常先写一两句前言，或把 JSON 放进
//! Markdown 代码围栏，再给出完整 JSON。本模块只负责从整段输出里取出并反序列化一个完整合法的
//! JSON 值；字段、结构、业务校验仍由各调用方在解析成功后执行，无效或缺失 JSON 仍返回错误。

use serde::de::DeserializeOwned;

/// 从模型输出文本解析类型 `T`：先按整段解析；失败时依次尝试从正文中的 `{` / `[` 起点做流式
/// 反序列化（允许 JSON 之前有前言、之后有说明文字或围栏结束符），返回首个成功结果；
/// 全部失败时返回整段解析的原始错误。
pub(crate) fn parse_model_json<T: DeserializeOwned>(text: &str) -> Result<T, serde_json::Error> {
    let body = text.trim_start_matches('\u{feff}').trim();
    let whole = serde_json::from_str::<T>(body);
    if whole.is_ok() {
        return whole;
    }
    let starts = body
        .char_indices()
        .filter(|(_, ch)| *ch == '{' || *ch == '[')
        .map(|(index, _)| index)
        .take(64);
    for start in starts {
        let mut deserializer = serde_json::Deserializer::from_str(&body[start..]);
        if let Ok(value) = T::deserialize(&mut deserializer) {
            return Ok(value);
        }
    }
    whole
}

#[cfg(test)]
mod cr222_tests {
    use super::parse_model_json;
    use serde::Deserialize;

    #[derive(Debug, Deserialize, PartialEq)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    struct Batch {
        documents: Vec<Doc>,
        #[serde(default)]
        not_applicable: Option<String>,
    }

    #[derive(Debug, Deserialize, PartialEq)]
    struct Doc {
        name: String,
    }

    const BODY: &str = r#"{"documents":[{"name":"PRD-示例.md"}],"notApplicable":null}"#;

    #[test]
    fn cr222_accepts_pure_json_and_bom_or_whitespace() {
        let parsed: Batch = parse_model_json(BODY).unwrap();
        assert_eq!(
            parsed.documents,
            vec![Doc {
                name: "PRD-示例.md".into()
            }]
        );
        assert!(parsed.not_applicable.is_none());
        let with_bom = format!("\u{feff}  {BODY}\n");
        assert_eq!(parse_model_json::<Batch>(&with_bom).unwrap(), parsed);
    }

    #[test]
    fn cr222_accepts_preamble_before_valid_json() {
        // 现场故障：模型先说一句英文/中文再输出完整合法 JSON。
        let text = format!("All evidence is gathered and cross-verified. Producing the final PRD payload now.\n\n{BODY}");
        assert_eq!(parse_model_json::<Batch>(&text).unwrap().documents.len(), 1);
        let chinese = format!("核验完成，结论明确：无前端资产。\n\n{BODY}");
        assert_eq!(
            parse_model_json::<Batch>(&chinese).unwrap().documents.len(),
            1
        );
    }

    #[test]
    fn cr222_accepts_markdown_fence_and_trailing_explanation() {
        let fenced = format!("```json\n{BODY}\n```\n以上为本次交付。");
        assert_eq!(
            parse_model_json::<Batch>(&fenced).unwrap().documents.len(),
            1
        );
        let trailing = format!("{BODY}\n\n说明：登记与办结不代表验收。");
        assert_eq!(
            parse_model_json::<Batch>(&trailing)
                .unwrap()
                .documents
                .len(),
            1
        );
    }

    #[test]
    fn cr222_skips_prose_braces_before_the_payload() {
        let text = format!("说明：模板占位 {{name}} 不是 JSON。\n{BODY}");
        assert_eq!(parse_model_json::<Batch>(&text).unwrap().documents.len(), 1);
    }

    #[test]
    fn cr222_still_rejects_missing_or_structurally_invalid_json() {
        assert!(parse_model_json::<Batch>("模型无法产出，仅输出阻断说明。").is_err());
        assert!(
            parse_model_json::<Batch>(r#"{"documents":[{"name":"x.md"}],"unexpected":1}"#).is_err()
        );
        assert!(parse_model_json::<Batch>(r#"前言 {"documents": "not-array"}"#).is_err());
        assert!(parse_model_json::<Batch>("").is_err());
    }
}
