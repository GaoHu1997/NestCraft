use super::*;
fn chunk(text: &str, heading: &str) -> ChunkRow {
    ChunkRow {
        note_id: "n".into(),
        relative_uri: "case.md".into(),
        title: "case.md".into(),
        heading: heading.into(),
        text: text.into(),
        ordinal: 0,
        start_byte: 0,
        source_hash: "hash".into(),
        parse_generation: "g".into(),
    }
}
#[test]
fn canonical_first_chunk_atx_case_is_extracted_with_exact_quote() {
    let text="# 案例复盘：隔离环境分阶段交付演练\n\n某团队在隔离环境完成分阶段交付演练，记录每个阶段的验收证据。\n";
    let c = rule_candidates(&chunk(text, ""));
    let case = c
        .iter()
        .find(|x| x.card_type == "case")
        .expect("canonical first chunk heading is present in text, not metadata");
    assert!(case.title.contains("隔离环境"));
    assert!(text.contains(&case.quote));
    assert!(case.quote.chars().count() >= 8);
}
#[test]
fn heading_metadata_remains_authoritative() {
    let c = rule_candidates(&chunk(
        "# 案例复盘：不会覆盖已有主题字段\n\n普通正文保留。",
        "普通主题",
    ));
    assert!(!c.iter().any(|x| x.card_type == "case"));
}
#[test]
fn first_valid_indented_atx_heading_is_used() {
    let c = rule_candidates(&chunk(
        "   ### 案例复盘：有三空格缩进的合法主题\n\n该团队只使用隔离数据并保留每次验证证据。",
        "",
    ));
    assert!(c.iter().any(|x| x.card_type == "case"));
}
#[test]
fn invalid_atx_and_inline_words_do_not_infer_case() {
    for text in [
        "####### 案例复盘：非法七级标题\n普通段落内容足够长用于验证不触发。",
        "    # 案例复盘：四空格缩进是代码\n普通段落内容足够长用于验证不触发。",
        "这里只是正文中的 # 案例关键词并不是标题。",
        "案例复盘：只有冒号的普通句子并不是标题。",
    ] {
        assert!(
            !rule_candidates(&chunk(text, ""))
                .iter()
                .any(|x| x.card_type == "case"),
            "{text}"
        );
    }
}
#[test]
fn fenced_code_heading_is_not_used() {
    for fence in ["```", "~~~"] {
        let text =
            format!("{fence}markdown\n# 案例复盘：代码中的伪标题\n{fence}\n\n普通正文保留。\n");
        assert!(!rule_candidates(&chunk(&text, ""))
            .iter()
            .any(|x| x.card_type == "case"));
        let unclosed = format!("{fence}\n# 案例复盘：未闭合代码中的伪标题\n");
        assert!(!rule_candidates(&chunk(&unclosed, ""))
            .iter()
            .any(|x| x.card_type == "case"));
    }
}
#[test]
fn first_real_heading_and_existing_five_types_keep_semantics() {
    let c = rule_candidates(&chunk(
        "# 普通主题\n\n# 案例复盘：后续标题不回填首主题\n普通段落内容保持原样。",
        "",
    ));
    assert!(!c.iter().any(|x| x.card_type == "case"));
    for (typ, text) in [
        (
            "claim",
            "因此分阶段交付能够降低集中集成风险，并保留每个阶段的验证记录。",
        ),
        (
            "concept",
            "原子知识是指能够独立引用且保留逐字证据的知识单元。",
        ),
        (
            "method",
            "1. 收集逐字证据并记录来源版本。\n2. 整理独立断言并保留验证依据。",
        ),
        ("data", "| 统计口径 | 观测结果 |"),
        ("question", "问题：离线缓存变化后应该如何保证证据仍能复核？"),
    ] {
        assert!(
            rule_candidates(&chunk(text, ""))
                .iter()
                .any(|c| c.card_type == typ),
            "{typ}"
        );
    }
}

#[test]
fn fallback_does_not_rename_existing_method_topic_or_assertion() {
    let text = "# 操作步骤：当前文档的原文标题

1. 核对来源并记录唯一证据。
2. 确认本次输出完整且可以复核。
";
    let c = rule_candidates(&chunk(text, ""));
    let method = c.iter().find(|x| x.card_type == "method").unwrap();
    assert_eq!(method.title, "方法：case.md");
    assert_eq!(
        assertion_hash(method.card_type, &method.title, &method.body, ""),
        assertion_hash("method", "方法：case.md", &clip_chars(text, 800), "")
    );
}
