---
id: STORY-029
type: story
title: "模型供应商配置正式实现"
parent: FEAT-014
status: "开发完成"
---

# STORY-029：模型供应商配置正式实现

- 类型：用户故事（正式实现）
- 所属 Feature：[FEAT-014 供应商模型与能力适配](../Feature/FEAT-014-供应商模型与能力适配.md)
- 来源与确认依据：CR-012 + CR-015；逻辑对照思考等级插件参考（REF-002-2）
- 关联：CR-012；验证见 REPORT-008。
- 状态：开发完成，技术验证通过，待用户验收
- 目标：作为使用者，我希望以供应商为单位配置多密钥、多端点、模型能力与思考档位，并按 CR-012 规则过滤会话候选。
- 本次包含：供应商卡 CRUD、四页签编辑（供应商/模型/高级/指纹）、efforts 档位表、候选过滤、指纹端点探测；设置中心模型页签 UI。
- 不包含：会话内切换 UI（属 STORY-032）；真实多密钥分流探测（未实现）。
- 验收标准：
  - AC-STORY-029-01：text 与 imageGen 互斥、默认档位必须来自已配置档位，违反时报错不落库。
  - AC-STORY-029-02：候选=启用供应商+有效密钥+协议匹配端点+text 非生图（model_candidates）。
  - AC-STORY-029-03：密钥掩码显示，明文仅存 secrets.json。
- 方案：LLD-FEAT-002 §3.5；实现位置 src-tauri/src/commands/providers.rs、src/modules/settings
- 验证结果：编译与类型检查通过；运行时验证待冒烟。
- 验收结论及依据：待验收
