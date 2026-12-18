import { useState } from "react";
import * as api from "@/api";
import type { WorkspaceChangesSummary } from "@/api";
import { Confirm, Modal, useToast } from "@/components/ui";
import { Icon } from "@/components/icons";
import { requestLocate } from "@/modules/locate";
import "./workspace-changes.css";

function classifyLine(line: string): "add" | "del" | "hunk" | "meta" | "ctx" {
  if (line.startsWith("@@")) return "hunk";
  if (line.startsWith("diff --git") || line.startsWith("index ") || line.startsWith("--- ") || line.startsWith("+++ ")) return "meta";
  if (line.startsWith("+")) return "add";
  if (line.startsWith("-")) return "del";
  return "ctx";
}

export function WorkspaceChangesBar(props: {
  sessionId: string;
  projectId?: string;
  rootUri?: string;
  summary: WorkspaceChangesSummary | null;
  onRefresh: () => void;
}) {
  const { sessionId, projectId, rootUri, summary, onRefresh } = props;
  const toast = useToast();
  const [expanded, setExpanded] = useState(false);
  const [diffTarget, setDiffTarget] = useState<{ path: string; diff: string } | null>(null);
  const [diffLoading, setDiffLoading] = useState<string | null>(null);
  const [confirmApply, setConfirmApply] = useState(false);
  const [applying, setApplying] = useState(false);

  if (!summary || summary.files.length === 0) return null;

  const openDiff = async (path: string) => {
    setDiffLoading(path);
    try {
      const diff = await api.chatWorkspaceFileDiff(sessionId, path);
      setDiffTarget({ path, diff: diff || "（无文本差异或为二进制变更）" });
    } catch (e) {
      toast(String(e instanceof Error ? e.message : e), "err");
    } finally {
      setDiffLoading(null);
    }
  };

  const applyWorktree = async () => {
    setConfirmApply(false);
    setApplying(true);
    try {
      const res = await api.chatWorktreeApplyToSource(sessionId);
      toast(res.message || `已将 ${res.appliedFiles} 个文件的变更合并回主工作区`, "info");
      onRefresh();
    } catch (e) {
      toast(String(e instanceof Error ? e.message : e), "err");
    } finally {
      setApplying(false);
    }
  };

  return (
    <>
      <div className="chat-ws-changes" data-testid="chat-workspace-changes-bar">
        <div className="chat-ws-changes-head">
          <button
            type="button"
            className="chat-ws-changes-toggle"
            aria-expanded={expanded}
            onClick={() => setExpanded(v => !v)}
          >
            <Icon name={expanded ? "chevronDown" : "chevronRight"} size={13} />
            <Icon name="git" size={13} />
            <span>{summary.isWorktree ? "Worktree 变更" : "工作区变更"} {summary.files.length} 个文件</span>
            <span className="chat-ws-stat-add">+{summary.totalAdditions}</span>
            <span className="chat-ws-stat-del">-{summary.totalDeletions}</span>
          </button>
          <div className="chat-ws-changes-actions">
            {summary.isWorktree && summary.sourceRoot && (
              <button
                type="button"
                className="chat-ws-apply-btn"
                data-testid="chat-worktree-apply-btn"
                disabled={applying}
                onClick={() => setConfirmApply(true)}
                title={`将当前独立 Worktree 的变更三方合并回主目录 ${summary.sourceRoot}`}
              >
                <Icon name="gitMerge" size={12} />
                <span>{applying ? "合并中…" : "合并回主目录"}</span>
              </button>
            )}
          </div>
        </div>

        {expanded && (
          <div className="chat-ws-files">
            {summary.files.map(file => {
              const st = (file.status || "M").charAt(0).toUpperCase();
              return (
                <div key={file.path} className="chat-ws-file-row">
                  <span className={`chat-ws-status-badge st-${st}`}>{st === "?" ? "U" : st}</span>
                  <button
                    type="button"
                    className="chat-ws-file-path"
                    title={`点击审阅 Diff：${file.path}`}
                    onClick={() => void openDiff(file.path)}
                  >
                    {diffLoading === file.path ? `加载中… ${file.path}` : file.path}
                  </button>
                  {(file.additions > 0 || file.deletions > 0) && (
                    <>
                      <span className="chat-ws-stat-add">+{file.additions}</span>
                      <span className="chat-ws-stat-del">-{file.deletions}</span>
                    </>
                  )}
                  {projectId && (
                    <button
                      type="button"
                      className="chat-ws-file-open"
                      onClick={() => requestLocate({ kind: "file", projectId, rootUri: summary.workspaceRoot || rootUri, path: file.path })}
                    >
                      定位
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {diffTarget && (
        <Modal
          title={`变更审阅 · ${diffTarget.path}`}
          width={780}
          onClose={() => setDiffTarget(null)}
          footer={
            <>
              {projectId && (
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    const p = diffTarget.path;
                    setDiffTarget(null);
                    requestLocate({ kind: "file", projectId, rootUri: summary.workspaceRoot || rootUri, path: p });
                  }}
                >
                  在编码区打开
                </button>
              )}
              <button type="button" className="btn primary" onClick={() => setDiffTarget(null)}>关闭</button>
            </>
          }
        >
          <pre className="chat-ws-diff-pre">
            {diffTarget.diff.split("\n").map((line, idx) => (
              <span key={idx} className={`chat-ws-diff-line ${classifyLine(line)}`}>
                {line || " "}
              </span>
            ))}
          </pre>
        </Modal>
      )}

      {confirmApply && (
        <Confirm
          title="合并 Worktree 变更回主工作区"
          message={`即将把当前会话独立 Worktree 中的 ${summary.files.length} 个变更文件（+${summary.totalAdditions} / -${summary.totalDeletions}）通过三方合并应用到项目主目录。若主目录存在冲突会安全中止且不破坏已有修改。确定继续？`}
          onOk={() => void applyWorktree()}
          onCancel={() => setConfirmApply(false)}
        />
      )}
    </>
  );
}
