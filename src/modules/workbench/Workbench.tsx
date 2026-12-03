import { Icon } from "@/components/icons";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BrowserPane } from "@/modules/browser/BrowserPane";
import {listen} from "@tauri-apps/api/event";
import type * as api from "@/api";
import type { ChatController } from "@/modules/chat/ChatPanel";
import { SessionHistoryList } from "@/modules/chat/SessionList";
import { ResizeHandle, usePaneWidth } from "@/components/pane-resize";
import { onLocate } from "@/modules/locate";
import type { LocateDetail } from "@/modules/locate";
import { clearPanelGuard, markPanelClosedByUser, onPanelRequest } from "@/modules/chat/panelRequest";
import type { PanelRequest } from "@/modules/chat/panelRequest";
import { AuxPreview } from "./AuxPreview";
import "./workbench.css";

/**
 * CR-054 / STORY-071・072：会话中心工作台。
 *
 * 结构：左历史会话 / 中当前会话 / 右只读辅助栏（默认关闭）。
 * 关键约束：
 * - 会话按项目唯一：ProjectWindow持有唯一ChatPanel；本组件仅提供布局槽并读公共ChatController，
 *   不建第二份会话数据，也不挂第二个实例（否则会双订阅 chat:event）；
 * - 切页签不新建、不中断：组件随项目窗口 hidden 保留挂载；
 * - 右栏只读：不写文件、不扩授权，只呈现预览与“在对应页签打开”的回退。
 */

export type AuxTargetKind = "file" | "requirement" | "knowledge" | "office-file" | "browser";

export interface AuxTarget {
  kind: AuxTargetKind;
  key: string;
  title: string;
  path?: string;
  line?: number;
}

interface WorkbenchProps {
  project: api.Project;
  active: boolean;
  /** 右栏状态按项目记忆；父级持有，切换页签后仍保留。 */
  aux: WorkbenchAuxState;
  onAuxChange: (next: WorkbenchAuxState) => void;
  /** 在对应页签打开（显式回退）。 */
  onOpenInTab: (target: AuxTarget) => void;
  /** FEAT-021：ProjectWindow唯一会话的列表快照，不建立本地会话状态。 */
  controller?: ChatController | null;
  chatSlotRef?: (slot: HTMLDivElement | null) => void;
}

export interface WorkbenchAuxState {
  open: boolean;
  tabs: AuxTarget[];
  active: string | null;
  /** AI 请求来源条；用于告知用户“是 AI 请求打开的”。 */
  requestedByAi: boolean;
}

export const emptyAuxState = (): WorkbenchAuxState => ({ open: false, tabs: [], active: null, requestedByAi: false });

export function Workbench({ project, active, aux, onAuxChange, onOpenInTab, controller = null, chatSlotRef }: WorkbenchProps) {
  const shellRef = useRef<HTMLDivElement | null>(null);
  const [expanded,setExpanded]=useState(false);
  const [browserControl,setBrowserControl]=useState<HTMLDivElement|null>(null);
  const browserMode=aux.tabs.find(t=>t.key===aux.active)?.kind==="browser";

  const hist = usePaneWidth(`project:${project.id}`, "wb-hist", { default: 288, min: 220, max: 420, side: "left", containerRef: shellRef, minCenter: 360, disabled: !active });
  const side = usePaneWidth(`project:${project.id}`, "wb-aux", { default: 360, min: 280, max: 520, side: "right", containerRef: shellRef, minCenter: 360, disabled: !active || !aux.open });
  const browserWidth=usePaneWidth(`project:${project.id}`,"wb-browser",{default:720,min:400,max:1000,side:"right",containerRef:shellRef,reserve:expanded?0:hist.effective,minCenter:expanded?240:360,disabled:!active||!aux.open||!browserMode});
  const toolWidth=browserMode?browserWidth:side;

  const pushAux = useCallback((targets: AuxTarget[], requestedByAi = false) => {
    const merged = [...aux.tabs];
    for (const target of targets) if (!merged.some(t => t.key === target.key)) merged.push(target);
    const activeKey = targets[targets.length - 1]?.key ?? aux.active ?? merged[merged.length - 1]?.key ?? null;
    onAuxChange({ open: true, tabs: merged, active: activeKey, requestedByAi });
    clearPanelGuard(project.id);
  }, [aux.active, aux.tabs, onAuxChange, project.id]);

  const closeAux = useCallback(() => {
    markPanelClosedByUser(project.id, null);
    onAuxChange({ ...aux, open: false, requestedByAi: false });
    if(controller?.currentId)void import("@/api").then(api=>api.invoke("browser_command",{sessionId:controller.currentId,command:{action:"hide_panel"}})).catch(()=>{});
  }, [aux, onAuxChange, project.id,controller?.currentId]);

  /* CR-054：定位分流。工作台内点击链接一律进右栏，不跳页签；其他页签保持原行为。 */
  useEffect(() => {
    if (!active) return;
    return onLocate((detail: LocateDetail) => {
      const targets = locateToTargets(detail, project);
      if (targets.length) pushAux(targets, false);
    });
  }, [active, project, pushAux]);

  /* CR-054：AI 请求开栏。 */
  useEffect(() => {
    return onPanelRequest((projectId, req: PanelRequest) => {
      if (projectId !== project.id) return;
      const target = panelRequestToTarget(req, project);
      pushAux(target ? [target] : [], true);
    });
  }, [project, pushAux]);

  const auxVisible = aux.open && aux.tabs.length > 0;
  const activeTarget = useMemo(() => aux.tabs.find(t => t.key === aux.active) ?? aux.tabs[aux.tabs.length - 1] ?? null, [aux.active, aux.tabs]);
  const browserSelected=activeTarget?.kind==="browser";
  const openBrowser=useCallback(()=>pushAux([{kind:"browser",key:"browser",title:"浏览器"}]),[pushAux]);
  // CR-122：头部入口控制当前辅助栏；恢复已有目标，不把文件预览强制切成浏览器。
  const toggleAux = useCallback(() => {
    if (auxVisible) {
      closeAux();
    } else if (aux.tabs.length > 0) {
      onAuxChange({ ...aux, open: true, requestedByAi: false });
      clearPanelGuard(project.id);
    } else {
      openBrowser();
    }
  }, [aux, auxVisible, closeAux, onAuxChange, openBrowser, project.id]);
  useEffect(()=>{let disposed=false;const listener=listen<{sessionId:string}>("browser:open",event=>{if(!disposed&&active&&event.payload.sessionId===controller?.currentId)openBrowser()});return()=>{disposed=true;void listener.then(stop=>stop())}},[active,controller?.currentId,openBrowser]);

  return (
    <div className="wb-shell" ref={shellRef} data-project={project.id}>
      {/* 左：会话历史（复用 AI 侧栏同一列表组件与样式） */}
      <aside {...hist.paneProps} className={`wb-hist ${hist.paneProps.className}`} style={hist.style} aria-label="会话历史">
        {controller
          ? <SessionHistoryList
            items={controller.sessions}
            currentId={controller.currentId}
            runningIds={controller.runningIds}
            total={controller.total}
            hasMore={controller.hasMore}
            loading={controller.loading}
            error={controller.error}
            keyword={controller.keyword}
            onSwitch={controller.openSession}
            onNew={controller.newSession}
            onLoadMore={controller.loadMore}
            onSearch={controller.search}
            onShowAll={controller.showAll}
            onRetry={controller.retry}
            onDelete={controller.remove}
            onCopyId={controller.copyId}
            onFork={controller.fork}
            onPin={controller.pin}
            onRename={controller.rename}
            pinned={null}
          />
          : <div className="wb-hist-loading" role="status" aria-live="polite">加载会话…</div>}
        <ResizeHandle pane={hist} label="会话历史" />
      </aside>

      {/* 中：当前会话。全项目唯一的 ChatPanel 实例。 */}
      <section className="wb-conv" aria-label="当前会话">
        <button type="button" className="chat-iconbtn wb-open-tools" title={auxVisible ? "关闭侧边栏" : "打开侧边栏"} aria-label={auxVisible ? "关闭侧边栏" : "打开侧边栏"} aria-expanded={auxVisible} aria-controls={`workbench-aux-${project.id}`} onClick={toggleAux}>
          <Icon name="panelRight" size={16} />
        </button>
        <div ref={chatSlotRef} className="project-chat-slot" data-project-chat-slot="workbench" />
      </section>

      {/* 右：只读辅助栏 */}
      {aux.tabs.length > 0 && (
        <>
          {auxVisible && <ResizeHandle pane={toolWidth} label="辅助栏" />}
          <aside {...toolWidth.paneProps} id={`workbench-aux-${project.id}`} hidden={!auxVisible} className={`wb-aux ${toolWidth.paneProps.className} ${browserSelected?"wb-browser-aux":""} ${expanded?"wb-expanded":""}`} style={auxVisible?toolWidth.style:{display:"none"}} aria-label="辅助栏">
            <div className="wb-aux-head">
              {!browserSelected&&<><b>工具</b><span className="tag">只读</span></>}
              <div ref={setBrowserControl} className="browser-control-slot" hidden={!browserSelected}/>
              {!browserSelected&&<span className="spacer" />}
              {browserSelected&&<button className="browser-icon" title={expanded?"还原浏览器":"扩大浏览器"} aria-label={expanded?"还原浏览器":"扩大浏览器"} onClick={()=>{setExpanded(!expanded);browserWidth.setWidth(expanded?720:1000)}}><Icon name={expanded?"restore":"maximize"} size={16}/></button>}
              <button className={browserSelected?"browser-icon":"chat-iconbtn"} title="关闭辅助栏" aria-label="关闭辅助栏" onClick={closeAux}><Icon name="x" size={14} /></button>
            </div>
            {aux.requestedByAi && (
              <div className="wb-aux-req" role="status">
                <Icon name="sparkles" size={12} />
                <span>AI 请求打开该面板</span>
                <button className="chat-iconbtn" title="收起" aria-label="收起 AI 请求提示" onClick={() => onAuxChange({ ...aux, requestedByAi: false })}><Icon name="x" size={12} /></button>
              </div>
            )}
            <div className="wb-aux-tabs" role="tablist" hidden={aux.tabs.every(t=>t.kind==="browser")}>
              {aux.tabs.map(t => (
                <button key={t.key} role="tab" aria-selected={t.key === activeTarget?.key} className="wb-aux-tab" onClick={() => onAuxChange({ ...aux, active: t.key })}>
                  <span className="ellipsis">{t.title}</span>
                  <span
                    className="wb-aux-x"
                    role="button"
                    aria-label={`关闭 ${t.title}`}
                    onClick={e => {
                      e.stopPropagation();
                      const tabs = aux.tabs.filter(x => x.key !== t.key);
                      onAuxChange({ ...aux, tabs, active: tabs[tabs.length - 1]?.key ?? null, open: tabs.length > 0 });
                    }}
                  >✕</span>
                </button>
              ))}
            </div>
            <div className={browserSelected?"wb-browser-body":"wb-aux-body"}>
              {aux.tabs.some(t=>t.kind==="browser")&&<div style={{display:browserSelected?"flex":"none",flex:1,minHeight:0,flexDirection:"column"}}><BrowserPane sessionId={controller?.currentId??null} visible={active&&auxVisible&&browserSelected} controlSlot={browserControl}/></div>}
              {!browserSelected&&(activeTarget ? <AuxPreview target={activeTarget} project={project} /> : <div className="wb-aux-empty">没有打开的目标</div>)}
            </div>
            {!browserSelected&&<div className="wb-aux-foot">
              <button className="btn sm" disabled={!activeTarget} onClick={() => activeTarget && onOpenInTab(activeTarget)}>
                <Icon name="external" size={12} /> {openInLabel(activeTarget, project)}
              </button>
              <span className="spacer" />
              <span className="tag">{project.kind === "work" ? "办公预览" : "代码预览"}</span>
            </div>}
          </aside>
        </>
      )}
    </div>
  );
}

function openInLabel(target: AuxTarget | null, project: api.Project): string {
  if (!target) return "在对应页签打开";
  if (target.kind === "requirement") return "在需求中打开";
  if (target.kind === "knowledge" || target.kind === "office-file") return "在文档中打开";
  return "在编码中打开";
}

/** 定位事件 → 右栏目标。只转换当前项目的目标，不读未授权内容。 */
function locateToTargets(detail: LocateDetail, project: api.Project): AuxTarget[] {
  if (detail.kind === "file") {
    if (detail.projectId && detail.projectId !== project.id) return [];
    if (detail.rootUri && project.rootUri && detail.rootUri !== project.rootUri) return [];
    if (!detail.projectId && !detail.rootUri) return [];
    return [{ kind: "file", key: `file:${detail.path}`, title: detail.path.split("/").pop() ?? detail.path, path: detail.path, line: detail.line }];
  }
  if (detail.kind === "requirement") {
    if (detail.projectId && detail.projectId !== project.id) return [];
    if (project.kind !== "code") return [];
    return [{ kind: "requirement", key: `req:${detail.entityId}`, title: detail.entityId }];
  }
  if (detail.kind === "knowledge") {
    if (detail.projectId && detail.projectId !== project.id) return [];
    return [{ kind: "knowledge", key: `kb:${detail.libraryId}:${detail.noteId}`, title: detail.noteId }];
  }
  if (detail.kind !== "office-file" || detail.projectId !== project.id) return [];
  return [{ kind: "office-file", key: `office:${detail.fileId}`, title: detail.fileId }];
}

/** AI 请求 → 右栏目标。ui-preview / browser 无具体目标，打开空态面板由用户判断。 */
function panelRequestToTarget(req: PanelRequest, project: api.Project): AuxTarget | null {
  if(req.kind==="browser")return{kind:"browser",key:"browser",title:"浏览器"};
  if (!req.key) return null;
  const kindMap: Record<string, AuxTargetKind> = {
    file: "file", requirement: "requirement", knowledge: "knowledge", "office-file": "office-file",
  };
  const kind = kindMap[req.kind];
  if (!kind) return null;
  const isOffice = req.kind === "office-file";
  if (isOffice && project.kind !== "work") return null;
  if (req.kind === "requirement" && project.kind !== "code") return null;
  return { kind, key: `${kind === "office-file" ? "office" : kind === "requirement" ? "req" : kind}:${req.key}`, title: req.key };
}

