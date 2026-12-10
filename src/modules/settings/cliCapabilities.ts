/** CR-099 / FEAT-015：逐 CLI 权限能力。档位与该 CLI 真实可表达的启动参数一一对应（见
 *  `chat.rs::spawn_cli`），白名单在 `chat.rs::validate_permission` 同批放开，
 *  界面不再出现「未核验」灰项——不可用的档位直接不出现。
 *  BUG-035：AI 对话框权限弹窗与「设置 → SDK 与 CLI」共用本文件，档位、名称与说明
 *  （UI-CR099-v2）只维护这一份，切换 CLI 后按目标 CLI 重新取列表。 */
export type PermissionId = "default" | "plan" | "agent" | "auto" | "full";
export interface CliPermissionOption { id: PermissionId; name: string; desc: string; enabled: boolean; risk?: boolean }

export function permissionOptions(cliId: string | null | undefined): CliPermissionOption[] {
  if (cliId === "mimo" || cliId === "dsh" || cliId === "kimi") return [
    { id: "default", name: "逐次审批", desc: "需要授权的工具操作逐次确认。", enabled: true },
  ];
  // Grok 的桌面集成提供三档，待授权操作通过会话审批。
  if (cliId === "grok") return [
    { id: "default", name: "默认模式", desc: "需要额外授权的操作在会话内确认。", enabled: true },
    { id: "agent", name: "代理模式", desc: "按已有授权执行，其他操作需确认。", enabled: true },
    { id: "full", name: "完全访问", desc: "全部允许；仅在已核验隔离环境使用。", enabled: true, risk: true },
  ];
  const known = cliId === "claude" || cliId === "codex";
  if (!known) return [];
  return [
    { id: "default", name: "默认模式", desc: cliId === "claude" ? "逐次确认每次操作，保留原生审批边界。" : "请求原生审批，工作区可写。", enabled: true },
    { id: "plan", name: "规划模式", desc: cliId === "claude" ? "只读分析并给出计划，不落盘修改。" : "只读执行边界，不落盘修改。", enabled: true },
    { id: "agent", name: "代理模式", desc: cliId === "claude" ? "自动接受文件编辑，其他操作仍需审批。" : "保留工作区沙箱，不逐次请求审批。", enabled: true },
    { id: "auto", name: "自动审核", desc: cliId === "claude" ? "由原生审核通道判定审批请求，保留安全边界。" : "由原生审查通道逐项判定；旧版本无此能力。", enabled: true },
    { id: "full", name: "完全访问", desc: cliId === "claude" ? "跳过全部权限检查；仅在已核验隔离环境使用。" : "跳过沙箱与审批；仅在已核验隔离环境使用。", enabled: true, risk: true },
  ];
}
export function permissionSupported(cliId?: string | null): boolean { return permissionOptions(cliId).some(p => p.enabled); }
/** 当前 CLI 可下发的档位；失效档位取不到中文名时用它查同 id 的显示名。 */
export function permissionLabel(cliId: string | null | undefined, id: string): string {
  return permissionOptions(cliId).find(p => p.id === id)?.name
    ?? permissionOptions("claude").find(p => p.id === id)?.name
    ?? id;
}
