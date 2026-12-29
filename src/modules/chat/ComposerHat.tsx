import { useEffect } from "react";
import type { ReactNode } from "react";
import type { ChatWorktreeStatus, GitStatus } from "@/api";
import { Icon } from "@/components/icons";
import type { ChatProjectDisplay } from "./ChatWelcome";
import { ChatConfigPopup, useChatOverlay } from "./overlay";
import "./composer-hat.css";

/** UI-CR146-v1.2 + UI-CR210-v1.1：左侧工作区模式与全项目只读项目标识，右侧工作区变更摘要与只读 Git 信息。 */
export function ComposerHat(props: {
  gitStatus?: Pick<GitStatus, "state" | "branch" | "headOid">;
  branches: { name: string; current: boolean }[];
  worktree: ChatWorktreeStatus | null;
  projectTag?: ChatProjectDisplay | null;
  creating?: boolean;
  creationFailed?: boolean;
  locked?: boolean;
  workspaceChanges?: ReactNode;
  onWorktreeChange: (next: boolean) => void;
  onCopyWorktree: (path: string) => void;
}) {
  const overlay = useChatOverlay();
  const worktree = props.worktree;
  const supported = worktree != null && worktree.state !== "unsupported";
  const projectTag = props.projectTag?.name ? props.projectTag : null;
  const isDefaultProject = Boolean(projectTag && (projectTag.isDefault || projectTag.id === "default"));
  const projectKind = isDefaultProject ? "default" : projectTag?.kind === "work" ? "work" : "code";
  const projectPathHint = isDefaultProject ? "data/default-project" : projectTag?.rootUri ?? "";
  const projectTitle = projectTag
    ? `当前项目：${projectTag.name}${projectPathHint ? ` · ${projectPathHint}` : ""}`
    : "";
  const selected = supported && ["planned", "ready", "missing"].includes(worktree.state);
  const path = selected ? worktree.path : null;
  const canChange = supported && worktree.canChange && !props.locked;
  const branch = props.gitStatus?.branch;
  const detached = props.gitStatus?.state === "detached";
  const commit = props.gitStatus?.headOid;
  const gitLabel = detached ? ["分离 HEAD", commit?.slice(0, 7)].filter(Boolean).join(" · ") : branch;
  const showGit = supported && worktree.state !== "missing" && worktree.state !== "unavailable" && Boolean(gitLabel);
  const branchTitle = detached ? "分离 HEAD" : worktree?.state === "planned" ? "起始分支" : "当前分支";
  const gitDescription = detached ? [branchTitle, commit].filter(Boolean).join(" · ") : `${branchTitle}：${branch}`;
  const choiceNote = worktree?.reason ?? (canChange
    ? "选择工作树后，首次发送时创建，不带入未提交的改动。"
    : "本会话的工作目录已固定。需要更换时，请新建会话。");
  useEffect(() => {
    if (overlay.activeOverlay === "workspace" && (!supported || props.creating)
      || overlay.activeOverlay === "branch" && !showGit) overlay.close(false);
  }, [supported, props.creating, showGit, overlay.activeOverlay, overlay.close]);
  if (!supported && !projectTag) return null;

  const choose = (next: boolean) => {
    if (!canChange) return;
    overlay.close(true);
    if (selected !== next) props.onWorktreeChange(next);
  };
  const showDetail = supported && (worktree.state === "planned" || worktree.state === "missing" || Boolean(props.workspaceChanges) || showGit);
  return <div className="chat-workspace" role="group" aria-label="工作区与项目信息">
    <div className="chat-workspace-leading">
      {supported && <button type="button" className="chat-workspace-mode" data-worktree={selected}
        ref={button => overlay.registerTrigger("workspace", button)} data-chat-overlay-trigger="workspace"
        aria-label={`工作区：${selected ? "工作树" : "本地"}`} aria-haspopup="dialog" aria-expanded={overlay.activeOverlay === "workspace"}
        disabled={props.creating} title={canChange ? "选择会话工作区" : "查看会话工作区"}
        onClick={event => overlay.toggle("workspace", event.currentTarget)}>
        {selected ? <WorktreeIcon /> : <Icon name="monitor" size={12} />}
        <span>{selected ? "工作树" : "本地"}</span><Icon name="chevronDown" size={10} />
      </button>}
      {supported && projectTag && <span className="chat-workspace-sep" aria-hidden="true" />}
      {projectTag && <span
        className="chat-workspace-project"
        data-chat-project-tag={projectTag.id}
        data-kind={projectKind}
        title={projectTitle}
        aria-label={projectTitle}
      >
        <span className="chat-workspace-project-ico" aria-hidden="true">
          <Icon name={isDefaultProject ? "sparkles" : "folder"} size={12} />
        </span>
        <span className="chat-workspace-project-name">{projectTag.name}</span>
        {isDefaultProject && <span className="chat-workspace-project-tag">默认</span>}
      </span>}
    </div>
    {showDetail && <div className="chat-workspace-detail">
      {worktree.state === "planned" && <span className="chat-workspace-state" role="status" data-error={props.creationFailed}>
        {props.creating ? "正在创建…" : props.creationFailed ? "创建失败" : "首发创建"}
      </span>}
      {worktree.state === "missing" && <span className="chat-workspace-state" role="status" data-error="true">目录失效</span>}
      {props.workspaceChanges}
      {showGit && <button type="button" className="chat-workspace-repository"
        ref={button => overlay.registerTrigger("branch", button)} data-chat-overlay-trigger="branch"
        aria-label={gitDescription} title={gitDescription}
        aria-haspopup="dialog" aria-expanded={overlay.activeOverlay === "branch"}
        onClick={event => overlay.toggle("branch", event.currentTarget)}>
        <Icon name="branch" size={12} />
        <span className="chat-workspace-branch-label">{gitLabel}</span><Icon name="chevronDown" size={10} />
      </button>}
    </div>}
    {supported && overlay.activeOverlay === "workspace" && <ChatConfigPopup name="workspace" className="chat-workspace-pop" label="会话工作区">
      <h2>会话工作区</h2>
      <div role="menu">
        <button type="button" className="chat-workspace-choice" role="menuitemradio" aria-checked={!selected} disabled={!canChange} onClick={() => choose(false)}>
          <Icon name="monitor" size={15} /><span><b>本地</b><small>直接在项目目录工作。</small></span>{!selected && <Icon name="check" size={15} />}
        </button>
        <button type="button" className="chat-workspace-choice" role="menuitemradio" aria-checked={selected} disabled={!canChange} onClick={() => choose(true)}>
          <WorktreeIcon /><span><b>工作树</b><small>从已提交版本创建独立工作目录。</small></span>{selected && <Icon name="check" size={15} />}
        </button>
      </div>
      <p className="chat-workspace-note">{choiceNote}</p>
      {path && <div className="chat-workspace-directory">
        <code>{path}</code>
        {worktree.baseCommit && <p className="chat-workspace-note" title={worktree.baseCommit}>起始提交 {worktree.baseCommit.slice(0, 7)}</p>}
        <button className="chat-workspace-copy" type="button" onClick={() => { overlay.close(true); props.onCopyWorktree(path); }}>复制路径</button>
      </div>}
    </ChatConfigPopup>}
    {overlay.activeOverlay === "branch" && showGit && <ChatConfigPopup name="branch" className="chat-workspace-pop" label="分支列表">
      <h2 title={gitDescription}>{detached ? gitLabel : branchTitle}</h2>
      <div className="chat-workspace-branch-list" role="menu">
        {props.branches.length ? props.branches.map(item => <button key={item.name} type="button" role="menuitem"
          title={item.name} onClick={() => overlay.close(true)}>
          {item.current && !detached ? <Icon name="check" size={12} /> : <span className="chat-workspace-branch-dot" />}
          <span>{item.name}</span>
        </button>) : <p className="chat-workspace-note">没有可查看的分支</p>}
      </div>
      <p className="chat-workspace-note">{detached ? "当前工作目录没有检出分支。分支列表仅供查看。" : path ? "分支列表仅供查看。" : "分支列表仅供查看。切换分支请在编码页 Git 面板操作。"}</p>
    </ChatConfigPopup>}
  </div>;
}

function WorktreeIcon() {
  return <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="3" y="3" width="6" height="6" rx="1.4" /><rect x="15" y="15" width="6" height="6" rx="1.4" /><path d="M6 9v6a3 3 0 0 0 3 3h6M9 6h6a3 3 0 0 1 3 3v6" />
  </svg>;
}
