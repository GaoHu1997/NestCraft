import { useEffect, useRef } from "react";
import { Icon } from "@/components/icons";
import { nodeIcons } from "./FlowCanvas";
import { insertableKinds, nodeLabels, type InsertableKind } from "./types";

const descriptions: Record<InsertableKind, string> = { exec: "选择 CLI 与模型执行任务", review: "独立复核证据与结果", branch: "拆分多路并行分支", join: "等待全部上游后汇总", system: "执行已定义的本地规则", human: "由本机用户核对并确认" };

export function NodeTypeMenu({ anchor, title, disabled, onChoose, onClose }: { anchor: { x: number; y: number }; title: string; disabled: Partial<Record<InsertableKind, string>>; onChoose: (kind: InsertableKind) => void; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const previous = document.activeElement;
    dialog.current?.showModal();
    return () => { dialog.current?.close(); if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true }); };
  }, []);
  return <dialog ref={dialog} className="orch-add-menu" aria-label="选择节点类型" style={{ left: Math.max(12, Math.min(anchor.x + 24, window.innerWidth - 394)), top: Math.max(12, Math.min(anchor.y - 22, window.innerHeight - 306)) }} onCancel={event => { event.preventDefault(); onClose(); }} onClick={event => { if (event.target === event.currentTarget) { const bounds = event.currentTarget.getBoundingClientRect(); if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) onClose(); } }}>
    <header><div><b>添加节点</b><p>在「{title}」之后插入</p></div><button aria-label="关闭节点选择" onClick={onClose}><Icon name="x" size={14} /></button></header>
    <div className="orch-add-types">{insertableKinds.map(kind => <button className={`type-${kind}`} key={kind} disabled={!!disabled[kind]} title={disabled[kind]} onClick={() => onChoose(kind)}><span className="orch-add-kind-icon"><Icon name={nodeIcons[kind]} size={19} /></span><span><b>{nodeLabels[kind]}</b><small>{disabled[kind] || descriptions[kind]}</small></span></button>)}</div>
    <p className="orch-hint">插入后打开节点配置。保存草稿后，仍需确认计划才能开始。</p>
  </dialog>;
}
