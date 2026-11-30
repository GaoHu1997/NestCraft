import { forwardRef, useImperativeHandle, useEffect, useRef, useState } from 'react';
import * as perf from '@/api/knowledge-performance';
import type { KnowledgeIndexPublication, KnowledgeIndexTask } from '@/api/knowledge-performance';
import './knowledge-cr111-update-grant.css';
const tasks = new Map<string, KnowledgeIndexTask>();
const terminal = new Set(['completed', 'cancelled', 'failed', 'interrupted']);
const labels: Record<KnowledgeIndexTask['phase'], string> = { queued: '排队中', discovering: '扫描原件中', hashing: '校验原件中', parsing: '更新全文索引中', building: '更新全文索引中', links: '解析文档链接中', entities: '抽取实体与关系中', validating: '校验共同版本中', publishing: '发布共同版本中', completed: '更新完成', cancelling: '正在取消', cancelled: '本轮更新已取消', failed: '更新失败', interrupted: '本轮更新已中断' };
const message = (error: unknown) => error instanceof Error ? error.message : String(error);
const isJointPublication = (value: KnowledgeIndexTask | null) => !!(value?.phase === 'completed' && value.coordinated && value.coverage === 'metadata_and_text' && value.snapshotEpoch);
export interface KnowledgeIndexStatusSummary { libraryId: string; label: string }
interface IndexStatusProps {
  libraryId: string;
  visible: boolean;
  disabled: boolean;
  onPublished: () => void;
  onViewGraph?: () => void;
  onStatusChange?: (status: KnowledgeIndexStatusSummary | null) => void;
}
export const KnowledgeIndexStatus = forwardRef<{start:()=>void}, IndexStatusProps>(function KnowledgeIndexStatus({ libraryId, visible, disabled, onPublished, onViewGraph, onStatusChange }, ref) {
  const [taskState, setTask] = useState<KnowledgeIndexTask | null>(() => tasks.get(libraryId) ?? null), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const task = taskState?.libraryId === libraryId ? taskState : null;
  const [publicationRead, setPublicationRead] = useState<{ libraryId: string; value: KnowledgeIndexPublication | null } | null>(null);
  const publicationRequest = useRef(0);
  const live = useRef(true), current = useRef(task), published = useRef<string | null>(null), callback = useRef(onPublished); callback.current = onPublished;
  const library = useRef(libraryId); library.current = libraryId;
  const accept = (value: KnowledgeIndexTask) => {
    if (library.current !== libraryId) return;
    if (value.libraryId !== libraryId || value.kind !== 'index') throw new Error('索引任务身份不一致');
    tasks.set(libraryId, value); current.current = value;
    if (isJointPublication(value) && live.current && value.snapshotEpoch && value.linkCount !== null) {
      publicationRequest.current += 1;
      setPublicationRead({libraryId,value:{libraryId,snapshotEpoch:value.snapshotEpoch,processedFiles:value.processedFiles,linkCount:value.linkCount}});
    }
    if (live.current) setTask(value);
    if (value.phase === 'completed' && value.coverage === 'metadata_and_text' && value.snapshotEpoch && published.current !== value.id) { published.current = value.id; if (live.current) callback.current(); }
  };
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  useEffect(() => { const cached = tasks.get(libraryId) ?? null; current.current = cached; setTask(cached); setBusy(false); setError(''); published.current = null; }, [libraryId]);
  useEffect(() => {
    if (!visible || disabled) return;
    let alive = true;
    const request = ++publicationRequest.current;
    void perf.getIndexPublication(libraryId).then(value => {
      if (alive && live.current && library.current === libraryId && publicationRequest.current === request && (!value || value.libraryId === libraryId)) setPublicationRead({libraryId,value});
    }).catch(() => {
      if (alive && live.current && library.current === libraryId && publicationRequest.current === request) setPublicationRead(null);
    });
    return () => { alive = false; };
  }, [libraryId,visible,disabled]);
  useEffect(() => {
    if (!visible || !task || terminal.has(task.phase)) return;
    let alive = true; let timer: ReturnType<typeof setTimeout>;
    const taskId = task.id;
    const poll = async () => {
      try {
        const result = await perf.getIndexTask(libraryId, taskId);
        if (!alive || !live.current || current.current?.id !== taskId) return;
        if (result.id !== taskId) throw new Error('索引状态返回其它任务');
        accept(result); setError('');
        if (terminal.has(result.phase)) return;
      } catch (failure) { if (alive && live.current) setError('状态读取失败：' + message(failure)); }
      if (alive) timer = setTimeout(poll, 750);
    };
    void poll();
    return () => { alive = false; clearTimeout(timer); };
  }, [libraryId, visible, task?.id, task ? terminal.has(task.phase) : true]);
  const start = async () => {
    if (busy || disabled || (current.current&&!terminal.has(current.current.phase))) return;
    setBusy(true); setError('');
    try { accept(await perf.startIndex(libraryId, crypto.randomUUID())); }
    catch (failure) { if (live.current) setError('索引任务启动失败：' + message(failure)); }
    finally { if (live.current) setBusy(false); }
  };
  const cancel = async () => {
    if (!task || busy) return;
    const taskId = task.id; setBusy(true); setError('');
    try { const result = await perf.cancelIndexTask(libraryId, taskId); if (current.current?.id === taskId && result.id === taskId) accept(result); }
    catch (failure) { if (live.current) setError('取消请求未确认：' + message(failure)); }
    finally { if (live.current) setBusy(false); }
  };
  useImperativeHandle(ref,()=>({start:()=>{void start();}}));
  const active = !!task && !terminal.has(task.phase);
  const publishedTogether = isJointPublication(task);
  const confirmedPublication = publicationRead?.libraryId === libraryId && !disabled ? publicationRead : null;
  const displayPublication = confirmedPublication?.value ?? null;
  const summaryLabel = !visible || disabled ? null
    : task?.coordinated && active ? '更新中'
    : publishedTogether ? '已同步'
    : task?.coordinated && task.phase === 'cancelled' ? '已取消'
    : task?.coordinated && (task.phase === 'failed' || task.phase === 'interrupted') ? '需重试'
    : displayPublication ? '已就绪'
    : confirmedPublication ? '尚未更新'
    : null;
  useEffect(() => {
    onStatusChange?.(summaryLabel ? {libraryId,label:summaryLabel} : null);
  }, [libraryId,onStatusChange,summaryLabel]);
  const stages = ['扫描原件', '更新全文索引', '解析文档链接', '抽取实体与关系', '校验并发布'];
  const progressPhase = task && (terminal.has(task.phase) || task.phase === 'cancelling') ? task.lastPhase : task?.phase;
  const stage = !task ? -1 : progressPhase === 'links' ? 2 : progressPhase === 'entities' ? 3 : ['validating', 'publishing', 'completed'].includes(progressPhase ?? '') ? 4 : ['hashing', 'parsing', 'building'].includes(progressPhase ?? '') ? 1 : 0;
  const stopped = !!task && ['failed', 'interrupted', 'cancelled'].includes(task.phase);
  return <div className="kp-task-panel" aria-label="知识库更新任务">
    <p className="kw-tool-lead">一次更新，同步全文搜索、文档引用、实体与关系图谱。</p>
    <div className="kw-index-stats"><div><b>{displayPublication?.processedFiles ?? '—'}</b><span>已发布文档</span></div><div><b>{displayPublication?.linkCount ?? '—'}</b><span>文档引用</span></div><div><b>{displayPublication?.snapshotEpoch ? `v${displayPublication.snapshotEpoch}` : '—'}</b><span>共同发布版本</span></div></div>
    <div className="kw-tool-info-card"><h2>当前更新</h2>
    <p className="kw-update-status" role="status" title={task ? `已处理 ${task.processedFiles} 个文件 · ${task.processedBytes} 字节` : undefined}>{task ? labels[task.phase] : displayPublication ? '已就绪' : confirmedPublication ? '尚未更新' : '尚未确认共同发布版本'}
      {task?.cancelRequested && task.phase !== 'cancelling' && active && ' · 已请求取消'}
      {publishedTogether && <span className="kw-update-detail"> · 全文、文档引用与实体关系已共同发布 v{task?.snapshotEpoch}</span>}
      {task?.phase === 'completed' && !publishedTogether && <span className="kw-update-detail"> · {task.snapshotEpoch ? `历史任务仅发布全文 v${task.snapshotEpoch}，没有共同发布版` : '未确认有效共同版本发布'}</span>}
      {stopped && <span className="kw-update-detail"> · 本轮未发布。{displayPublication && '上一有效版本保持。'}{task?.error}</span>}
    </p>
    <ol className="kw-update-stages" aria-label="知识库更新阶段">{stages.map((label, i) => <li key={label} data-state={publishedTogether || (active || stopped) && i < stage ? 'completed' : stopped && i === stage ? 'failed' : active && i === stage ? 'active' : 'pending'}><b>{label}</b><small>{publishedTogether || (active || stopped) && i < stage ? '完成' : stopped && i === stage ? task?.phase === 'failed' ? '未完成' : '已停止' : active && i === stage ? '进行中' : '等待'}</small></li>)}</ol>
    {error && <p className="kw-error-text" role="alert">{error}</p>}
    <div className="kw-cr111-actions">
      <button className="btn sm primary" disabled={disabled || busy || active} onClick={() => void start()}>{busy && !active ? '请求中…' : task?.phase === 'failed' ? '重试更新' : '更新知识库'}</button>
      <button className="btn sm" disabled={!active || busy || !!task?.cancelRequested} onClick={() => void cancel()}>取消更新</button>
      <button className="btn sm" disabled={!onViewGraph} onClick={onViewGraph}>查看知识图谱</button>
    </div>
    </div>
    <p className="kw-update-note">{displayPublication ? '更新期间继续使用上一有效版本；失败或取消不发布半成品。' : '尚未确认共同发布版本；若已有全文版本，可继续检索。'} 向量模型用于相似检索；实体抽取另需具备该能力的模型，配置与用量授权明确后才执行。不支持解析的格式仅保存元信息。</p>
  </div>;
});
