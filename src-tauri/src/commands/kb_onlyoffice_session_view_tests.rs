//! SC06/07只读响应契约，不启动内核或访问文档。
use super::*;
#[test]
fn cr142_session_view_has_inert_objects_serializes_camel_case_and_preserves_false() {
    for flag in [false, true] {
        let view = SessionView {
            session_id: "synthetic-session".into(),
            url: "http://127.0.0.1/session".into(),
            phase: "loading".into(),
            error: String::new(),
            relative_uri: "synthetic.docx".into(),
            hash: "synthetic-hash".into(),
            saved: 0,
            converted: false,
            ready: false,
            has_inert_objects: flag,
        };
        let encoded = serde_json::to_value(&view).unwrap();
        assert_eq!(encoded["hasInertObjects"], flag);
        assert!(encoded.get("has_inert_objects").is_none());
        let mut saved = view.clone();
        saved.phase = "saved".into();
        saved.saved = 1;
        saved.ready = true;
        assert_eq!(
            serde_json::to_value(saved).unwrap()["hasInertObjects"],
            flag
        );
    }
}
