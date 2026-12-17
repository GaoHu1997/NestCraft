// FEAT-012 / BUG-052-03：仅对真实Sink和Grok解析器使用合成协议帧。
use super::*;

fn grok_frame(sink: &mut Sink, frame: Value) -> Vec<Value> {
    parse_line_content(&frame, "grok", sink)
}

#[test]
fn bug052_grok_adjacent_deltas_share_one_block() {
    let mut sink = Sink::default();
    let first = grok_frame(&mut sink, json!({"type":"text","data":"甲"}));
    let second = grok_frame(&mut sink, json!({"type":"text","data":"甲"}));
    assert_eq!(first[0]["messageId"], second[0]["messageId"]);
    assert_eq!(sink.output, "甲甲");
}

#[test]
fn bug052_grok_tool_boundary_keeps_final_text_after_tools() {
    let mut sink = Sink::default();
    let first = grok_frame(&mut sink, json!({"type":"text","data":"准备"}));
    let call = grok_frame(
        &mut sink,
        json!({"type":"tool_call","id":"tool-1","name":"shell"}),
    );
    let result = grok_frame(
        &mut sink,
        json!({"type":"tool_result","id":"tool-1","data":"执行结果"}),
    );
    let last = grok_frame(&mut sink, json!({"type":"text","data":"最终"}));
    assert_eq!(call[0]["kind"], "tool_use");
    assert_eq!(result[0]["kind"], "tool_result");
    assert_ne!(first[0]["messageId"], last[0]["messageId"]);
    assert_eq!(
        sink.messages
            .iter()
            .filter(|(_, kind, _)| kind == "text")
            .count(),
        2
    );
    assert_eq!(sink.output, "准备最终");
    let last_id = last[0]["messageId"].as_str().unwrap().to_string();
    sink.text_event(last_id, "text", "最终确认", "snapshot");
    assert_eq!(
        sink.output, "准备最终确认",
        "末块快照仅确认末块，不覆盖工具前正文"
    );
}

#[test]
fn bug052_grok_thinking_is_a_real_block_boundary() {
    let mut sink = Sink::default();
    let first = grok_frame(&mut sink, json!({"type":"text","data":"前文"}));
    let thought = grok_frame(&mut sink, json!({"type":"thought","data":"思考"}));
    let next_thought = grok_frame(&mut sink, json!({"type":"thought","data":"继续"}));
    let last = grok_frame(&mut sink, json!({"type":"text","data":"后文"}));
    assert_eq!(thought[0]["messageId"], next_thought[0]["messageId"]);
    assert_ne!(first[0]["messageId"], last[0]["messageId"]);
    assert_eq!(
        sink.messages
            .iter()
            .map(|(_, kind, _)| kind.as_str())
            .collect::<Vec<_>>(),
        vec!["text", "thinking", "text"]
    );
    assert_eq!(sink.output, "前文后文");
}

#[test]
fn bug052_grok_duplicate_tool_frames_do_not_invent_new_boundaries() {
    let mut sink = Sink::default();
    grok_frame(
        &mut sink,
        json!({"type":"tool_call","id":"tool-1","name":"shell"}),
    );
    grok_frame(
        &mut sink,
        json!({"type":"tool_result","id":"tool-1","data":"结果"}),
    );
    let first = grok_frame(&mut sink, json!({"type":"text","data":"甲"}));
    assert!(grok_frame(
        &mut sink,
        json!({"type":"tool_call","id":"tool-1","name":"shell"})
    )
    .is_empty());
    assert!(grok_frame(
        &mut sink,
        json!({"type":"tool_result","id":"tool-1","data":"结果"})
    )
    .is_empty());
    let second = grok_frame(&mut sink, json!({"type":"text","data":"乙"}));
    assert_eq!(first[0]["messageId"], second[0]["messageId"]);
    assert_eq!(sink.output, "甲乙");
}

#[test]
fn bug052_grok_result_after_interleaved_text_also_closes_the_block() {
    let mut sink = Sink::default();
    grok_frame(
        &mut sink,
        json!({"type":"tool_call","id":"tool-1","name":"shell"}),
    );
    let first = grok_frame(&mut sink, json!({"type":"text","data":"运行中"}));
    grok_frame(
        &mut sink,
        json!({"type":"tool_result","id":"tool-1","data":"结果"}),
    );
    let last = grok_frame(&mut sink, json!({"type":"text","data":"完成"}));
    assert_ne!(first[0]["messageId"], last[0]["messageId"]);
}
