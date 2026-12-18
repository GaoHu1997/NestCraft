import { CliLogo, Icon } from "@/components/icons";
import { useEffect, useMemo, useRef, useState } from "react";
import type { SubagentRow } from "./sessionRuntime";
import { findSubagent, getRuntime, presentSubagentIdentity, requestedSubagentCli, subagentCapabilitiesSummary } from "./sessionRuntime";
import { MessageList, mkMsg, type UiMessage } from "./MessageList";
import { useReadingColumn } from "./reading-column";
import "./chat.css";

/**
 * CR-062 / UI-CR062：子智能体只读详情（复用侧栏位置，不新建会话）。
 * - 顶部：返回图标 + 面包屑「主会话 / 子任务名」+ 状态；不显示子智能体/后台任务计数。
 * - 内容：子智能体本次运行的过程记录（状态、正文、工具、结果、产出），未知保持未知。
 * - 底部：只读提示与返回；子智能体由主会话派发，本视图不提供输入框。
 * - 记录只来自本进程运行时；刷新或重启后不承诺恢复，界面注明。
 */

const TONE: Record<string, "green" | "red" | "amber" | "gray"> = {
  运行中: "amber",
  待确认: "amber",
  成功: "green",
  失败: "red",
  已停止: "gray",
};

function trustedEventAt(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function thinkingDurationMs(events: SubagentRow["events"], index: number): number | null {
  const start = trustedEventAt(events?.[index]?.at);
  const end = trustedEventAt(events?.[index + 1]?.at);
  return start != null && end != null && end >= start ? end - start : null;
}

/** CR-122：结构化子事件投影到主会话消息模型，不制造丢失的工具关联。 */
export function subagentMessages(row: SubagentRow): UiMessage[] {
  const result: UiMessage[] = [];
  const events = (row.events ?? []).map((event, index) => ({ event, index })).sort((a, b) => {
    const generationOrder = (a.event.generation ?? 1) - (b.event.generation ?? 1);
    if (generationOrder) return generationOrder;
    if (a.event.sequence != null && b.event.sequence != null && a.event.sequence !== b.event.sequence) return a.event.sequence - b.event.sequence;
    // 旧事件缺序号时保留账本次序，不能用时间排序把倒退时间戳变成可信间隔。
    return a.index - b.index;
  }).map(item => item.event);
  const generations = [...new Set(events.map(ev => ev.generation ?? 1))];
  if (!generations.length) generations.push(row.generation ?? 1);
  for (const generation of generations) {
    const own = events.filter(ev => (ev.generation ?? 1) === generation);
    const task = own.find(ev => ev.kind === "status" && ev.fullTask)?.fullTask || (generation === (row.generation ?? 1) ? row.fullTask : undefined);
    const turnId = own.find(ev => ev.turnId)?.turnId ?? (generation === (row.generation ?? 1) ? row.turnId : null);
    const active = row.status === "运行中" && generation === (row.generation ?? 1);
    const statuses = own.filter(ev => ev.kind === "status");
    const success = generation === (row.generation ?? 1) ? row.status === "成功" : statuses[statuses.length - 1]?.status === "成功";
    const first = result.length;
    const parsedDurationMs = row.duration?.endsWith("s") && !row.duration.includes("m")
      ? Math.round(Number(row.duration.slice(0, -1)) * 1000)
      : null;
    const workStarted = parsedDurationMs != null && Number.isFinite(parsedDurationMs) && active
      ? Date.now() - parsedDurationMs
      : own[0]?.at ?? row.startedAt;
    if (task) result.push(mkMsg({ id: `${row.id}:${generation}:task`, role: "user", content: task, turnId, createdAt: own[0]?.at ?? row.startedAt, workStartedAt: workStarted, workDurationMs: !active && parsedDurationMs != null && Number.isFinite(parsedDurationMs) ? parsedDurationMs : null, sourceLabel: "派发任务" }));
    const messages = new Map<string, UiMessage>();
    const hasText = own.some(ev => ev.kind === "text" && !!ev.text);
    for (const [index, ev] of own.entries()) {
      if (ev.kind === "status" || (ev.kind === "output" && hasText)) continue;
      const key = `${row.id}:${generation}:${ev.kind}:${ev.messageId ?? ev.eventId ?? `legacy-${index}`}`;
      if (ev.kind === "text" || ev.kind === "thinking" || ev.kind === "output") {
        let message = messages.get(key);
        if (!message) {
          message = mkMsg({ id: key, role: "assistant", turnId, streaming: ev.kind === "thinking" ? false : active, isFinal: false, createdAt: trustedEventAt(ev.at) ?? undefined });
          messages.set(key, message);
          result.push(message);
        }
        if (ev.kind === "thinking") {
          message.thinking = ev.text ?? "";
          message.thinkingMs = thinkingDurationMs(own, index);
        }
        else message.content = ev.text ?? "";
      } else {
        // 没有原生ID时给单侧记录独立键，只让它显示“来源/结果未记录”。
        const toolId = ev.toolCallId ? `${row.id}:${generation}:tool:${ev.toolCallId}` : `${key}:${ev.kind}:unpaired`;
        result.push(mkMsg({
          id: `${key}:${ev.kind}`, role: ev.kind === "tool" ? "tool_use" : "tool_result", toolId, turnId,
          toolName: ev.toolName ?? null, inputJson: ev.kind === "tool" ? ev.toolInput === undefined ? ev.text ?? null : typeof ev.toolInput === "string" ? ev.toolInput : JSON.stringify(ev.toolInput) : null,
          content: ev.kind === "result" ? ev.text ?? "" : "", isError: ev.isError ?? false, exitCode: ev.exitCode, createdAt: trustedEventAt(ev.at) ?? undefined,
          streaming: active,
        }));
      }
    }
    if (generation === (row.generation ?? 1) && !hasText && !own.some(ev => ev.kind === "output") && row.output) {
      result.push(mkMsg({ id: `${row.id}:${generation}:output`, role: row.status === "失败" ? "error" : "assistant", content: row.output, turnId, streaming: active, isFinal: false, createdAt: row.endedAt }));
    }
    // 子CLI成功终态只确认最后工具边界之后的正文；中间进展不提升为最终交付。
    const ownMessages = result.slice(first);
    const lastTool = ownMessages.reduce((last, message, index) => message.role === "tool_use" || message.role === "tool_result" ? index : last, -1);
    const candidates = success ? ownMessages.slice(lastTool + 1).filter(message => message.role === "assistant" && !!message.content) : [];
    const final = candidates[candidates.length - 1];
    if (final) { final.isFinal = true; final.finalSource = "model"; }
  }
  return result;
}

export function SubagentPanel(props: { parentId: string; agentId: string; onBack: () => void; onSwitchAgent?: (agentId: string) => void; visible?: boolean; width?: number; height?: string }) {
  const [, force] = useState(0);
  const backRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const siblingRef = useRef<HTMLDivElement | null>(null);
  const [siblingsOpen, setSiblingsOpen] = useState(false);
  const readingColumn = useReadingColumn(panelRef);
  const row: SubagentRow | null = findSubagent(props.parentId, props.agentId);
  const status = row?.status;

  // 子智能体事件在 Panel 隐藏期间仍持续写入运行态；这里按固定节拍复读，不上报、不改状态。
  useEffect(() => {
    if (props.visible === false) return;
    const timer = window.setInterval(() => force(v => v + 1), 500);
    return () => window.clearInterval(timer);
  }, [props.visible]);

  useEffect(() => {
    setSiblingsOpen(false);
    backRef.current?.focus({ preventScroll: true });
  }, [props.agentId]);

  useEffect(() => {
    if (props.visible === false) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (document.querySelector('dialog[open], [aria-modal="true"]')) return;
      if (siblingsOpen) { event.preventDefault(); setSiblingsOpen(false); return; }
      // 浮层打开时由浮层消费 Escape；到达这里说明没有更高优先级层。
      event.preventDefault();
      props.onBack();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [props.onBack, props.visible, siblingsOpen]);
  useEffect(() => {
    if (!siblingsOpen) return;
    const outside = (event: PointerEvent) => { if (event.target instanceof Node && !siblingRef.current?.contains(event.target)) setSiblingsOpen(false); };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [siblingsOpen]);

  // 只有正文和运行状态改变时才重算，保留只读详情的阅读位置。
  const generation = row?.generation;
  const eventRevision = row?.eventRevision;
  const output = row?.output;
  const fullTask = row?.fullTask;
  const messages = useMemo(() => row ? subagentMessages(row) : [], [row, status, generation, eventRevision, output, fullTask]);
  const tone = status ? TONE[status] ?? "gray" : "gray";
  const identity = row ? presentSubagentIdentity(row.startedCli, requestedSubagentCli(row)) : null;
  const siblingRevision = getRuntime(props.parentId).subagents.map(candidate => JSON.stringify([candidate.id, candidate.turnId, candidate.originTurnId, candidate.parentId, candidate.generation, candidate.messageSequence])).join("|");
  const siblings = useMemo(() => {
    if (!row) return [];
    const runtime = getRuntime(props.parentId);
    const round = row.turnId ?? row.originTurnId ?? null;
    return runtime.subagents
      .filter(candidate => candidate.id === row.id || round && (candidate.turnId ?? candidate.originTurnId ?? null) === round
        || !round && candidate.parentId === row.parentId && (candidate.generation ?? 1) === (row.generation ?? 1))
      .slice()
      .sort((a, b) => (a.messageSequence ?? Number.MAX_SAFE_INTEGER) - (b.messageSequence ?? Number.MAX_SAFE_INTEGER)
        || (a.startedAt ?? Number.MAX_SAFE_INTEGER) - (b.startedAt ?? Number.MAX_SAFE_INTEGER)
        || a.id.localeCompare(b.id));
  }, [props.parentId, row?.id, row?.turnId, row?.originTurnId, row?.parentId, row?.generation, eventRevision, siblingRevision]);
  const siblingIndex = row ? Math.max(0, siblings.findIndex(candidate => candidate.id === row.id)) : -1;
  const snapshot = row?.capabilitiesSnapshot ?? null;
  const snapshotSkills = snapshot?.skills ? [...new Set([...(snapshot.skills.injected ?? []), ...(snapshot.skills.inlined ?? [])])] : null;
  const snapshotMcp = snapshot?.mcps;
  const inlineCount = snapshot?.skills?.inlined?.length;
  const capabilityLabel = snapshot ? [
    inlineCount ? `${inlineCount} Skill` : snapshotSkills ? `${snapshotSkills.length} Skill` : "",
    snapshotMcp?.injected ? `${snapshotMcp.injected.length} MCP` : "",
    snapshot.tools?.readonlyPruned && snapshot.tools?.enabledCount != null
      ? `只读裁剪 ${snapshot.tools.enabledCount} 工具`
      : snapshot.search?.worktree ? `搜索 Worktree${snapshot.search.extraDirCount ? `+${snapshot.search.extraDirCount}` : ""}` : "",
  ].filter(Boolean).join(" · ") || "快照已上报" : "能力未上报";
  const mcpDetails = snapshotMcp ? [
    snapshotMcp.selected ? `配置选择 ${snapshotMcp.selected.join("、") || "无"}` : "",
    snapshotMcp.injected ? `本轮注入 ${snapshotMcp.injected.join("、") || "无"}` : snapshotMcp.connected?.length ? `旧快照服务 ${snapshotMcp.connected.join("、")}（来源未提供、连接未确认）` : "本轮注入未上报",
    snapshotMcp.confirmedConnected?.length ? `本轮确认 ${snapshotMcp.confirmedConnected.join("、")}` : snapshotMcp.confirmation === "pending" ? "连接待 CLI 本轮确认" : snapshotMcp.confirmation === "unavailable" ? "CLI 未提供连接遥测" : "确认连接未知",
    ...(snapshotMcp.skipped ?? []).map(item => `已跳过 ${item.name}（${item.reason}）`),
  ].filter(Boolean).join("；") : "未上报";
  const cliBadge = identity?.displayCli === "codex" ? "CX" : identity?.displayCli === "claude" ? "CL" : identity?.displayCli === "grok" ? "GK" : null;

  return (
    <div ref={panelRef} className="chat-panel chat-agent-panel" hidden={props.visible === false} aria-label="子智能体只读详情" data-agent-view={props.agentId} style={{ height: props.height ?? "100%", ...(props.width ? { width: props.width } : {}), ...readingColumn.style }}>
      <div className="chat-head chat-agent-head">
        <button ref={backRef} type="button" className="chat-iconbtn chat-agent-back" title="返回主会话" aria-label="返回主会话" onClick={props.onBack}>
          <Icon name="arrowLeft" size={16} />
        </button>
        <nav className="chat-crumb" aria-label="会话位置">
          <button type="button" className="chat-crumb-link" onClick={props.onBack} title="返回主会话">主会话</button>
          <span className="chat-crumb-sep" aria-hidden>/</span>
          <span className="chat-crumb-current ellipsis" title={row?.title ?? "子智能体任务"}>{row?.title ?? "子智能体任务"}</span>
        </nav>
        <span className="spacer" />
        {siblings.length > 1 && <div ref={siblingRef} className="chat-agent-sibling-wrap" data-testid="chat-subagent-sibling-switcher">
          <button type="button" className="chat-agent-sibling-button" aria-label="切换同轮子智能体" aria-haspopup="true" aria-expanded={siblingsOpen} disabled={!props.onSwitchAgent} onClick={() => setSiblingsOpen(open => !open)}>{siblingIndex + 1}/{siblings.length}<Icon name="chevronDown" size={10} /></button>
          {siblingsOpen && <div className="chat-agent-sibling-pop" aria-label="同轮子智能体">{siblings.map((candidate, index) => {
            const sibIdentity = presentSubagentIdentity(candidate.startedCli, requestedSubagentCli(candidate));
            const sibBadge = sibIdentity.displayCli === "codex" ? "CX" : sibIdentity.displayCli === "claude" ? "CL" : sibIdentity.displayCli === "grok" ? "GK" : null;
            return <button key={candidate.id} type="button" className={candidate.id === row?.id ? "active" : ""} data-agent-choice={candidate.id} aria-current={candidate.id === row?.id ? "true" : undefined} onClick={() => { setSiblingsOpen(false); props.onSwitchAgent?.(candidate.id); }}>
              {sibBadge ? <span className={`chat-cli-mark is-${sibIdentity.displayCli}`}>{sibBadge}</span> : <span>{index + 1}/{siblings.length}</span>}
              <span>{candidate.title || "任务名称未提供"}</span>
            </button>;
          })}</div>}
        </div>}
        {row && (
          <span className={`chat-agent-state st-${tone}`} data-agent-status={row.stateLabel ?? row.status} role="status">
            {(row.stateLabel ?? row.status) === "成功" ? "已完成" : (row.stateLabel ?? row.status)}
          </span>
        )}
      </div>
      {row ? (
        <>
           <div className="chat-agent-meta-bar">
             {cliBadge ? <span className={`chat-cli-mark is-${identity?.displayCli}`} data-display-cli={identity?.displayCli ?? undefined}>{cliBadge}</span> : <Icon name="users" size={16} />}
              <span className="chat-agent-meta-cli" title={identity?.description}>{identity?.shortDescription ?? "CLI 未知"}</span>
            <span className="chat-agent-meta-sep" aria-hidden>·</span>
            <span>{row.model ?? "模型未知"}</span>
            <span className="chat-agent-meta-sep" aria-hidden>·</span>
            <span>{row.duration ?? "耗时未知"}</span>
            <span className="chat-agent-meta-sep" aria-hidden>·</span>
            <span>{row.tokens ? `${row.tokens} tokens` : "tokens 未知"}</span>
             {row.taskId && <span className="chat-agent-task-tag" title={`任务 ${row.taskId}`}>任务 {row.taskId}</span>}
           </div>
            <details className="chat-agent-capabilities" data-testid="chat-subagent-capabilities">
              <summary><Icon name="layers" size={13} /><span className="chat-agent-capability-summary" title={subagentCapabilitiesSummary(snapshot)}>已传递能力：{capabilityLabel}</span><Icon className="chat-agent-capability-chevron" name="chevronRight" size={13} /></summary>
              {snapshot ? <div className="chat-agent-capability-body">
                <div className="chat-agent-capability-row"><b>Skill</b><span>{snapshotSkills ? `本轮注入 ${snapshotSkills.join("、") || "无"}${snapshot.skills?.inlined?.length ? `；已内联 ${snapshot.skills.inlined.join("、")}` : ""}` : "未上报"}</span></div>
                <div className="chat-agent-capability-row"><b>MCP</b><span>{mcpDetails}</span></div>
                <div className="chat-agent-capability-row"><b>Tools</b><span>{snapshot.tools?.enabledCount != null ? `${snapshot.tools.enabledCount} 项内置工作台工具${snapshot.tools.readonlyPruned ? "（已按只读裁剪）" : ""}${Array.isArray(snapshot.tools.groups) ? `；域：${snapshot.tools.groups.join("、")}` : ""}` : "未上报"}</span></div>
                <div className="chat-agent-capability-row"><b>Search</b><span>{snapshot.search ? `本地：${snapshot.search.worktree ? "Worktree" : "项目目录"}${snapshot.search.extraDirCount != null ? ` + ${snapshot.search.extraDirCount} 个会话授权目录` : ""}；联网搜索：${snapshot.search.webEngines?.join(" / ") || "引擎未上报"} ${snapshot.search.webSearchEnabled === true ? "按设置启用（网络未测）" : "配置未确认"}${snapshot.search.webFetchEnabled !== undefined ? `；网页读取${snapshot.search.webFetchEnabled ? "按设置启用" : "未启用"}（网络未测）` : ""}` : "未上报"}</span></div>
             </div> : <div className="chat-agent-capability-empty">本代未上报能力快照；旧记录不补造配置、连接或注入状态。</div>}
           </details>
            <MessageList msgs={messages} readOnly subagentView visible={props.visible} working={row.status === "运行中"} sessionKey={`subagent:${props.parentId}:${props.agentId}`} />
        </>
      ) : (
        <div className="chat-agent-missing" role="alert">
          <div className="chat-agent-missing-title">该子智能体记录已不可用</div>
          <p>可能已随会话运行态清理，或所在会话已关闭。返回主会话后可重新进入。</p>
          <button type="button" className="btn sm primary" onClick={props.onBack}>返回主会话</button>
        </div>
      )}
      <div className="chat-agent-readonly" role="note">
        <Icon name="eye" size={14} />
        <span>子智能体由主会话派发，这里只读；输入与发送在主会话进行。</span>
        <button type="button" className="btn sm" onClick={props.onBack}>返回主会话</button>
      </div>
    </div>
  );
}
