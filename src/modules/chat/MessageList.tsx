import { CliLogo, Icon } from "@/components/icons";
import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { renderMarkdown } from "@/components/ui";
import { useToast } from "@/components/ui";
import type { ToastKind } from "@/components/ui";
import { convertFileSrc } from "@tauri-apps/api/core";
import * as api from "@/api";
import type { AttachmentMeta, ChatMessage, ChatTurnCheckpoint, ContextRef } from "@/api";
import { requestLocate } from "@/modules/locate";
import { ThinkingIndicator } from "./ThinkingIndicator";
import { formatDur, knownSubagentCli, normalizeSubagentActivity, normalizeSubagentCapabilities, presentSubagentIdentity, requestedSubagentCli, subagentActivitySummary, subagentCapabilitiesSummary, subagentTaskName, toolDisplayName, type SubagentRow } from "./sessionRuntime";
import { AttachmentImages, ImageGallery, type GalleryItem } from "./AttachmentImages";
import { decodeImgSrc, imgFallbackPath, resolveImgPath } from "./imageSource";
import { changedInputPaths, classifyTool, formatMessageDuration, formatWorkDuration, presentAgent, presentToolInput, summarizeSingleTool, summarizeTools, toolFailed, workDurationMs, type ToolCategory } from "./messagePresentation";
import { TurnNavigator, type TurnNavItem } from "./TurnNavigator";
import { presentTerminalError, promoteLastTerminalFailure } from "./chatErrors";
import { approvalForTurn, approvalKey, approvalReceiptText, isApprovalStatus, readServerApprovalFacts, type ApprovalStatus, type PendingApproval, type ServerApprovalFacts } from "./chatApprovals";
import "./message-zcode.css";

/**
 * 消息流渲染（CR-034 / STORY-062）：
 * - 同一 toolId 的调用与结果配对为统一工具块（头部：工具名/参数摘要/状态/耗时估算；
 *   结果默认折叠，失败展开摘要）；配对缺失单侧成块并标注原因，不伪造配对（AC-01~03）；
 * - 图片等比缩放（宽≤100%、高≤360px）、点击放大浮层、失败占位（AC-04~06）；
 * - `路径:行[:列]` 渲染为链接，点击定位到编码区行；无项目上下文时退化为复制路径（AC-07~11）；
 * - CR-076 最新截图：中性过程摘要、思考真实时长、紧凑子代理；全部原文可展开。
 */

export type UiRole = ChatMessage["role"] | "error" | "subagent";

export interface UiMessage {
  id: string;
  role: UiRole;
  content: string;
  thinking: string | null;
  toolId: string | null;
  toolName: string | null;
  isError: boolean;
  inputJson: string | null;
  toolOutput?: string | null;
  exitCode?: number | null;
  refs: ContextRef[] | null;
  usage: { input: number; output: number } | null;
  model?: string | null;
  createdAt?: number;
  attachments?: AttachmentMeta[];
  streaming?: boolean;
  /** CR-056：思考阶段耗时（毫秒）。未知时仅显示思考，不编造时长。 */
  thinkingMs?: number | null;
  /** BUG-040：宿主实测整轮时长，旧历史不按消息创建时间猜测。 */
  workDurationMs?: number | null;
  workDurationSource?: string | null;
  workStartedAt?: number | null;
  /** 来源标签：cli/model/agent 等，未知时由渲染层显示可读未知状态。 */
  sourceLabel?: string | null;
  producerId?: string | null;
  producerTask?: string | null;
  /** 产生这条内容的 CLI；子智能体未单独上报时继承父轮 CLI。 */
  cli?: string | null;
  /** 宿主确认已启动的 CLI；不得从请求参数、任务名称或父轮 CLI 推断。 */
  actualCli?: string | null;
  requestedCli?: string | null;
  /** CR-122：原始派发身份与独立执行代次，展示合并不修改协议消息。 */
  parentToolCallId?: string | null;
  agentGeneration?: number | null;
  fullTask?: string | null;
  agentDuration?: string | null;
  agentTokens?: string | null;
  agentRawInput?: string | null;
  agentRawResult?: string | null;
  /** CR-056：system 消息的 kind（context-breakpoint = 上下文断点卡；retrying/recovered = 流式重连提示）。 */
  kind?: string | null;
  /** CR-102：流式重连提示的结构化字段（仅 kind=retrying/recovered 使用）。 */
  retryAttempt?: number | null;
  retryMax?: number | null;
  retryDetail?: string | null;
  /** BUG-033：终态失败所属后端轮次；用于快照去重、稳定 ID 与回读定位。 */
  turnId?: string | null;
  /** BUG-052：父轮稳定块序号，不能使用子事件 sequence 代替。 */
  messageSequence?: number;
  /** 显式 false 表示过程正文；只有缺字段的旧历史允许严格尾条兼容。 */
  isFinal?: boolean;
  finalSource?: "model" | "host";
  /** 最初派发仅用于追溯，不作为本代调用锚点。 */
  originTurnId?: string | null;
  originToolCallId?: string | null;
  /** CR-127：失败原始详情（已脱敏）；缺失时详情回退到 content。 */
  errorDetail?: string | null;
  approvalId?: string;
  approvalStatus?: ApprovalStatus;
  approvalRequest?: PendingApproval;
  approvalDetail?: string;
  approvalFacts?: ServerApprovalFacts;
  /** CR-166：子智能体实时“他在干嘛”摘要；旧消息缺省。 */
  activity?: import("./sessionRuntime").SubagentActivity | null;
  /** CR-166：本代实际传递/连接能力快照；旧消息缺省。 */
  capabilitiesSnapshot?: import("./sessionRuntime").SubagentCapabilitySnapshot | null;
}

export interface OfficeFileRef {
  id: string;
  name: string;
  path: string;
}

function parseJson<T>(s: string | null): T | null {
  if (!s) return null;
  try {
    return JSON.parse(s) as T;
  } catch {
    return null;
  }
}

/** 构造渲染消息：缺省字段统一填充 */
export function mkMsg(p: Partial<UiMessage> & Pick<UiMessage, "id" | "role">): UiMessage {
  return {
    content: "",
    thinking: null,
    toolId: null,
    toolName: null,
    isError: false,
    inputJson: null,
    refs: null,
    usage: null,
    sourceLabel: null,
    producerId: null,
    producerTask: null,
    thinkingMs: null,
    cli: null,
    ...p,
  };
}

/** 后端 ChatMessage -> 渲染模型（metaJson：thinking / usage / toolId / input / isError） */
export function fromChatMessage(m: ChatMessage): UiMessage {
  const meta = parseJson<Record<string, unknown>>(m.metaJson) ?? {};
  const refs = parseJson<ContextRef[]>(m.refsJson);
  const u = (meta.usage ?? null) as { inputTokens?: number; outputTokens?: number } | null;
  const native = m.role === "system" && meta.kind === "nativeSubagent";
  const nativeState = native && typeof meta.status === "string" ? subagentState(meta.status) : null;
  return {
    id: m.id,
    role: meta.kind === "turnFailure" ? "error" : native ? "subagent" : m.role,
    content: m.role === "tool_use" ? "" : native && typeof meta.output === "string" ? meta.output : m.content,
    thinking: typeof meta.thinking === "string" ? meta.thinking : null,
    toolId: typeof meta.toolId === "string" ? meta.toolId : null,
    toolName: m.role === "tool_use" ? m.content : typeof meta.toolName === "string" ? meta.toolName : null,
    isError: meta.isError === true || nativeState === "执行失败" || nativeState === "启动失败",
    inputJson: typeof meta.input === "string" ? meta.input : null,
    toolOutput: typeof meta.toolOutput === "string" ? meta.toolOutput : null,
    exitCode: typeof meta.exitCode === "number" ? meta.exitCode : null,
    refs: Array.isArray(refs) ? refs : null,
    model: typeof meta.model === "string" ? meta.model : typeof meta.modelId === "string" ? meta.modelId : null,
    createdAt: m.createdAt,
    attachments: Array.isArray(meta.attachments) ? meta.attachments as AttachmentMeta[] : [],
    usage: u ? { input: u.inputTokens ?? 0, output: u.outputTokens ?? 0 } : null,
    sourceLabel: nativeState ?? (typeof meta.sourceLabel === "string" ? meta.sourceLabel : typeof meta.cli === "string" ? meta.cli : null),
    cli: typeof meta.cli === "string" ? meta.cli : null,
    actualCli: knownSubagentCli(meta.actualCli),
    requestedCli: knownSubagentCli(meta.requestedCli),
    agentDuration: native && typeof meta.durationMs === "number" && Number.isFinite(meta.durationMs) && meta.durationMs >= 0 ? formatMessageDuration(meta.durationMs) : null,
    agentTokens: native && typeof meta.tokens === "number" && Number.isFinite(meta.tokens) && meta.tokens >= 0 ? String(meta.tokens) : null,
    producerId: typeof meta.producerId === "string" ? meta.producerId : null,
    producerTask: typeof meta.producerTask === "string" ? meta.producerTask : null,
    kind: typeof meta.kind === "string" ? meta.kind : null,
    thinkingMs: typeof meta.thinkingMs === "number" ? meta.thinkingMs : null,
    workDurationMs: typeof meta.workDurationMs === "number" && Number.isFinite(meta.workDurationMs) && meta.workDurationMs >= 0 ? meta.workDurationMs : null,
    workDurationSource: typeof meta.workDurationSource === "string" ? meta.workDurationSource : null,
    parentToolCallId: typeof meta.parentToolCallId === "string" ? meta.parentToolCallId : null,
    agentGeneration: typeof meta.generation === "number" ? meta.generation : null,
    fullTask: typeof meta.fullTask === "string" ? meta.fullTask : null,
    turnId: typeof meta.turnId === "string" ? meta.turnId : null,
    messageSequence: typeof meta.messageSequence === "number" && Number.isSafeInteger(meta.messageSequence) && meta.messageSequence >= 0 ? meta.messageSequence : undefined,
    isFinal: typeof meta.isFinal === "boolean" ? meta.isFinal : undefined,
    finalSource: meta.finalSource === "model" || meta.finalSource === "host" ? meta.finalSource : undefined,
    originTurnId: typeof meta.originTurnId === "string" ? meta.originTurnId : null,
    originToolCallId: typeof meta.originToolCallId === "string" ? meta.originToolCallId : null,
    errorDetail: typeof meta.errorDetail === "string" ? meta.errorDetail : null,
    approvalId: typeof meta.approvalId === "string" ? meta.approvalId : undefined,
    approvalStatus: isApprovalStatus(meta.approvalStatus) ? meta.approvalStatus : undefined,
    approvalDetail: typeof meta.approvalDetail === "string" ? meta.approvalDetail : undefined,
    approvalFacts: meta.approvalSource === "server" ? readServerApprovalFacts({ executed: meta.approvalExecuted, serverStatus: meta.approvalServerStatus, cancelReason: meta.approvalCancelReason }) : undefined,
     approvalRequest: meta.kind === "grokApproval" && typeof meta.approvalId === "string" && meta.approvalSessionId === m.sessionId
       && typeof meta.turnId === "string" && typeof meta.toolId === "string" && typeof meta.toolName === "string" && typeof meta.input === "string"
       ? { requestId: meta.approvalId, sessionId: m.sessionId, turnId: meta.turnId, toolId: meta.toolId, toolName: meta.toolName,
           inputJson: meta.input, risk: typeof meta.risk === "string" ? meta.risk : "", toolTitle: m.content,
           agentId: typeof meta.producerId === "string" ? meta.producerId : undefined,
           generation: typeof meta.generation === "number" ? meta.generation : undefined,
           agentTask: typeof meta.producerTask === "string" ? meta.producerTask : undefined,
           expiresAt: typeof meta.expiresAt === "number" ? meta.expiresAt : undefined,
           source: meta.approvalSource === "server" ? "server" : undefined }
       : undefined,
    activity: native ? normalizeSubagentActivity(meta.activity) : null,
    capabilitiesSnapshot: native ? normalizeSubagentCapabilities(meta.capabilitiesSnapshot) : null,
  };
}

/* ---------- 图片路径解析 ---------- */

/**
 * 解析结果交给 Tauri 资产协议转换为 WebView 可显示的 URL。
 * 路径还原与相对/绝对判定见 `imageSource.ts`（BUG-007）。
 */
function resolveImgSrc(src: string, rootUri?: string): string {
  const p = resolveImgPath(src, rootUri);
  try {
    return convertFileSrc(p);
  } catch {
    return p;
  }
}

/* ---------- Markdown 块（含图片/文件链接后处理） ---------- */

function Md(props: {
  text: string;
  streaming?: boolean;
  projectId?: string;
  rootUri?: string;
  officeFiles?: OfficeFileRef[];
  canLocate: boolean;
  onImageOpen: (src: string, alt: string, el: HTMLElement) => void;
}) {
  const [html, setHtml] = useState("");
  const hostRef = useRef<HTMLDivElement | null>(null);
  const lastRenderAt = useRef(0);
  const toast = useToast();

  useEffect(() => {
    let alive = true;
    let timer: number | null = null;
    if (!props.text) {
      setHtml("");
      return;
    }
    const run = () => {
      lastRenderAt.current = performance.now();
      renderMarkdown(props.text)
        .then(h => alive && setHtml(h))
        .catch(() => alive && setHtml(""));
    };
    // CR-165：流式高频增长期间按 85ms 节流合并完整 Markdown + DOMParser 解析；闭合瞬间（!streaming）0ms 立即渲染。
    if (props.streaming && lastRenderAt.current > 0) {
      const elapsed = performance.now() - lastRenderAt.current;
      if (elapsed < 85) {
        timer = window.setTimeout(run, 85 - elapsed);
      } else {
        run();
      }
    } else {
      run();
    }
    return () => {
      alive = false;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [props.text, props.streaming]);

  // 渲染后处理：图片约束/解析 + 文件路径链接化（AC-04~07）
  useEffect(() => {
    const host = hostRef.current;
    if (!host || !html) return;

    // 重新处理时回到原始HTML，避免重复监听和双重链接化。
    host.innerHTML = html;
    // 表格保留原生横向滚动，宽屏铺满正文，窄屏不挤压消息宽度。
    for (const table of Array.from(host.querySelectorAll("table"))) {
      const wrapper = document.createElement("div");
      wrapper.className = "chat-table-scroll";
      table.before(wrapper);
      wrapper.appendChild(table);
    }

    // 代码块工具栏：语言标签 + 复制 + 自动换行（对齐 ZCode 代码块头）
    for (const pre of Array.from(host.querySelectorAll("pre"))) {
      if (pre.closest(".chat-code-block")) continue;
      const code = pre.querySelector("code");
      const langMatch = /(?:^|\s)language-([\w+#.-]+)/.exec(code?.className ?? "");
      const block = document.createElement("div");
      block.className = "chat-code-block";
      const head = document.createElement("div");
      head.className = "chat-code-head";
      const label = document.createElement("span");
      label.className = "chat-code-lang";
      label.textContent = langMatch ? langMatch[1] : "代码";
      const actions = document.createElement("div");
      actions.className = "chat-code-actions";
      const copyBtn = document.createElement("button");
      copyBtn.type = "button"; copyBtn.className = "chat-code-btn"; copyBtn.textContent = "复制"; copyBtn.title = "复制代码"; copyBtn.setAttribute("aria-label", "复制代码");
      copyBtn.addEventListener("click", () => {
        const text = code?.textContent ?? "";
        try {
          navigator.clipboard?.writeText(text).then(() => {
            copyBtn.textContent = "已复制";
            window.setTimeout(() => { copyBtn.textContent = "复制"; }, 1200);
          }).catch(() => {});
        } catch { /* 非安全上下文：忽略 */ }
      });
      const wrapBtn = document.createElement("button");
      wrapBtn.type = "button"; wrapBtn.className = "chat-code-btn"; wrapBtn.textContent = "换行"; wrapBtn.title = "自动换行"; wrapBtn.setAttribute("aria-label", "自动换行");
      wrapBtn.addEventListener("click", () => { const on = pre.classList.toggle("chat-code-wrap"); wrapBtn.classList.toggle("on", on); });
      actions.append(copyBtn, wrapBtn);
      head.append(label, actions);
      pre.before(block);
      block.append(head, pre);
    }

    // 1) 图片：等比缩放、本地路径解析、点击放大、失败占位
    for (const img of Array.from(host.querySelectorAll("img"))) {
      const raw = img.getAttribute("src") ?? "";
      img.classList.add("chat-img");
      img.setAttribute("referrerpolicy", "no-referrer");
      const alt = img.getAttribute("alt") || "图片";
      img.setAttribute("alt", alt);
      // 预览关闭后需要把焦点还给触发图片；-1 只允许程序化聚焦，不增加 Tab 停靠点。
      img.tabIndex = -1;
      const resolved = resolveImgSrc(raw, props.rootUri);
      if (resolved !== raw) img.setAttribute("src", resolved);
      img.addEventListener("error", () => {
        img.classList.add("chat-img-broken");
        const ph = document.createElement("span");
        ph.className = "chat-img-placeholder";
        // 显示可辨认的原始路径；raw 可能已被净化层清空，此时回退到解码后的地址。
        const shown = imgFallbackPath(raw, resolved);
        ph.textContent = `图片加载失败：${shown}`;
        img.replaceWith(ph);
      }, { once: true });
      img.addEventListener("click", () => props.onImageOpen(resolved, alt, img), { once: false });
    }

    // 2) 文件链接：文本节点中的 `路径:行[:列]`（含 code/文字；跳过已有链接内）
    const nameGroups = new Map<string, OfficeFileRef[]>();
    for (const f of props.officeFiles ?? []) nameGroups.set(f.name, [...(nameGroups.get(f.name) ?? []), f]);
    const officeByName = new Map([...nameGroups].filter(([, group]) => group.length === 1).map(([name, group]) => [name, group[0]]));
    const officeByPath = new Map((props.officeFiles ?? []).map(f => [f.path.replaceAll("\\", "/"), f]));
    // 路径不含空格；必须以 扩展名:数字 结尾；URL（://…）不作为文件链接
    const pattern = /((?:[A-Za-z]:[\\/])?[^\s<>"'`，。；：！？（）\[\]{}]+\.[A-Za-z0-9]{1,8}):(\d{1,6})(?::(\d{1,6}))?/;
    const prepareLink = (a: HTMLAnchorElement, path: string, line?: string, col?: string) => {
      a.classList.add("chat-loc"); a.dataset.path = path;
      if (line) a.dataset.line = line;
      if (col) a.dataset.col = col;
      a.href = "#";
      a.title = props.canLocate ? "点击打开并定位到该行" : "无项目上下文：点击复制路径";
    };
    // Markdown 显式文件链接也必须接入定位（保留真实HTTP链接原行为）。
    for (const a of Array.from(host.querySelectorAll<HTMLAnchorElement>("a[href]"))) {
      const href = a.getAttribute("href") ?? "";
      if (/^(?:https?:|mailto:|data:|javascript:|#)/i.test(href)) continue;
      const match = pattern.exec(href);
      if (match) prepareLink(a, match[1], match[2], match[3]);
      else if (/\.[a-z0-9]{1,8}$/i.test(href)) prepareLink(a, href);
    }
    const walk = (node: Text) => {
      const text = node.textContent ?? "";
      if (!text || text.length > 2000) return;
      if (node.parentElement?.closest("a")) return;
      if (!/\.\w{1,8}:\d/.test(text)) return;
      const frag = document.createDocumentFragment();
      let rest: string = text;
      let made = false;
      while (rest) {
        const m = pattern.exec(rest);
        // 排除 URL 中的伪路径（:// 前缀）
        if (!m || rest.slice(Math.max(0, m.index - 8), m.index).endsWith("://")) {
          frag.appendChild(document.createTextNode(rest));
          break;
        }
        const before = rest.slice(0, m.index);
        if (before) frag.appendChild(document.createTextNode(before));
        const a = document.createElement("a");
        a.className = "chat-loc";
        const path = m[1];
        const line = m[2];
        const col = m[3];
        if (m[1].includes("://")) {
          frag.appendChild(document.createTextNode(before + m[0]));
          rest = rest.slice(m.index + m[0].length);
          continue;
        }
        prepareLink(a, path, line, col);
        a.textContent = `${path}${line ? `:${line}` : ""}${col ? `:${col}` : ""}`;
        a.setAttribute("title", props.canLocate ? "点击打开并定位到该行" : "无项目上下文：点击复制路径");
        frag.appendChild(a);
        made = true;
        rest = rest.slice(m.index + m[0].length);
      }
      if (made) node.replaceWith(frag);
    };

    const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
    const texts: Text[] = [];
    while (walker.nextNode()) texts.push(walker.currentNode as Text);
    texts.forEach(walk);

    // 3) 办公文件名引用（CR-043：文件引用可定位同一树节点）
    if (officeByName.size > 0) {
      for (const a of Array.from(host.querySelectorAll<HTMLElement>("a.chat-loc"))) {
        const name = (a.dataset.path ?? "").split(/[\\/]/).pop() ?? "";
        const f = officeByPath.get((a.dataset.path ?? "").replaceAll("\\", "/")) ?? officeByName.get(name);
        if (f) {
          a.dataset.officeFile = f.id;
          a.dataset.officeProject = props.projectId ?? "";
        }
      }
      // 无行号的纯文件名（如 `报告.docx`）也链接化
      const walker2 = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
      const texts2: Text[] = [];
      while (walker2.nextNode()) texts2.push(walker2.currentNode as Text);
      for (const node of texts2) {
        const text = node.textContent ?? "";
        if (!text || node.parentElement?.closest("a")) continue;
        let replaced = false;
        const frag = document.createDocumentFragment();
        let rest = text;
        while (rest) {
          let hit: { name: string; id: string; idx: number } | null = null;
          for (const [name, f] of officeByName) {
            const idx = rest.indexOf(name);
            if (idx >= 0 && (hit == null || idx < hit.idx)) hit = { name, id: f.id, idx };
          }
          if (!hit) {
            frag.appendChild(document.createTextNode(rest));
            break;
          }
          if (hit.idx > 0) frag.appendChild(document.createTextNode(rest.slice(0, hit.idx)));
          const a = document.createElement("a");
          a.className = "chat-loc";
          a.dataset.officeFile = hit.id;
          a.href = "#";
          a.textContent = hit.name;
          a.setAttribute("title", "点击定位到项目文件树");
          frag.appendChild(a);
          replaced = true;
          rest = rest.slice(hit.idx + hit.name.length);
        }
        if (replaced) node.replaceWith(frag);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [html, props.projectId, props.rootUri, props.canLocate, props.officeFiles]);

  // 链接点击统一处理（事件委托）
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const onClick = (e: MouseEvent) => {
      const a = (e.target as HTMLElement).closest("a.chat-loc") as HTMLElement | null;
      if (!a) return;
      e.preventDefault();
      e.stopPropagation();
      const officeId = a.dataset.officeFile;
      if (officeId && props.projectId) {
        requestLocate({ kind: "office-file", projectId: props.projectId!, fileId: officeId });
        return;
      }
      const path = a.dataset.path ?? "";
      const line = a.dataset.line ? Number(a.dataset.line) : undefined;
      const col = a.dataset.col ? Number(a.dataset.col) : undefined;
      if (props.canLocate) {
        requestLocate({ kind: "file", path, line, col, projectId: props.projectId, rootUri: props.rootUri });
      } else {
        navigator.clipboard?.writeText(path).catch(() => {});
        toast("当前会话未绑定项目目录，已复制路径", "warn");
      }
    };
    host.addEventListener("click", onClick);
    return () => host.removeEventListener("click", onClick);
  }, [props.canLocate, props.projectId, props.rootUri, toast]);

  return <div className="chat-md" ref={hostRef} dangerouslySetInnerHTML={{ __html: html }} />;
}

/* ---------- 工具块：同一 toolId 的调用与结果配对（AC-01~03） ---------- */

interface ToolPair {
  toolId: string;
  name: string | null;
  inputJson: string | null;
  result: { content: string; isError: boolean } | null;
  useMsg: UiMessage | null;
  resultMsg: UiMessage | null;
}

type ToolItem = { kind: "tool"; pair: ToolPair; part: "call" | "result" | "both" };
type Block = UiMessage | ToolItem;
type MessageRenderOptions = { replyActions?: boolean; onRetry?: () => void; onEdit?: () => void; onRestore?: () => void; liveThinking?: boolean };

function subagentState(status: string): string {
  switch (status) {
    case "done": case "completed": case "success": return "已完成";
    case "running": return "运行中";
    case "async_launched": return "派发中";
    case "failed": return "执行失败";
    case "launch_failed": return "启动失败";
    case "stopped": case "cancelled": return "已停止";
    case "awaiting_user": return "待确认";
    case "not_dispatched": return "未派发";
    default: return status;
  }
}

function sameSubagentRun(row: SubagentRow, generation: number, parentToolCallId: string | null | undefined, agentId: string | null | undefined, turnId?: string | null): boolean {
  return (!row.turnId || !!turnId && row.turnId === turnId)
    && (row.generation ?? 1) === generation
    && (!agentId || row.id === agentId)
    && (row.parentToolCallId ? row.parentToolCallId === parentToolCallId : !!agentId && row.id === agentId);
}

export function hasSubagentRuntime(message: UiMessage, subagents: readonly SubagentRow[], messages?: readonly UiMessage[]): boolean {
  return !!message.producerId && subagents.some(row => {
    const generation = message.agentGeneration;
    if (!Number.isSafeInteger(generation) || generation! <= 0 || !message.parentToolCallId) return false;
    if (!sameSubagentRun(row, generation!, message.parentToolCallId, message.producerId, message.turnId)) return false;
    if (row.turnId) return !!message.turnId && row.turnId === message.turnId
      && knownSubagentCli(row.startedCli ?? row.cli) !== null
      && (!row.hydrated || Array.isArray(row.events) && row.events.length > 0);
    if (!messages) return true;
    const lastUser = messages.map(candidate => candidate.role).lastIndexOf("user");
    const latestTurn = lastUser >= 0 ? messages.slice(lastUser + 1) : messages;
    if (!latestTurn.includes(message)) return false;
    return latestTurn.filter(candidate => candidate.role === "subagent"
      && sameSubagentRun(row, candidate.agentGeneration ?? 1, candidate.parentToolCallId, candidate.producerId, candidate.turnId)).length === 1;
  });
}

function withSubagentRuntime(row: SubagentRow, message?: UiMessage): UiMessage {
  return mkMsg({
    ...message, id: message?.id ?? `subagent-${row.id}-${row.generation ?? 1}`, role: "subagent",
    producerId: row.id, producerTask: row.title, fullTask: row.fullTask,
    turnId: row.turnId ?? message?.turnId,
    messageSequence: row.messageSequence ?? message?.messageSequence,
    originTurnId: row.originTurnId ?? message?.originTurnId,
    originToolCallId: row.originToolCallId ?? message?.originToolCallId,
    parentToolCallId: row.parentToolCallId ?? message?.parentToolCallId, agentGeneration: row.generation ?? 1,
    cli: row.cli ?? message?.cli, sourceLabel: row.stateLabel ?? row.status, content: row.output ?? message?.content ?? "",
    actualCli: row.startedCli === undefined ? message?.actualCli ?? null : row.startedCli,
    requestedCli: requestedSubagentCli(row),
    agentDuration: row.duration ?? (row.startedAt != null ? formatDur(Math.max(0, (row.endedAt ?? Date.now()) - row.startedAt)) : null), agentTokens: row.tokens, isError: row.status === "失败",
    activity: row.activity ?? message?.activity ?? null,
    capabilitiesSnapshot: row.capabilitiesSnapshot ?? message?.capabilitiesSnapshot ?? null,
    createdAt: message?.createdAt ?? row.startedAt,
  });
}

/** 持久化回执只确认同轮、同调用、同代次的卡片，保留最早真实调用位置。 */
export function mergeSubagentCalls(msgs: UiMessage[], subagents: readonly SubagentRow[] = []): UiMessage[] {
  const boundaries = new Map<UiMessage, number>();
  let boundary = 0;
  const unique = new Map<string, UiMessage>();
  for (const message of msgs) {
    if (message.role === "user") boundary++;
    boundaries.set(message, boundary);
    const key = JSON.stringify([boundary, message.turnId ?? null, message.id]);
    // 同一稳定ID的重发不新增位置；快照可以确认原块内容。
    const previous = unique.get(key);
    const confirmed = previous ? { ...previous, ...message } : message;
    boundaries.set(confirmed, boundary);
    unique.set(key, confirmed);
  }
  const ordered = [...unique.values()];
  const lastBoundary = boundary;
  const indexByMsg = new Map<UiMessage, number>();
  const toolResultsByToolId = new Map<string, UiMessage[]>();
  const subagentsByBoundary = new Map<number, UiMessage[]>();
  ordered.forEach((msg, idx) => {
    indexByMsg.set(msg, idx);
    const b = boundaries.get(msg) ?? 0;
    if (msg.role === "tool_result" && msg.toolId) {
      const list = toolResultsByToolId.get(msg.toolId);
      if (list) list.push(msg);
      else toolResultsByToolId.set(msg.toolId, [msg]);
    } else if (msg.role === "subagent") {
      const list = subagentsByBoundary.get(b);
      if (list) list.push(msg);
      else subagentsByBoundary.set(b, [msg]);
    }
  });
  const lastBoundarySubagents = subagentsByBoundary.get(lastBoundary) ?? [];
  const sameTurn = (a: UiMessage, b: UiMessage) => boundaries.get(a) === boundaries.get(b)
    && (!a.turnId || !b.turnId || a.turnId === b.turnId);
  const runtimeFor = (message: UiMessage, generation: number, parent: string | null | undefined, agentId: string | null | undefined) => subagents.find(row => {
    if (!sameSubagentRun(row, generation, parent, agentId, message.turnId)) return false;
    if (row.turnId) return true;
    // 旧runtime无轮次时仅兼容最新用户轮内唯一调用，不能覆盖历史轮。
    if (boundaries.get(message) !== lastBoundary) return false;
    const matches = lastBoundarySubagents.filter(candidate =>
      sameSubagentRun(row, candidate.agentGeneration ?? 1, candidate.parentToolCallId, candidate.producerId, candidate.turnId));
    return matches.length <= 1;
  });
  const replacements = new Map<UiMessage, UiMessage>();
  const consumed = new Set<UiMessage>();
  for (const call of ordered) {
    if (call.role !== "tool_use" || !call.toolId) continue;
    const dispatch = call.toolName === "subagent";
    const native = call.toolName === "codex_spawn_agent" || call.toolName === "codex_send_input";
    const claude = call.toolName === "Task" || call.toolName === "Agent";
    if (!dispatch && !native && !claude) continue;
    const resultCandidates = toolResultsByToolId.get(call.toolId) ?? [];
    const result = resultCandidates.find(message => {
      if (consumed.has(message) || !sameTurn(call, message)) return false;
      const receipt = parseJson<Record<string, unknown>>(message.content);
      const resultGeneration = message.agentGeneration ?? (typeof receipt?.generation === "number" ? receipt.generation : null);
      return (call.agentGeneration == null || resultGeneration == null || call.agentGeneration === resultGeneration)
        && (!call.producerId || !message.producerId || call.producerId === message.producerId);
    });
    const input = parseJson<Record<string, unknown>>(call.inputJson) ?? {};
    const output = parseJson<Record<string, unknown>>(result?.content ?? null) ?? {};
    const rawAgentId = typeof output.agentId === "string" ? output.agentId : null;
    const agentId = rawAgentId && native && !rawAgentId.startsWith("codex-native:") ? `codex-native:${rawAgentId}` : rawAgentId;
    const generation = call.agentGeneration ?? (typeof output.generation === "number" ? output.generation : null);
    const turnSubagents = subagentsByBoundary.get(boundaries.get(call) ?? 0) ?? [];
    const candidates = turnSubagents.filter(message => !consumed.has(message) && sameTurn(call, message)
      && (generation == null || (message.agentGeneration ?? 1) === generation)
      && (!agentId || message.producerId === agentId)
      && (message.parentToolCallId ? message.parentToolCallId === call.toolId : !!agentId && message.producerId === agentId));
    const liveMessage = candidates.length === 1 ? candidates[0] : undefined;
    // Task/Agent与send_input只有可信本代原生卡时才合并，普通工具及未知续接保持原文。
    if ((claude || call.toolName === "codex_send_input") && !liveMessage) continue;
    const runGeneration = generation ?? liveMessage?.agentGeneration ?? 1;
    const runtime = runtimeFor(liveMessage ?? call, runGeneration, call.toolId, agentId ?? liveMessage?.producerId);
    const live = runtime ? withSubagentRuntime(runtime, liveMessage) : liveMessage;
    const fullTask = live?.fullTask || (typeof output.fullTask === "string" ? output.fullTask : typeof input.task === "string" ? input.task : "");
    const name = live?.producerTask || subagentTaskName(typeof output.taskName === "string" ? output.taskName : typeof input.taskName === "string" ? input.taskName : native ? fullTask.split(/\r?\n/).find(line => line.trim())?.trim().slice(0, 60) : null, fullTask);
    const receiptState = output.source === "nestcraft_dispatch" ? output.status === "done" || output.status === "completed" ? "已完成"
      : output.status === "failed" && output.processStarted === true ? "执行失败" : output.status === "failed" || output.status === "launch_failed" ? "启动失败"
      : output.status === "stopped" ? "已停止" : output.status === "not_dispatched" ? "未派发" : null : null;
    const state = receiptState || live?.sourceLabel || (result?.isError || output.status === "failed" ? "启动失败" : call.streaming && output.status === "async_launched" ? "派发中" : result ? "历史记录 · 当前状态未知" : call.streaming ? "派发中" : "派发结果未记录");
    const resultCli = result && agentId
      ? native && !result.isError && output.status === "completed" ? "codex" : output.processStarted === true ? knownSubagentCli(output.actualCli) : null
      : null;
    const actualCli = knownSubagentCli(live?.actualCli) ?? resultCli;
    const requestedCli = native ? "codex" : knownSubagentCli(live?.requestedCli) ?? knownSubagentCli(output.requestedCli)
      ?? knownSubagentCli(input.requestedCli) ?? knownSubagentCli(input.cli);
    const anchor = liveMessage && (indexByMsg.get(liveMessage) ?? 0) < (indexByMsg.get(call) ?? 0) ? liveMessage : call;
    const card = mkMsg({
      ...live, id: liveMessage?.kind === "nativeSubagent" ? liveMessage.id : anchor.id, role: "subagent", turnId: call.turnId ?? live?.turnId,
      messageSequence: anchor.messageSequence ?? call.messageSequence ?? live?.messageSequence,
      producerId: live?.producerId ?? (resultCli ? agentId : null),
      producerTask: name, fullTask, parentToolCallId: call.toolId, agentGeneration: runGeneration,
      cli: live?.cli ?? resultCli, actualCli: native && actualCli ? "codex" : actualCli, requestedCli,
      content: receiptState && typeof output.output === "string" ? output.output : live?.content || (output.source === "nestcraft_dispatch" && typeof output.output === "string" ? output.output : result?.isError ? native ? "Codex 未能启动子智能体。" : result.content : ""),
      sourceLabel: state,
      agentDuration: live?.agentDuration ?? (output.source === "nestcraft_dispatch" && typeof output.durationMs === "number" && Number.isFinite(output.durationMs) && output.durationMs >= 0 ? formatMessageDuration(output.durationMs) : null),
      agentTokens: live?.agentTokens ?? (output.source === "nestcraft_dispatch" && typeof output.tokens === "number" && Number.isFinite(output.tokens) && output.tokens >= 0 ? String(output.tokens) : null),
      activity: live?.activity ?? normalizeSubagentActivity(output.activity),
      capabilitiesSnapshot: live?.capabilitiesSnapshot ?? normalizeSubagentCapabilities(output.capabilitiesSnapshot),
      errorDetail: typeof output.errorDetail === "string" ? output.errorDetail : typeof output.error === "string" ? output.error : null,
      isError: live?.isError || result?.isError || state === "执行失败" || state === "启动失败", createdAt: anchor.createdAt ?? live?.createdAt,
      agentRawInput: call.inputJson, agentRawResult: result?.content ?? null,
    });
    replacements.set(anchor, card);
    if (anchor !== call) consumed.add(call);
    if (result) consumed.add(result);
    if (liveMessage && anchor !== liveMessage) consumed.add(liveMessage);
  }
  return ordered.filter(message => !consumed.has(message)).map(message => {
    const replacement = replacements.get(message);
    if (replacement) return replacement;
    const runtime = message.role === "subagent" && runtimeFor(message, message.agentGeneration ?? 1, message.parentToolCallId, message.producerId);
    if (runtime) return withSubagentRuntime(runtime, message);
    if (message.role === "subagent" && message.producerId?.startsWith("codex-native:")) {
      return { ...message, requestedCli: "codex", actualCli: knownSubagentCli(message.actualCli) ? "codex" : null };
    }
    return message;
  });
}

/** CR141-NATIVE-V02：审批只覆盖同轮匹配子卡的显示，不改写子运行生命周期。 */
export function projectSubagentApprovals(msgs: UiMessage[], context: {
  sessionId?: string;
  working?: boolean;
  subagents?: readonly SubagentRow[];
  now?: number;
}): UiMessage[] {
  if (!context.working || !context.sessionId) return msgs;
  const first = msgs.map(message => message.role).lastIndexOf("user");
  const turnId = first >= 0 ? msgs[first].turnId : null;
  if (!turnId) return msgs;
  const current = msgs.slice(first + 1);
  if (current.some(message => message.role === "error")) return msgs;
  const approvals = current.filter(message => message.role === "system" && message.kind === "grokApproval"
    && message.approvalRequest && message.approvalId === message.approvalRequest.requestId
    && message.turnId === turnId && approvalForTurn(message.approvalRequest, context.sessionId!, turnId));
  const settled = new Set(approvals.filter(message => isApprovalStatus(message.approvalStatus) && message.approvalStatus !== "pending")
    .map(message => approvalKey(message.approvalRequest!)));
  const now = context.now ?? Date.now();
  const pending = approvals.filter(message => message.approvalStatus === "pending" && !settled.has(approvalKey(message.approvalRequest!)))
    .map(message => message.approvalRequest!)
    .filter(request => request.agentId && request.generation != null
      && (request.expiresAt == null || Number.isFinite(request.expiresAt) && request.expiresAt > now));
  if (!pending.length) return msgs;
  const latest = new Map<string, number>();
  for (const message of msgs) {
    if (message.role === "subagent" && message.producerId && Number.isSafeInteger(message.agentGeneration) && message.agentGeneration! > 0) {
      latest.set(message.producerId, Math.max(latest.get(message.producerId) ?? 0, message.agentGeneration!));
    }
  }
  for (const row of context.subagents ?? []) {
    if (Number.isSafeInteger(row.generation) && row.generation! > 0) latest.set(row.id, Math.max(latest.get(row.id) ?? 0, row.generation!));
  }
  return msgs.map((message, index) => {
    if (index <= first || message.role !== "subagent" || message.isError || !message.producerId
      || !Number.isSafeInteger(message.agentGeneration) || message.agentGeneration! <= 0
      || latest.get(message.producerId) !== message.agentGeneration
      || message.turnId != null && message.turnId !== turnId
      || !["运行中", "派发中", "待确认", "等待审批"].includes(message.sourceLabel ?? "")) return message;
    // 原生 spawn 的 completed 只是创建完成；只有宿主派发终态回执能阻止恢复待审。
    const receipt = parseJson<Record<string, unknown>>(message.agentRawResult ?? null);
    if (receipt?.source === "nestcraft_dispatch" && ["done", "success", "completed", "failed", "launch_failed", "stopped", "not_dispatched"].includes(String(receipt.status))) return message;
    if (!pending.some(request => request.agentId === message.producerId && request.generation === message.agentGeneration)) return message;
    return { ...message, sourceLabel: "等待审批" };
  });
}

function buildBlocks(msgs: UiMessage[]): Block[] {
  const out: Block[] = [];
  const pending = new Map<string, ToolItem>();
  for (const m of msgs) {
    if (m.role === "user") pending.clear();
    if (m.role === "system" && m.kind === "planUpdate") continue;
    if (m.role === "tool_use" && m.toolId) {
      const item: ToolItem = {
        kind: "tool", part: "call",
        pair: { toolId: m.toolId, name: m.toolName, inputJson: m.inputJson, result: null, useMsg: m, resultMsg: null },
      };
      out.push(item);
      pending.set(m.toolId, item);
      continue;
    }
    if (m.role === "tool_result" && m.toolId) {
      const call = pending.get(m.toolId);
      const pair: ToolPair = call?.pair ?? { toolId: m.toolId, name: null, inputJson: null, result: null, useMsg: null, resultMsg: null };
      pair.result = { content: m.content, isError: m.isError };
      pair.resultMsg = m;
      if (call && out[out.length - 1] === call) call.part = "both";
      else out.push({ kind: "tool", part: "result", pair });
      pending.delete(m.toolId);
      continue;
    }
    out.push(m);
  }
  return out;
}

/** CR-116（UI-CR116-v2）：过程图标统一为 20px 容器 + 14px 线性图形。 */
function ProcessIcon(props: { kind: ToolCategory | "thinking" | "agent" | "group"; failed?: boolean }) {
  const { kind, failed } = props;
  const tone = kind === "thinking" ? "think" : kind === "agent" ? "agent" : kind === "group" ? "group" : "tool";
  return <span className={`chat-ico chat-ico-${tone}${failed ? " is-fail" : ""}`} aria-hidden="true">
    <ProcessIconGlyph kind={kind} />
  </span>;
}

function ProcessIconGlyph({ kind }: { kind: ToolCategory | "thinking" | "agent" | "group" }) {
  const common = { fill: "none", stroke: "currentColor", strokeWidth: 1.5, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, "aria-hidden": true };
  if (kind === "thinking") {
    return <svg viewBox="0 0 16 16" {...common}><path d="M3 4a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2H7l-3 2v-2a2 2 0 0 1-1-2Z" /><path d="M5.5 6.5h.01M8 6.5h.01M10.5 6.5h.01" strokeWidth={1.9} /></svg>;
  }
  if (kind === "agent") {
    return <svg viewBox="0 0 16 16" {...common}><circle cx="8" cy="3.5" r="1.75" /><circle cx="3.5" cy="12" r="1.75" /><circle cx="12.5" cy="12" r="1.75" /><path d="m7 5-2.5 5.5M9 5l2.5 5.5M5.5 12h5" /></svg>;
  }
  if (kind === "group") {
    return <svg viewBox="0 0 16 16" {...common}><path d="m8 2 5.5 3L8 8 2.5 5Z" /><path d="M2.5 8 8 11l5.5-3M2.5 11 8 14l5.5-3" /></svg>;
  }
  if (kind === "change") {
    return <svg viewBox="0 0 16 16" {...common}><path d="M11.5 2.5 13.5 4.5 6 12H4v-2Z" /><path d="M10 4l2 2M4 14h8" /></svg>;
  }
  if (kind === "run") {
    return <svg viewBox="0 0 16 16" {...common}><rect x="2.5" y="3" width="11" height="10" rx="2" /><path d="m6 7 1.5 1.5L6 10M9 10h2" /></svg>;
  }
  if (kind === "explore") {
    return <svg viewBox="0 0 16 16" {...common}><circle cx="7" cy="7" r="3.75" /><path d="m10 10 3.5 3.5" /></svg>;
  }
  return <svg viewBox="0 0 16 16" {...common}><path d="M9.5 2.5a3.4 3.4 0 0 0-4 4.5L2.7 10a1.6 1.6 0 0 0 2.3 2.3L8 9.5a3.4 3.4 0 0 0 4.5-4l-2 2-2-.5-.5-2Z" /></svg>;
}

function ToolBlock({ pair, part, sessionKey }: ToolItem & { sessionKey?: string }) {
  const item = { pair, part };
  const [fullOutput, setFullOutput] = useState<string | null>(null);
  const [loadingFull, setLoadingFull] = useState(false);
  const running = pair.result == null && !!pair.useMsg?.streaming;
  const orphanResult = pair.useMsg == null;
  const orphanUse = pair.result == null && !running;
  const failed = toolFailed(item);
  const status = failed ? "fail" : running ? "run" : pair.result ? "ok" : "pending";
  const statusText = part === "call" && pair.result ? "结果见下方" : orphanResult ? `来源调用未记录${failed ? " · 失败" : ""}` : failed ? "失败" : running ? "执行中" : orphanUse ? "结果未返回" : "完成";
  const failureSummary = part !== "call" && failed
    ? pair.result?.content.trim().replace(/\s+/g, " ").slice(0, 160) || "工具执行失败，未返回错误详情"
    : "";
  const { inputText, command, parametersText } = presentToolInput(pair.inputJson);
  const rawOutput = part === "call" && pair.result ? null : pair.result?.content ?? pair.useMsg?.toolOutput;
  const output = fullOutput ?? rawOutput;
  const isTruncatedPreview = fullOutput === null && !!rawOutput && rawOutput.includes("[输出较大，已折叠预览") && !!sessionKey && !!pair.resultMsg?.id;
  const exitCode = part === "call" ? null : pair.resultMsg?.exitCode ?? pair.useMsg?.exitCode;
  const display = toolDisplayName(pair.name);
  const summary = summarizeSingleTool(item, display);
  return (
    <div className="chat-msg">
      <div className={`chat-toolblock ${status}`}>
        <details className="chat-tool-detail">
          <summary className="chat-tool-summary" aria-label={summary.text}><ProcessIcon kind={summary.category} failed={failed} /><span>{summary.text}</span><span className={`chat-tool-summary-state st-${status}`}>{statusText}</span><Icon className="chat-tool-chevron" name="chevronRight" size={14} /></summary>
          <div className="chat-toolblock-body">
            <div className="chat-toolblock-head">
              <span className="chat-tool-name">{display ?? pair.name ?? "工具调用"}{part === "result" && " · 结果"}</span>
              {" · "}<span className={`chat-tool-state st-${status}`}>{statusText}{exitCode != null && ` · 退出码 ${exitCode}`}</span>
            </div>
            {failureSummary && <div className="chat-tool-fail-summary" title={pair.result?.content}>{failureSummary}</div>}
            {command !== null ? <pre className="chat-tool-command">{command || "（命令未记录）"}</pre> : inputText !== null && <pre>{inputText}</pre>}
            {parametersText && parametersText !== "{}" && <pre title="输入参数">{parametersText}</pre>}
            {output != null && <pre className={failed ? "chat-tool-err" : ""}>{output || "（无输出）"}</pre>}
            {isTruncatedPreview && (
              <button
                type="button"
                className="chat-older-btn"
                disabled={loadingFull}
                onClick={() => {
                  if (!sessionKey || !pair.resultMsg?.id) return;
                  setLoadingFull(true);
                  api.chatMessageFullContent(sessionKey, pair.resultMsg.id)
                    .then(text => setFullOutput(text))
                    .catch(() => {})
                    .finally(() => setLoadingFull(false));
                }}
              >
                {loadingFull ? "正在加载完整输出…" : "加载完整输出原文"}
              </button>
            )}
            {exitCode != null && <div className="chat-tool-exit">退出码 {exitCode}</div>}
          </div>
        </details>
      </div>
    </div>
  );
}
interface Turn {
  id: string;
  user: UiMessage | null;
  reply: Block[];
}

function buildTurns(blocks: Block[]): Turn[] {
  const turns: Turn[] = [];
  for (const block of blocks) {
    if (!("pair" in block) && block.role === "user") {
      turns.push({ id: block.id, user: block, reply: [] });
    } else {
      if (!turns.length) turns.push({ id: "history-start", user: null, reply: [] });
      turns[turns.length - 1].reply.push(block);
    }
  }
  return turns;
}

function toolKey({ pair, part }: ToolItem) { return (part === "result" ? pair.resultMsg?.id : pair.useMsg?.id) ?? pair.toolId; }

function ExecutionProcess({ blocks, working, visible, startedAt, recordedDuration, durationSource, subagentView, renderMessage }: {
  blocks: Block[];
  working: boolean;
  visible: boolean;
  startedAt?: number;
  recordedDuration?: number | null;
  durationSource?: string | null;
  subagentView?: boolean;
  renderMessage: (m: UiMessage, opts?: MessageRenderOptions) => React.ReactNode;
}) {
  const [open, setOpen] = useState(working);
  const wasWorking = useRef(working);
  const [clock, setClock] = useState<number | undefined>();
  const clockOrigin = useRef<{ start: number; offset: number; monotonic: number } | null>(null);
  useEffect(() => {
    if (wasWorking.current !== working) setOpen(working);
    wasWorking.current = working;
  }, [working]);
  useEffect(() => {
    if (!working || !visible || startedAt == null || !Number.isFinite(startedAt)) return;
    if (clockOrigin.current?.start !== startedAt) clockOrigin.current = { start: startedAt, offset: Math.max(0, Date.now() - startedAt), monotonic: performance.now() };
    let timer: ReturnType<typeof setInterval> | undefined;
    const sync = () => {
      if (timer !== undefined) clearInterval(timer);
      timer = undefined;
      if (!document.hidden) {
        const tick = () => {
          const origin = clockOrigin.current!;
          setClock(origin.start + origin.offset + Math.max(0, performance.now() - origin.monotonic));
        };
        tick();
        timer = setInterval(tick, 1000);
      }
    };
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => { if (timer !== undefined) clearInterval(timer); document.removeEventListener("visibilitychange", sync); };
  }, [working, visible, startedAt]);
  const steps: (UiMessage | ToolItem | ToolItem[])[] = [];
  for (const block of blocks) {
    if ("pair" in block && !subagentView) {
      const last = steps[steps.length - 1];
      if (Array.isArray(last)) last.push(block);
      else steps.push([block]);
    } else steps.push(block);
  }
  const duration = working ? workDurationMs(startedAt, clock) : recordedDuration ?? null;
  const label = working ? `${subagentView ? "子智能体执行中" : "工作中"}${duration !== null ? ` ${formatWorkDuration(duration)}` : ""}`
    : duration !== null ? `${subagentView ? "子智能体已执行" : "已工作"}${duration < 1000 ? "" : " "}${formatWorkDuration(duration)}` : `${subagentView ? "子智能体已执行" : "已工作"} · 耗时未记录`;
  const timingTitle = working ? "本轮运行经过时间" : durationSource === "codex_native_terminal" ? "来自原生轮次完成记录" : duration !== null ? "来自宿主单调计时，结束后保持不变" : "历史没有可核验的整轮运行耗时";
  const processStats = steps.reduce((counts, step) => {
    if (Array.isArray(step)) counts.tools += step.length;
    else if ("pair" in step) counts.tools += 1;
    else if (step.role === "subagent") counts.agents += 1;
    else if (step.thinking) counts.thinking += 1;
    return counts;
  }, { thinking: 0, tools: 0, agents: 0 });
  const statsLabel = [processStats.thinking ? `${processStats.thinking} 思考` : "", processStats.tools ? `${processStats.tools} 次工具` : "", processStats.agents ? `${processStats.agents} 个子智能体` : ""].filter(Boolean).join(" · ");
  const liveThinkingId = working && !subagentView
    ? [...blocks].reverse().find((block): block is UiMessage => !("pair" in block) && block.role === "assistant" && !!block.thinking?.trim())?.id
    : undefined;
  return <details className="chat-turn-process" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary title={timingTitle}><span className="chat-process-status-dot" data-running={working} aria-hidden /> <span className="chat-process-label">{label}</span>{statsLabel && <span className="chat-process-stats">{statsLabel}</span>}<Icon className="chat-process-chevron" name="chevronRight" size={16} /></summary>
    <div className="chat-turn-process-body">
      {steps.map(step => {
        if (!Array.isArray(step)) return "pair" in step ? <ToolBlock key={toolKey(step)} {...step} /> : renderMessage(step, { liveThinking: step.id === liveThinkingId });
        if (step.length < 2) return <ToolBlock key={toolKey(step[0])} {...step[0]} />;
        const summary = summarizeTools(step);
        const state = step.some(item => toolFailed(item)) ? "失败" : step.some(item => !item.pair.result && item.pair.useMsg?.streaming) ? "执行中" : step.every(item => item.pair.result) ? "完成" : "结果未返回";
        return <details className="chat-tool-group" key={toolKey(step[0])}>
          <summary aria-label={summary.text}><ProcessIcon kind="group" /><span>{summary.text}</span><span className={`chat-tool-summary-state ${state === "完成" ? "st-ok" : state === "失败" ? "st-fail" : "st-run"}`}>{state}</span><Icon className="chat-group-chevron" name="chevronRight" size={14} /></summary>
          <div className="chat-tool-group-body">{step.map(item => <ToolBlock key={toolKey(item)} {...item} />)}</div>
        </details>;
      })}
    </div>
  </details>;
}
/* ---------- 消息列表 ---------- */

export function MessageList(props: {
  msgs: UiMessage[];
  /** 当前会话内存中的真实子运行记录；不持久化回原始工具历史。 */
  subagents?: readonly SubagentRow[];
  subagentRevision?: number;
  projectId?: string;
  rootUri?: string;
  officeFiles?: OfficeFileRef[];
  visible?: boolean;
  /** 本轮从提交到 settled 的 working 状态；独立于 assistant 消息创建。 */
  working?: boolean;
  /** 子会话共用完整呈现，但禁用编辑和重试执行动作；复制仍可用。 */
  readOnly?: boolean;
  /** UI-CR166：子详情逐项呈现工具，不额外套主会话工具组。 */
  subagentView?: boolean;
  stepsSlot?: React.ReactNode;
  /** CR-062：点开子智能体只读详情。 */
  onOpenAgent?: (agentId: string) => void;
  /** 新增（可选）：会话级滚动记忆键；缺失时以首条消息 id 兜底。 */
  sessionKey?: string;
  /** 兼容入口：CR-127 起最终失败不再渲染重试按钮。 */
  onRetryTurn?: (errorMsgId: string) => void;
  /** 新增（可选）：在用户消息上渲染「编辑」。 */
  onEditUserMessage?: (msgId: string, text: string) => void;
  /** CR-171：长会话向上分页加载更早消息。 */
  hasOlderMessages?: boolean;
  loadingOlderMessages?: boolean;
  onLoadOlderMessages?: () => void;
  /** CR-171：回合级代码/对话回退检查点。 */
  checkpoints?: readonly ChatTurnCheckpoint[];
  onRestoreTurn?: (userMsg: UiMessage, checkpoint: ChatTurnCheckpoint | null) => void;
  /** CR-116：阅读列左右把手，由 ChatPanel 注入；渲染在消息滚动区外层的定位容器内。 */
  columnHandles?: React.ReactNode;
}) {
  const boxRef = useRef<HTMLDivElement | null>(null);
  const stickRef = useRef(true);
  const toast = useToast();
  const canLocate = !!props.rootUri || (props.officeFiles?.length ?? 0) > 0;
  // 正文 Markdown 图片画廊：点击任一图片，可在该消息全部 Markdown 图片间切换（复用附件预览 UI）。
  const [gallery, setGallery] = useState<{ items: GalleryItem[]; index: number; back: HTMLElement } | null>(null);
  // 会话级滚动记忆（内存 Map）；键优先取 sessionKey，缺失时用首条消息 id 兜底。
  const scrollMemory = useRef<Map<string, number>>(new Map());
  const activeKeyRef = useRef<string | null>(null);
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const [activeTurnId, setActiveTurnId] = useState<string | undefined>(undefined);
  const [visibleTurnBudget, setVisibleTurnBudget] = useState(28);
  const scrollRafRef = useRef<number | null>(null);
  const sessionKey = props.sessionKey ?? props.msgs[0]?.id ?? "chat";
  useEffect(() => () => { if (scrollRafRef.current !== null) window.cancelAnimationFrame(scrollRafRef.current); }, []);
  useEffect(() => { setVisibleTurnBudget(28); }, [sessionKey]);

  const syncScrollState = () => {
    const el = boxRef.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 90;
    stickRef.current = near;
    setShowScrollBottom(prev => (prev === !near ? prev : !near));
  };

  const syncActiveTurn = () => {
    const el = boxRef.current;
    if (!el) return;
    const secs = Array.from(el.querySelectorAll<HTMLElement>(".chat-turn[data-turn-id]"));
    if (!secs.length) { setActiveTurnId(undefined); return; }
    const boxTop = el.getBoundingClientRect().top;
    let best: HTMLElement = secs[0], bestDist = Infinity;
    for (const s of secs) {
      const d = Math.abs(s.getBoundingClientRect().top - boxTop - 8);
      if (d < bestDist) { bestDist = d; best = s; }
    }
    setActiveTurnId(best.getAttribute("data-turn-id") ?? undefined);
  };

  const onScroll = () => {
    const el = boxRef.current;
    if (!el) return;
    syncScrollState();
    if (scrollRafRef.current === null) {
      scrollRafRef.current = window.requestAnimationFrame(() => {
        scrollRafRef.current = null;
        syncActiveTurn();
      });
    }
    // 记录当前会话的阅读位置；内存保存，不写持久化。
    scrollMemory.current.set(sessionKey, el.scrollTop);
  };

  // 切换会话时恢复 scrollTop；同会话新消息仅在底部附近时贴底；滚动位置写入 Map。
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    if (activeKeyRef.current !== sessionKey) {
      activeKeyRef.current = sessionKey;
      const saved = scrollMemory.current.get(sessionKey);
      if (saved != null) {
        el.scrollTop = saved;
        syncScrollState();
        // Markdown 异步渲染会撑开高度，下一帧再校正一次以贴近记忆位置。
        const raf = window.requestAnimationFrame(() => {
          const cur = boxRef.current;
          if (cur && activeKeyRef.current === sessionKey) { cur.scrollTop = saved; syncScrollState(); }
        });
        return () => window.cancelAnimationFrame(raf);
      }
      el.scrollTop = el.scrollHeight;
      stickRef.current = true;
      setShowScrollBottom(false);
      return;
    }
    if (stickRef.current) el.scrollTop = el.scrollHeight;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionKey, props.msgs]);

  const scrollToBottom = () => {
    const el = boxRef.current;
    if (!el) return;
    stickRef.current = true;
    setShowScrollBottom(false);
    try { el.scrollTo({ top: el.scrollHeight, behavior: "smooth" }); }
    catch { el.scrollTop = el.scrollHeight; }
  };

  const orderedMsgs = useMemo(
    () => promoteLastTerminalFailure(projectSubagentApprovals(mergeSubagentCalls(props.msgs, props.subagents), {
      sessionId: props.sessionKey, working: props.working, subagents: props.subagents,
    })),
    [props.msgs, props.subagents, props.subagentRevision, props.sessionKey, props.working],
  );
  const turns = useMemo(() => buildTurns(buildBlocks(orderedMsgs)), [orderedMsgs]);
  /* CR-171：超长会话按最近窗口渐进挂载 Turn，避免一次性挂载数百轮重型 DOM 拖慢首屏与流式打字。 */
  const hiddenTurnCount = Math.max(0, turns.length - visibleTurnBudget);
  const visibleTurns = hiddenTurnCount > 0 ? turns.slice(hiddenTurnCount) : turns;
  const checkpointByTurnMsg = useMemo(() => {
    const map = new Map<string, ChatTurnCheckpoint>();
    for (const cp of props.checkpoints ?? []) {
      if (cp.turnMessageId && !map.has(cp.turnMessageId)) map.set(cp.turnMessageId, cp);
    }
    return map;
  }, [props.checkpoints]);
  /* CR-096 R2：概览卡片拆「第 N 轮」+ 摘要两行；摘要放宽到 40 字，超出由 CSS 两行省略。 */
  const navItems = useMemo<TurnNavItem[]>(() => turns.map((t, i) => ({ id: t.id, title: `第 ${i + 1} 轮`, summary: (t.user?.content ?? "会话开始").replace(/\s+/g, " ").slice(0, 40), kind: "user" as const })), [turns]);
  const jumpToTurn = (id: string) => {
    const targetIdx = turns.findIndex(t => t.id === id);
    if (targetIdx >= 0 && targetIdx < hiddenTurnCount) {
      setVisibleTurnBudget(turns.length - targetIdx + 4);
      window.requestAnimationFrame(() => {
        const el = boxRef.current?.querySelector<HTMLElement>(`.chat-turn[data-turn-id="${typeof CSS !== "undefined" && CSS.escape ? CSS.escape(id) : id}"]`);
        el?.scrollIntoView({ block: "start", behavior: "smooth" });
      });
      return;
    }
    const el = boxRef.current?.querySelector<HTMLElement>(`.chat-turn[data-turn-id="${typeof CSS !== "undefined" && CSS.escape ? CSS.escape(id) : id}"]`);
    el?.scrollIntoView({ block: "start", behavior: "smooth" });
  };
  // 回合导航：消息变化时刷新当前回合高亮（滚动时由 onScroll 更新）。
  useEffect(() => {
    syncActiveTurn();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [turns.length, sessionKey]);
  const workingSince = useMemo(() => {
    for (let i = props.msgs.length - 1; i >= 0; i -= 1) {
      const m = props.msgs[i];
      if (m.role === "user" && m.createdAt != null) return m.createdAt;
    }
    return undefined;
  }, [props.msgs]);
  // 点击正文图片：从该消息 .chat-md 收集全部 Markdown 图片，打开可在其间切换的画廊。
  const openMarkdownGallery = useCallback((src: string, alt: string, el: HTMLElement) => {
    const host = el.closest(".chat-md");
    const imgs = host ? Array.from(host.querySelectorAll<HTMLImageElement>("img")) : [];
    const items: GalleryItem[] = imgs.map(img => ({ src: img.getAttribute("src") ?? "", name: img.getAttribute("alt") || "图片" }));
    if (!items.length) items.push({ src, name: alt });
    const index = Math.max(0, imgs.indexOf(el as HTMLImageElement));
    setGallery({ items, index, back: el });
  }, []);

  if (props.msgs.length === 0 && !props.stepsSlot && !props.working) {
    return (
      <div className="chat-msgs chat-zcode-messages" style={{ justifyContent: "center" }}>
        <div className="chat-empty">
          <div className="chat-empty-icon" aria-hidden>
            <Icon name="message" size={26} />
          </div>
          <div className="chat-empty-title">{props.readOnly ? "暂无过程记录" : "开始新的对话"}</div>
          <div className="small">{props.readOnly ? "该子智能体尚未上报正文或工具调用。" : "在下方输入消息；@ 可引用项目文件与知识库，/ 选择能力"}</div>
        </div>
      </div>
    );
  }

  const renderMessage = (m: UiMessage, opts: MessageRenderOptions = {}) => <MessageRow key={m.id} m={m} showReplyActions={opts.replyActions} liveThinking={opts.liveThinking} onRetry={opts.onRetry} onEdit={opts.onEdit} onRestore={opts.onRestore} projectId={props.projectId} rootUri={props.rootUri} officeFiles={props.officeFiles} canLocate={canLocate} onOpenAgent={m.role === "subagent" && hasSubagentRuntime(m, props.subagents ?? [], orderedMsgs) ? props.onOpenAgent : undefined} onImageOpen={openMarkdownGallery} />;
  return (
    <>
      <div className="chat-msgs-wrap">
        <div className="chat-msgs chat-zcode-messages" ref={boxRef} onScroll={onScroll}>
          {(props.hasOlderMessages || hiddenTurnCount > 0) && (
            <div className="chat-older-bar">
              <button
                type="button"
                className="chat-older-btn"
                data-testid="chat-load-older-btn"
                disabled={props.loadingOlderMessages}
                onClick={() => {
                  const el = boxRef.current;
                  const prevHeight = el?.scrollHeight ?? 0;
                  const prevTop = el?.scrollTop ?? 0;
                  if (hiddenTurnCount > 0) {
                    setVisibleTurnBudget(b => b + 24);
                    window.requestAnimationFrame(() => {
                      if (el) el.scrollTop = prevTop + (el.scrollHeight - prevHeight);
                    });
                  } else {
                    props.onLoadOlderMessages?.();
                  }
                }}
              >
                {props.loadingOlderMessages
                  ? "正在加载更早对话…"
                  : hiddenTurnCount > 0
                    ? `展开更早的 ${Math.min(24, hiddenTurnCount)} 轮记录（共折叠 ${hiddenTurnCount} 轮）`
                    : "加载更早的对话历史"}
              </button>
            </div>
          )}
          {visibleTurns.map((turn, visibleIndex) => {
            const index = hiddenTurnCount + visibleIndex;
            const user = turn.user;
            const working = !!props.working && index === turns.length - 1;
            const hostNotes = turn.reply.filter((b): b is UiMessage => !("pair" in b) && b.kind === "subagentSummary");
            const approvals = turn.reply.filter((b): b is UiMessage => !("pair" in b) && b.kind === "grokApproval" && b.approvalStatus !== "pending");
            const reply = turn.reply.filter(b => "pair" in b || (b.kind !== "subagentSummary" && b.kind !== "grokApproval"));
            const tail = reply[reply.length - 1];
            const hasFinalSemantics = turn.reply.some(block => !("pair" in block) && (block.isFinal !== undefined || block.finalSource !== undefined));
            const markedFinals = reply.filter((block): block is UiMessage => !("pair" in block) && block.role === "assistant" && block.isFinal === true && !!block.content && !block.streaming);
            const explicitFinal = markedFinals[markedFinals.length - 1];
            const final = !working ? explicitFinal ?? (!hasFinalSemantics && tail && !("pair" in tail) && tail.role === "assistant" && !!tail.content && !tail.streaming ? tail : null) : null;
            const terminalError = tail && !("pair" in tail) && tail.role === "error" ? tail : null;
            // CR-102：重连提示/恢复留痕不进过程折叠——它们是用户必须看到的一行流程状态，
            // 提升到回合主流程（过程折叠之后、最终答复/错误卡之前）。
            const rawProcess = reply.filter(block => block !== final && block !== terminalError);
            const isFlowNote = (b: Block): b is UiMessage => !("pair" in b) && (b.kind === "retrying" || b.kind === "recovered");
            const flowNotes = rawProcess.filter(isFlowNote);
            const process = rawProcess.filter(b => !isFlowNote(b));
            const hasProcess = turn.user?.workDurationMs != null || process.some(block => "pair" in block || block.thinking || block.role === "subagent" || block.role === "assistant");
            const changedFiles = Array.from(new Set(turn.reply.flatMap(block => "pair" in block && classifyTool(block.pair.name) === "change" ? changedInputPaths(block.pair.inputJson) : [])));
            const cp = user ? (checkpointByTurnMsg.get(user.id) ?? null) : null;
            return <section className="chat-turn" key={turn.id} data-turn-id={turn.id} style={!working && visibleIndex < visibleTurns.length - 4 ? { contentVisibility: "auto", containIntrinsicSize: "0 180px" } : undefined}>
              {user && renderMessage(user, {
                onEdit: !props.readOnly && props.onEditUserMessage ? () => props.onEditUserMessage!(user.id, user.content) : undefined,
                onRestore: !props.readOnly && !props.working && props.onRestoreTurn ? () => props.onRestoreTurn!(user, cp) : undefined,
              })}
              {hasProcess || working ? <ExecutionProcess blocks={process} working={working} subagentView={props.subagentView} visible={props.visible !== false} startedAt={turn.user?.workStartedAt ?? turn.user?.createdAt} recordedDuration={turn.user?.workDurationMs} durationSource={turn.user?.workDurationSource} renderMessage={renderMessage} /> : process.map(block => "pair" in block ? <ToolBlock key={toolKey(block)} {...block} sessionKey={props.sessionKey} /> : renderMessage(block))}
              {flowNotes.map(b => renderMessage(b))}
              {approvals.map(b => <ApprovalReceipt key={b.id} message={b} />)}
              {changedFiles.length > 0 && <details className="chat-turn-files">
                <summary><Icon name="file" size={13} /><span>本轮改动 {changedFiles.length} 个文件</span></summary>
                <div className="chat-turn-files-list">{changedFiles.map(p => <button type="button" key={p} className="chat-turn-file" title={p} onClick={() => { if (canLocate) requestLocate({ kind: "file", path: p, projectId: props.projectId, rootUri: props.rootUri }); else navigator.clipboard?.writeText(p).catch(() => {}); }}>{p.split(/[\\/]/).pop()}</button>)}</div>
              </details>}
              {final && renderMessage(final, { replyActions: true })}
              {hostNotes.map(b => renderMessage(b))}
              {terminalError && renderMessage(terminalError)}
              {working && !props.subagentView && (() => {
                const runningChild = (props.subagents ?? []).find(row => row.status === "运行中" || row.status === "待确认");
                const label = runningChild
                  ? runningChild.status === "待确认"
                    ? "等待主会话审批或处理失败项…"
                    : `工作中 · 等待 ${runningChild.startedCli === "codex" ? "Codex" : runningChild.startedCli === "claude" ? "Claude" : runningChild.startedCli === "grok" ? "Grok" : "子智能体"} 子智能体返回最终核查…`
                  : "工作中…";
                return <div className="chat-msg assistant chat-working-row">
                  <div className="chat-working-inline" role="status" aria-live="polite">
                    <span className="chat-working-spin" aria-hidden="true" />
                    <span className="chat-working-inline-text">{label}</span>
                  </div>
                </div>;
              })()}
            </section>;
          })}
          {props.stepsSlot}
        </div>
        {showScrollBottom && (
          <button type="button" className="chat-scroll-bottom" onClick={scrollToBottom} aria-label="回到底部" title="回到底部">
            <Icon name="arrowDown" size={14} />
            <span>回到底部</span>
          </button>
        )}
        {!props.subagentView && <TurnNavigator items={navItems} activeId={activeTurnId} onJump={jumpToTurn} />}
        {props.columnHandles}
      </div>
      {gallery && gallery.items.length > 0 && (
        <ImageGallery
          items={gallery.items}
          index={Math.min(gallery.index, gallery.items.length - 1)}
          onIndexChange={next => setGallery(prev => (prev ? { ...prev, index: next } : prev))}
          onClose={() => setGallery(null)}
          origin={gallery.back}
          ariaLabel="图片预览"
        />
      )}
    </>
  );
}

/**
 * 思考流式单行摘要：只压缩空白，保留思考开头。
 * 单行与行尾省略由 `.chat-think-live` 的 CSS 负责（BUG-032），
 * 不在此处按字符截断，避免切在句子中间、把省略号放到开头。
 */
function summarizeThinking(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function messageTime(ts?: number): string {
  return ts != null ? new Date(ts).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" }) : "时间未知";
}

/** 失败卡只显示后端已脱敏的首行原因，不把旧 output/raw JSON 倒入主过程。 */
function briefSubagentFailure(detail?: string | null): string {
  if (!detail?.trim()) return "启动失败 · 原因未上报";
  const compact = detail.replace(/\s+/g, " ").trim();
  try {
    const parsed = JSON.parse(compact) as unknown;
    if (parsed && typeof parsed === "object") {
      const row = parsed as Record<string, unknown>;
      const reason = [row.message, row.reason, row.detail, row.error].find(value => typeof value === "string" && value.trim());
      return reason ? String(reason).replace(/\s+/g, " ").trim().slice(0, 120) : "启动失败 · 原因未上报";
    }
  } catch { /* 后端已脱敏的普通错误文本 */ }
  return compact.slice(0, 120);
}

function ApprovalReceipt({ message }: { message: UiMessage }) {
  const title = message.content || toolDisplayName(message.toolName) || "工具审批";
  return <details className="chat-approval-receipt" data-approval-receipt={message.approvalId}>
    <summary>{title} · {approvalReceiptText(message.approvalStatus ?? "ended", message.approvalRequest?.source, message.approvalFacts)}</summary>
    {message.approvalDetail && <p>{message.approvalDetail}</p>}
    {message.inputJson && <pre tabIndex={0} aria-label="原审批参数">{message.inputJson}</pre>}
  </details>;
}

const MessageRow = memo(function MessageRow(props: {
  m: UiMessage;
  liveThinking?: boolean;
  projectId?: string;
  rootUri?: string;
  officeFiles?: OfficeFileRef[];
  canLocate: boolean;
  showReplyActions?: boolean;
  onOpenAgent?: (agentId: string) => void;
  onImageOpen: (src: string, alt: string, el: HTMLElement) => void;
  /** 兼容入口：CR-127 起最终失败不再渲染重试按钮。 */
  onRetry?: () => void;
  /** 可选：用户消息的「编辑」动作。 */
  onEdit?: () => void;
  /** CR-171：用户消息的「回退到此轮」动作。 */
  onRestore?: () => void;
}) {
  const { m } = props;
  const toast = useToast();
  const errorDetailId = useId();
  const [errorDetailOpen, setErrorDetailOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const copiedTimer = useRef<number | null>(null);
  useEffect(() => () => { if (copiedTimer.current !== null) window.clearTimeout(copiedTimer.current); }, []);
  const copyMessage = async () => {
    if (!m.content.trim()) return;
    try {
      if (!navigator.clipboard?.writeText) throw new Error("clipboard unavailable");
      await navigator.clipboard.writeText(m.content);
      setCopied(true);
      if (copiedTimer.current !== null) window.clearTimeout(copiedTimer.current);
      copiedTimer.current = window.setTimeout(() => setCopied(false), 1200);
    } catch { setCopied(false); toast("复制失败", "warn"); }
  };
  if (m.role === "user") {
    return (
      <div className="chat-msg user">
        <div className="chat-bubble">
          <div className="chat-bubble-user">
          {m.refs && m.refs.length > 0 && (
            <div className="chat-refs">
              {m.refs.map(r => (
                <RefChip key={`${r.kind}-${r.objectId}`} r={r} projectId={props.projectId} rootUri={props.rootUri} canLocate={props.canLocate} toast={toast} />
              ))}
            </div>
          )}
          {m.content}
          {m.attachments?.length ? <AttachmentImages attachments={m.attachments} /> : null}
          </div>
          <div className="chat-msg-actions chat-msg-actions-user">
            <button type="button" className="chat-msg-action" onClick={() => void copyMessage()} disabled={!m.content.trim()} title={!m.content.trim() ? "没有可复制的文字" : copied ? "已复制消息" : "复制消息"} aria-label={copied ? "已复制消息" : "复制消息"}>
              <Icon name={copied ? "check" : "copy"} size={13} />
            </button>
            {props.onEdit && (
              <button type="button" className="chat-msg-action" onClick={props.onEdit} title="编辑消息" aria-label="编辑消息">
                <Icon name="edit" size={13} />
              </button>
            )}
            {props.onRestore && (
              <button type="button" className="chat-msg-action" data-testid="chat-turn-revert" onClick={props.onRestore} title="回退对话或代码到此轮之前" aria-label="回退到此轮">
                <Icon name="undo" size={13} />
              </button>
            )}
          </div>
          <div className="chat-msg-name chat-msg-time">{m.sourceLabel || messageTime(m.createdAt)}</div>
        </div>
      </div>
    );
  }
  if (m.role === "assistant") {
    const hasThinking = !!m.thinking?.trim();
    const liveThinking = props.liveThinking ?? Boolean(m.streaming && !m.content);
    const empty = !m.content && !hasThinking;
    return (
      <div className="chat-msg assistant">
        <div className="chat-bubble">
        <div className="chat-card">
          {hasThinking && (
            <details className="chat-thinking-block">
              <summary><ProcessIcon kind="thinking" /><span>{liveThinking ? "思考中" : "思考"}</span>{liveThinking && hasThinking && <span className="chat-think-live" title={m.thinking ?? undefined}>{summarizeThinking(m.thinking ?? "")}</span>}{m.thinkingMs != null && Number.isFinite(m.thinkingMs) && m.thinkingMs >= 0 && <span className="chat-think-duration">持续 {formatMessageDuration(m.thinkingMs)}</span>}<Icon className="chat-thinking-chevron" name="chevronRight" size={13} /></summary>
              <div className="chat-thinking-content">{m.thinking}</div>
            </details>
          )}
          {empty ? (
            m.streaming ? (
              <span className="chat-typing">
                <i />
                <i />
                <i />
              </span>
            ) : null
          ) : (
            <Md
              text={m.content}
              streaming={m.streaming}
              projectId={props.projectId}
              rootUri={props.rootUri}
              officeFiles={props.officeFiles}
              canLocate={props.canLocate}
              onImageOpen={props.onImageOpen}
            />
          )}
          {props.showReplyActions === true && !m.streaming && !!m.content && (
            <div className="chat-msg-actions">
              <button type="button" className="chat-msg-action" onClick={copyMessage} title="复制这条回复的正文">
                <Icon name={copied ? "check" : "copy"} size={13} />
                <span>{copied ? "已复制" : "复制"}</span>
              </button>
            </div>
          )}
        </div>
        </div>
      </div>
    );
  }
  if (m.role === "subagent") {
    const agent = presentAgent(m.sourceLabel);
    const identity = presentSubagentIdentity(m.actualCli, m.requestedCli);
    const state = m.sourceLabel || agent.status;
    const tone = m.isError || state.includes("失败") ? "failed" : state === "已完成" || state === "成功" ? "done" : state === "已停止" ? "stopped" : state === "等待审批" || state === "待确认" ? "approval" : "running";
    const canOpen = !!m.producerId && !!props.onOpenAgent && !["启动失败", "未派发", "派发中", "派发已取消"].includes(state);
    const activity = subagentActivitySummary({ activity: m.activity, stateLabel: state, status: state, hasRuntime: canOpen });
    const capabilities = subagentCapabilitiesSummary(m.capabilitiesSnapshot);
    const snapshot = m.capabilitiesSnapshot;
    const skillCount = snapshot?.skills?.injected?.length;
    const inlineCount = snapshot?.skills?.inlined?.length;
    const mcpCount = snapshot?.mcps?.injected?.length;
    const capabilityTags = snapshot ? [
      inlineCount ? `${inlineCount} Skill` : skillCount != null ? `${skillCount} Skill` : null,
      mcpCount != null ? `${mcpCount} MCP` : null,
      snapshot.tools?.readonlyPruned && snapshot.tools?.enabledCount != null
        ? `只读裁剪 ${snapshot.tools.enabledCount} 工具`
        : snapshot.search?.worktree ? `搜索 Worktree${snapshot.search.extraDirCount ? `+${snapshot.search.extraDirCount}` : ""}`
        : snapshot.tools?.enabledCount != null ? `${snapshot.tools.readonlyPruned ? "只读裁剪" : "工作台"} ${snapshot.tools.enabledCount} 工具` : null,
    ].filter((value): value is string => value !== null) : ["能力未上报"];
    const cliBadge = identity.displayCli === "codex" ? "CX" : identity.displayCli === "claude" ? "CL" : identity.displayCli === "grok" ? "GK" : null;
    const cliNode = <span className={`chat-subagent-rail-node${identity.displayCli ? "" : " is-unknown"}`} data-display-cli={identity.displayCli ?? undefined} data-actual-cli={identity.actualCli ?? undefined} title={identity.description}>
      {cliBadge ? <span className={`chat-cli-mark is-${identity.displayCli}`}>{cliBadge}</span> : <ProcessIconGlyph kind="agent" />}
    </span>;
    const card = (
      <>
        <div className="chat-subagent-card-head">
          <span className="chat-subagent-cli" title={identity.description}>{identity.displayCli || "CLI"}</span>
          <span className="chat-subagent-task" title={m.producerTask || "任务名称未提供"}>{m.producerTask || "任务名称未提供"}</span>
          <span className={`chat-subagent-state tone-${tone}`}>{state === "成功" ? "已完成" : state}</span>
          {canOpen && <span className="chat-subagent-open-label">详情 <Icon name="chevronRight" size={12} /></span>}
        </div>
        <div className="chat-subagent-activity" title={activity}><span className={`chat-subagent-activity-dot ${tone}`} aria-hidden /><span>{activity}</span></div>
        <div className="chat-subagent-meta">
          <span className="chat-subagent-capabilities" title={capabilities}>{capabilityTags.map(tag => <span className="chat-subagent-capability-chip" key={tag}>{tag}</span>)}</span>
          <span className="chat-subagent-metrics">{[m.agentDuration || "耗时未上报", m.agentTokens ? `${m.agentTokens} tok` : "tokens未上报"].join(" · ")}</span>
        </div>
        {!canOpen && <div className="chat-subagent-unavailable">{state.includes("失败") ? "记录不可用 · 原地保留脱敏原因" : "记录不可用 · 无可用详情运行态"}</div>}
        {!canOpen && state.includes("失败") && <div className="chat-subagent-failure-reason">{briefSubagentFailure(m.errorDetail)}</div>}
      </>
    );
    return (
      <div className="chat-msg subagent chat-subagent-row">
        {cliNode}
        {canOpen
          ? <button type="button" className={`chat-subagent-link-card is-${tone}`} data-testid="chat-subagent-link-card" data-agent-id={m.producerId ?? undefined} data-agent-generation={m.agentGeneration ?? undefined} data-parent-tool-id={m.parentToolCallId ?? undefined} title="进入子智能体只读详情" aria-label={`查看子智能体 ${m.producerTask || m.producerId} 的只读详情`} onClick={() => props.onOpenAgent?.(m.producerId!)}>{card}</button>
          : <div className="chat-subagent-link-card is-unavailable" data-testid="chat-subagent-unavailable" data-agent-id={m.producerId ?? undefined}>{card}</div>}
      </div>
    );
  }
  if (m.role === "error") {
    const error = presentTerminalError(m);
    const meta = [
      error.http ? ["HTTP", error.http] : null,
      error.errorType ? ["错误", error.errorType] : null,
      error.requestPath ? ["请求", error.requestPath] : null,
      error.requestId ? ["request id", error.requestId] : null,
    ].filter((item): item is string[] => item !== null);
    return (
      <div className="chat-msg">
        <div className="chat-error-strip" role="alert" aria-label={error.title}>
          <div className="chat-error-strip-head">
            <span className="chat-error-strip-icon" aria-hidden>!</span>
            <div className="chat-error-strip-main">
              <span className="chat-error-strip-title">{error.title}</span>
              <span className="chat-error-strip-desc">{error.summary}</span>
            </div>
            <button
              type="button"
              className="chat-error-strip-toggle"
              aria-expanded={errorDetailOpen}
              aria-controls={errorDetailId}
              aria-label={errorDetailOpen ? "收起错误详情" : "查看错误详情"}
              title={errorDetailOpen ? "收起错误详情" : "查看错误详情"}
              onClick={() => setErrorDetailOpen(open => !open)}
            >
              <span aria-hidden>&gt;</span>
            </button>
          </div>
          <div className="chat-error-strip-detail" id={errorDetailId} hidden={!errorDetailOpen}>
            {meta.length > 0 && (
              <div className="chat-error-strip-meta">
                {meta.map(([label, value]) => <span key={label}><b>{label}</b> {value}</span>)}
              </div>
            )}
            <pre aria-label="原始错误信息">{error.detail}</pre>
          </div>
        </div>
      </div>
    );
  }
  // CR-102：流式重连提示（SC-102-01/02/04）——无色块一行摘要，完整原始错误默认折叠。
  // 进行中不提供「立即重试」：内核重连发生在子进程流内部，手动重启等价打断重发（LLD-CR102 §4）。
  if (m.role === "system" && (m.kind === "retrying" || m.kind === "recovered")) {
    const recovered = m.kind === "recovered";
    const attempt = m.retryAttempt ?? null;
    const max = m.retryMax ?? null;
    const count = attempt != null && max != null ? `${attempt}/${max}` : null;
    return (
      <div className="chat-msg">
        <details className="chat-retry-line">
          <summary>
            <span className={`chat-retry-glyph${recovered ? " ok" : ""}`} aria-hidden>{recovered ? "✓" : "⟳"}</span>
            <span className="chat-retry-text">
              {recovered
                ? <>途中上游中断，{attempt != null ? `已自动重试 ${attempt} 次后` : "已自动重试后"}恢复</>
                : <>正在重试{count ? <b className="chat-retry-count">{count}</b> : null} · {m.content}</>}
            </span>
            <span className="chat-retry-toggle">详情</span>
          </summary>
          <div className="chat-retry-detail">
            <pre>{m.retryDetail || m.content}</pre>
            <button
              type="button"
              className="chat-retry-copy"
              onClick={(e) => {
                const btn = e.currentTarget;
                navigator.clipboard?.writeText(m.retryDetail || m.content).then(
                  () => { btn.textContent = "已复制"; setTimeout(() => { btn.textContent = "复制错误详情"; }, 1500); },
                  () => { btn.textContent = "复制失败"; setTimeout(() => { btn.textContent = "复制错误详情"; }, 1500); },
                );
              }}
            >复制错误详情</button>
          </div>
        </details>
      </div>
    );
  }
  if (m.role === "system" && m.kind === "platform-turn-interrupted") {
    return (
      <div className="chat-msg">
        <div className="chat-breakpoint platform-turn-interrupted" role="note" aria-label="上一轮中断">
          <span className="chat-breakpoint-ico" aria-hidden>!</span>
          <div className="chat-breakpoint-main">
            <div className="chat-breakpoint-title">
              上一轮已中断
              <span className="chat-breakpoint-tag pending">未完成</span>
            </div>
            <div className="chat-breakpoint-reason">{m.content}</div>
          </div>
        </div>
      </div>
    );
  }
  // CR-037 SR-01：上下文断点卡（role=system 的 context-breakpoint 消息，跨重启可见）。
  // 文案区分「上下文已重建 / 原线程不可续接」，与设计稿 chat-resume-design 一致。
  if (m.role === "system" && m.kind === "context-breakpoint") {
    const rebuilt = m.content.includes("上下文已重建");
    return (
      <div className="chat-msg">
        <div className={`chat-breakpoint ${rebuilt ? "ok" : "dead"}`} role="note" aria-label="上下文断点">
          <span className="chat-breakpoint-ico" aria-hidden>{rebuilt ? "↻" : "!"}</span>
          <div className="chat-breakpoint-main">
            <div className="chat-breakpoint-title">
              {rebuilt ? "上下文已重建" : "原线程不可续接"}
              <span className={`chat-breakpoint-tag ${rebuilt ? "good" : "bad"}`}>{rebuilt ? "fresh" : "blocked"}</span>
            </div>
            <div className="chat-breakpoint-reason">{m.content}</div>
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className="chat-msg">
      <div className="chat-sysline">{m.content}</div>
    </div>
  );
});

/** 引用 chip：可定位（项目上下文）时点击打开对应内容（AC-09 / CR-043） */
function RefChip(props: { projectId?: string; rootUri?: string; r: ContextRef; canLocate: boolean; toast: (msg: string, t?: ToastKind) => void }) {
  const { r } = props;
  const onClick = () => {
    if (!props.canLocate) {
      navigator.clipboard?.writeText(r.display).catch(() => {});
      props.toast("当前会话未绑定项目上下文，已复制引用标识", "warn");
      return;
    }
    if (r.kind === "file") {
      if (r.objectId.startsWith("office:") && props.projectId) {
        requestLocate({ kind: "office-file", projectId: props.projectId!, fileId: r.objectId.slice("office:".length) });
      } else {
        requestLocate({ kind: "file", path: r.objectId, projectId: props.projectId, rootUri: props.rootUri });
      }
      return;
    }
    if (r.kind === "requirement") {
      requestLocate({ kind: "requirement", entityId: r.objectId });
      return;
    }
    if (r.kind === "knowledge" && r.libraryId) {
      requestLocate({ kind: "knowledge", libraryId: r.libraryId, noteId: r.objectId });
    }
  };
  const clickable = ["file", "requirement", "knowledge"].includes(r.kind);
  return (
    <button
      type="button"
      className={`chat-chip ${clickable ? "chat-chip-link" : ""}`}
      onClick={onClick}
      title={clickable ? "点击在左侧定位" : undefined}
    >
      <span className="ellipsis">{r.display}</span>
    </button>
  );
}
