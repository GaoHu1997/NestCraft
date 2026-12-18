import { useEffect } from "react";
import { Icon, type IconName } from "@/components/icons";
import type * as api from "@/api";
import "./activity-center.css";

export interface ActivityFeedItem {
  id: string;
  kind: "info" | "warn" | "err" | "progress";
  icon: IconName;
  title: string;
  detail: string;
  timestamp: number;
  progressPct?: number | null;
  actionLabel?: string;
  onAction?: () => void;
}

function fmtTime(ts: number): string {
  const d = new Date(ts);
  return d.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export function ActivityCenter(props: {
  open: boolean;
  onClose: () => void;
  pendingApprovalsCount: number;
  onOpenApprovals: () => void;
  activeProjects: api.Project[];
  onOpenProject: (projectId: string) => void;
  items: ActivityFeedItem[];
  onClearHistory: () => void;
}) {
  const {
    open, onClose, pendingApprovalsCount, onOpenApprovals,
    activeProjects, onOpenProject, items, onClearHistory,
  } = props;

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const runningProjects = activeProjects.filter(p => p.runningCount > 0);
  const hasAny = pendingApprovalsCount > 0 || runningProjects.length > 0 || items.length > 0;

  return (
    <div
      className="nc-activity-backdrop"
      data-testid="activity-center-backdrop"
      onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}
    >
      <aside
        className="nc-activity-popover"
        role="dialog"
        aria-label="活动与通知中心"
        data-testid="activity-center"
      >
        <div className="nc-activity-head">
          <h3><Icon name="bell" size={15} /><span>活动与系统通知</span></h3>
          <div className="nc-activity-head-actions">
            {items.length > 0 && (
              <button type="button" className="nc-activity-clear" onClick={onClearHistory}>清空已结束记录</button>
            )}
            <button type="button" className="nc-activity-clear" aria-label="关闭" title="关闭" onClick={onClose}>
              <Icon name="close" size={14} />
            </button>
          </div>
        </div>

        <div className="nc-activity-body">
          {pendingApprovalsCount > 0 && (
            <div className="nc-activity-card warn">
              <span className="nc-activity-card-icon"><Icon name="shield" size={14} /></span>
              <div className="nc-activity-card-main">
                <div className="nc-activity-card-title">待审批高风险操作（{pendingApprovalsCount} 项）</div>
                <div className="nc-activity-card-desc">存在等待您确认的远程运维或跨进程执行请求。</div>
                <div className="nc-activity-card-meta">
                  <span className="nc-activity-time">需要人工确认</span>
                  <button type="button" className="nc-activity-action" onClick={() => { onClose(); onOpenApprovals(); }}>
                    立即处理
                  </button>
                </div>
              </div>
            </div>
          )}

          {runningProjects.map(proj => (
            <div key={`run:${proj.id}`} className="nc-activity-card">
              <span className="nc-activity-card-icon"><Icon name="workflow" size={14} /></span>
              <div className="nc-activity-card-main">
                <div className="nc-activity-card-title">{proj.name} · 后台运行中</div>
                <div className="nc-activity-card-desc">当前有 {proj.runningCount} 个活跃会话或编排任务正在执行。</div>
                <div className="nc-activity-card-meta">
                  <span className="nc-activity-time">实时活跃</span>
                  <button type="button" className="nc-activity-action" onClick={() => { onClose(); onOpenProject(proj.id); }}>
                    进入工作台
                  </button>
                </div>
              </div>
            </div>
          ))}

          {items.map(item => (
            <div key={item.id} className={`nc-activity-card ${item.kind === "warn" ? "warn" : item.kind === "err" ? "err" : ""}`}>
              <span className="nc-activity-card-icon"><Icon name={item.icon} size={14} /></span>
              <div className="nc-activity-card-main">
                <div className="nc-activity-card-title">{item.title}</div>
                <div className="nc-activity-card-desc">{item.detail}</div>
                {typeof item.progressPct === "number" && (
                  <div className="nc-activity-progress" role="progressbar" aria-valuenow={item.progressPct} aria-valuemin={0} aria-valuemax={100}>
                    <span style={{ width: `${Math.max(2, Math.min(100, item.progressPct))}%` }} />
                  </div>
                )}
                <div className="nc-activity-card-meta">
                  <span className="nc-activity-time">{fmtTime(item.timestamp)}</span>
                  {item.actionLabel && item.onAction && (
                    <button type="button" className="nc-activity-action" onClick={() => { onClose(); item.onAction!(); }}>
                      {item.actionLabel}
                    </button>
                  )}
                </div>
              </div>
            </div>
          ))}

          {!hasAny && (
            <div className="nc-activity-empty">
              当前没有待审批操作或后台任务通知。<br />
              编排执行变更、语义模型准备与系统提示会自动汇聚在此。
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
