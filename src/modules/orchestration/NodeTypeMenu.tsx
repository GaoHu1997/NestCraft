import { Modal } from "@/components/ui";
import { type InsertableKind } from "./types";

const descriptions: Record<InsertableKind, string> = { exec: "选择 CLI 完成任务", review: "评审后明确通过与退回", branch: "拆分多路并行分支", join: "等待所有上游完成", system: "执行已定义的本地规则", human: "由本机用户核对并确认" };

export function NodeTypeMenu({ anchor, title, disabled, onChoose, onClose }: { anchor: { x: number; y: number }; title: string; disabled: Partial<Record<InsertableKind, string>>; onChoose: (kind: InsertableKind) => void; onClose: () => void }) {
  return <Modal title="添加节点" width={560} onClose={onClose} footer={<button className="orch-btn" onClick={onClose}>取消</button>}>
    <div className="orch143-insert" aria-label={`在「${title}」之后插入`}>
      {(["exec", "review", "join"] as const).map(kind => <button key={kind} disabled={!!disabled[kind]} title={disabled[kind]} onClick={() => onChoose(kind)}><b>{kind === "exec" ? "执行" : kind === "review" ? "评审＋判断" : "汇聚"}</b><small>{disabled[kind] || descriptions[kind]}</small></button>)}
    </div>
  </Modal>;
}
