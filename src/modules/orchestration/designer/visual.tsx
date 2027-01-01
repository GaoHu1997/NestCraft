import { Icon, type IconName } from "@/components/icons";
import type { FlowNode } from "../types";
import { kindOf, type IOKind } from "./model";

export const labels: Record<string, string> = { task: "AI 执行", review: "评审", output: "产出", gateway: "条件网关", parallel: "并行网关", join: "汇聚网关", start: "开始", end: "结束", human: "人工门", system: "系统步骤" };
export const ioLabels: Record<IOKind, string> = { json: "JSON 数据", document: "文档", text: "纯文本", memory: "分层记忆" };
export const purposes: Record<string, string> = { intermediate: "中间产物", final: "最终交付", handoff: "节点交接" };
const icons: Record<string, IconName> = { task: "sparkles", review: "checkCircle", output: "fileText", gateway: "branch", parallel: "gitMerge", join: "gitMerge", start: "arrowRight", end: "shield", human: "user", system: "sliders", document: "fileText", json: "code", text: "alignLeft", memory: "layers", planner: "workflow" };
export function TypeIcon({ kind }: { kind: string }) { return <span className={`type-icon ${kind === "planner" ? "coord-icon" : kind}`}><Icon name={icons[kind] ?? "box"} /></span>; }
export function Badge({ children, kind = "neutral" }: { children: React.ReactNode; kind?: string }) { return <span className={`badge ${kind}`}>{children}</span>; }
export function Heading({ children, action }: { children: React.ReactNode; action?: React.ReactNode }) { return <div className="heading"><h3>{children}</h3>{action}</div>; }
export const isCard = (node: FlowNode) => ["task", "review", "output", "human", "system"].includes(kindOf(node));
export const sizeOf = (node: FlowNode) => isCard(node) ? { w: 242, h: 78 } : ["start", "end"].includes(kindOf(node)) ? { w: 42, h: 42 } : { w: 50, h: 50 };
