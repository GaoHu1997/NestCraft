/** CR-099 / FEAT-015：逐 CLI 权限能力。档位与该 CLI 真实可表达的启动参数一一对应（见
 *  `chat.rs::spawn_cli`），白名单在 `chat.rs::validate_permission` 同批放开，
 *  界面不再出现「未核验」灰项——不可用的档位直接不出现。
 *  BUG-035：AI 对话框权限弹窗与「设置 → SDK 与 CLI」共用本文件，档位、名称与说明
 *  只维护这一份，切换 CLI 后按目标 CLI 重新取列表。
 *
 *  CR-162（2026-12-17 用户明确「权限参考 ccgui 的权限选项，每个 cli 都不同，ccgui 是
 *  验证过了的」）：按 ccgui 的 provider 门控恢复逐 CLI 选项——Claude 五档、Codex 五档
 *  （Codex 专属文案）、Grok / Kimi / DSH / MiMo 三档（默认模式 / 代理模式 / 全自动）。 */
export type PermissionId = "default" | "plan" | "agent" | "auto" | "full";
export interface CliPermissionOption { id: PermissionId; name: string; desc: string; enabled: boolean; risk?: boolean }

const HEADLESS_THREE: CliPermissionOption[] = [
  { id: "default", name: "默认模式", desc: "需要手动确认每个操作，适合谨慎使用", enabled: true },
  { id: "agent", name: "代理模式", desc: "自动接受文件创建/编辑，减少确认步骤", enabled: true },
  { id: "full", name: "全自动", desc: "完全自动化，绕过所有权限检查【谨慎使用】", enabled: true, risk: true },
];

export function permissionOptions(cliId: string | null | undefined): CliPermissionOption[] {
  if (cliId === "grok" || cliId === "kimi" || cliId === "dsh" || cliId === "mimo") return HEADLESS_THREE.map(option => ({ ...option }));
  if (cliId === "claude") return [
    { id: "default", name: "默认模式", desc: "需要手动确认每个操作，适合谨慎使用", enabled: true },
    { id: "plan", name: "规划模式", desc: "仅使用只读工具，生成计划供用户审批后执行", enabled: true },
    { id: "agent", name: "代理模式", desc: "自动接受文件创建/编辑，减少确认步骤", enabled: true },
    { id: "auto", name: "自动审批", desc: "使用提供商原生审查器处理审批，同时保留安全边界", enabled: true },
    { id: "full", name: "全自动", desc: "完全自动化，绕过所有权限检查【谨慎使用】", enabled: true, risk: true },
  ];
  if (cliId === "codex") return [
    { id: "default", name: "建议模式", desc: "最安全的选择，每一步都需要你亲自批准。", enabled: true },
    { id: "plan", name: "规划模式", desc: "先生成原生计划再实施；沙箱范围和审批策略保持独立", enabled: true },
    { id: "agent", name: "自动编辑", desc: "平衡模式，保持正常编辑流程，同时在需要时进行审批。", enabled: true },
    { id: "auto", name: "替我审批", desc: "保持 workspace-write 沙箱；审查器无法批准的请求仍会升级处理。", enabled: true },
    { id: "full", name: "全自动", desc: "完全免审批，写文件和执行命令立即生效，仅受沙箱限制。", enabled: true, risk: true },
  ];
  return [];
}
export function permissionSupported(cliId?: string | null): boolean { return permissionOptions(cliId).some(p => p.enabled); }
/** 当前 CLI 可下发的档位；失效档位取不到中文名时用它查同 id 的显示名。 */
export function permissionLabel(cliId: string | null | undefined, id: string): string {
  return permissionOptions(cliId).find(p => p.id === id)?.name
    ?? permissionOptions("claude").find(p => p.id === id)?.name
    ?? id;
}
