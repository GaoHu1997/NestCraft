import { createContext } from "react";
import type { ReactNode } from "react";

/** CR-164：设置 → 能力管理统一工作台壳的上下文（计数 / 头部操作 / 工具栏筛选）。 */
export type AbilityKind = "skill" | "mcp" | "tool" | "search";

export interface AbilityChromeApi {
  /** 写入该页签的实时计数文本（如 "4"、"20/22"）。 */
  setCount: (kind: AbilityKind, text: string) => void;
  /** 写入该页签在设置页头右侧的上下文操作区内容。 */
  setActions: (kind: AbilityKind, node: ReactNode) => void;
  /** 写入该页签在统一子导航右侧的搜索/筛选/状态区内容。 */
  setTools: (kind: AbilityKind, node: ReactNode) => void;
  /** 写入该页签在统一工作台底部的停靠栏内容（当前仅搜索页使用）。 */
  setFoot: (kind: AbilityKind, node: ReactNode) => void;
}

export const AbilityChromeContext = createContext<AbilityChromeApi | null>(null);
