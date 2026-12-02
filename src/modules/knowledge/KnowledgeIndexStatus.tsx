import { forwardRef, useImperativeHandle, useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import * as perf from '@/api/knowledge-performance';
import type { KnowledgeAutoStatus, KnowledgeIndexPublication } from '@/api/knowledge-performance';
import './knowledge-cr111-update-grant.css';

const phaseLabels: Record<string, string> = {
  idle: '等待自动同步',
  queued: '已排队，等待自动同步',
  running: '正在自动同步',
  discovering: '扫描原件中',
  hashing: '校验原件中',
  parsing: '更新全文索引中',
  building: '更新全文索引中',
  links: '解析文档链接中',
  entities: '构建实体与关系中',
  validating: '校验共同版本中',
  publishing: '发布共同版本中',
  completed: '自动同步完成',
  ready: '已同步',
  failed: '本轮失败，等待自动重试',
};
const message = (error: unknown) => error instanceof Error ? error.message : String(error);
const activeState = (state?: KnowledgeAutoStatus['state']) => state === 'queued' || state === 'running';
const modelStateLabel = (state?: KnowledgeAutoStatus['modelState']) => ({ local: '未启用模型增强（本地结构图可用）', ready: '模型增强已完成', paused: '模型增强已暂停', unavailable: '模型增强不可用', retrying: '模型暂时不可用，等待自动重试' }[state ?? 'local'] ?? '本地图谱可用');

export interface KnowledgeIndexStatusSummary { libraryId: string; label: string }
interface IndexStatusProps {
  libraryId: string;
  visible: boolean;
  disabled: boolean;
  onPublished: () => void;
  onViewGraph?: () => void;
  onStatusChange?: (status: KnowledgeIndexStatusSummary | null) => void;
}

/** CR-126: the owner-facing view of the unattended synchronization state.
 * There is no "rebuild" action on the normal path: startup, local edits,
 * imports and external changes all enqueue the same atomic publication. */
export const KnowledgeIndexStatus = forwardRef<{ start: () => void }, IndexStatusProps>(function KnowledgeIndexStatus(
  { libraryId, visible, disabled, onPublished, onViewGraph, onStatusChange },
  ref,
) {
  const [autoRead, setAutoRead] = useState<{ libraryId: string; value: KnowledgeAutoStatus } | null>(null);
  const [publicationRead, setPublicationRead] = useState<{ libraryId: string; value: KnowledgeIndexPublication | null } | null>(null);
  const [error, setError] = useState('');
  const [tick, setTick] = useState(0);
  const live = useRef(true);
  const library = useRef(libraryId);
  library.current = libraryId;
  const notified = useRef<string | null>(null);
  const auto = autoRead?.libraryId === libraryId ? autoRead.value : null;
  const publication = publicationRead?.libraryId === libraryId ? publicationRead.value : null;

  useEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);
  useEffect(() => {
    notified.current = null;
    setAutoRead(null);
    setPublicationRead(null);
    setError('');
  }, [libraryId]);

  useEffect(() => {
    if (!visible) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let sequence = 0;
    let off: (() => void) | undefined;
    const run = async () => {
      const current = ++sequence;
      if (timer) clearTimeout(timer);
      try {
        const [nextAuto, nextPublication] = await Promise.all([
          perf.getAutoStatus(libraryId),
          perf.getIndexPublication(libraryId),
        ]);
        if (!alive || !live.current || library.current !== libraryId || current !== sequence) return;
        if (nextAuto.libraryId !== libraryId) throw new Error('自动同步状态身份不一致');
        setAutoRead({ libraryId, value: nextAuto });
        setPublicationRead({ libraryId, value: nextPublication });
        setError('');
        timer = setTimeout(run, activeState(nextAuto.state) ? 800 : 4_000);
      } catch (failure) {
        if (!alive || !live.current || library.current !== libraryId || current !== sequence) return;
        setError(`同步状态读取失败，正在自动重试：${message(failure)}`);
        timer = setTimeout(run, 3_000);
      }
    };
    void run();
    void listen<{ libraryId?: string }>('kb-auto-state', event => {
      if (event.payload?.libraryId === libraryId) void run();
    }).then(unlisten => {
      if (alive) off = unlisten;
      else unlisten();
    }).catch(() => {});
    return () => {
      alive = false;
      sequence += 1;
      if (timer) clearTimeout(timer);
      off?.();
    };
  }, [libraryId, visible, tick]);

  useEffect(() => {
    if (!publication || auto?.state !== 'ready') return;
    if (notified.current === publication.snapshotEpoch) return;
    notified.current = publication.snapshotEpoch;
    onPublished();
  }, [auto?.state, onPublished, publication]);

  const active = activeState(auto?.state);
  const summaryLabel = !visible || disabled ? null
    : active ? '同步中'
    : auto?.state === 'ready' ? '已同步'
    : auto?.state === 'failed' ? '等待重试'
    : '待同步';
  useEffect(() => {
    onStatusChange?.(summaryLabel ? { libraryId, label: summaryLabel } : null);
  }, [libraryId, onStatusChange, summaryLabel]);

  useImperativeHandle(ref, () => ({ start: () => setTick(value => value + 1) }));
  const stages = ['扫描原件', '更新全文索引', '解析文档链接', '构建实体与关系', '校验并发布'];
  const phase = auto?.phase ?? auto?.state ?? '';
  const stage = auto?.state === 'ready' ? 4
    : phase === 'links' ? 2
    : phase === 'entities' ? 3
    : ['validating', 'publishing', 'completed'].includes(phase) ? 4
    : ['hashing', 'parsing', 'building'].includes(phase) ? 1
    : phase === 'discovering' ? 0
    : -1;
  const stopped = auto?.state === 'failed';
  const statusText = phaseLabels[phase] ?? (active ? '正在自动同步' : stopped ? '等待自动重试' : '等待自动同步');

  return <div className="kp-task-panel" aria-label="知识库自动同步状态">
    <p className="kw-tool-lead">保存、导入、外部文件变化和应用启动都会自动同步；全文检索、文档引用、实体关系与三维图谱共用同一发布版本。</p>
    <div className="kw-index-stats">
      <div><b>{publication?.processedFiles ?? auto?.processedFiles ?? '—'}</b><span>已发布文档</span></div>
      <div><b>{publication?.linkCount ?? auto?.linkCount ?? '—'}</b><span>文档引用</span></div>
      <div><b>{publication?.snapshotEpoch ? `v${publication.snapshotEpoch}` : auto?.snapshotEpoch ? `v${auto.snapshotEpoch}` : '—'}</b><span>共同发布版本</span></div>
    </div>
    <div className="kw-tool-info-card">
      <h2>自动同步状态</h2>
      <p className="kw-update-status" role="status" title={auto?.lastCheckedAt ? `最近核对 ${new Date(auto.lastCheckedAt).toLocaleString()}` : undefined}>
        {statusText}
        {auto?.reason && <span className="kw-update-detail"> · {auto.reason}</span>}
        {auto?.state === 'ready' && auto.activeGeneration != null && auto.entityGeneration === auto.activeGeneration && (
          <span className="kw-update-detail"> · 全文、文档引用与实体关系已共同发布 v{auto.snapshotEpoch ?? auto.activeGeneration}</span>
        )}
        {stopped && <span className="kw-update-detail"> · 无需手动重建；系统会按退避自动重试，上一有效版本保持可用。</span>}
      </p>
      <p className="kw-update-detail" role="status" aria-label="模型增强状态">
        {modelStateLabel(auto?.modelState)}
        {auto?.modelError && <span> · {auto.modelError}</span>}
        {auto?.modelRetryAt && auto.modelState === 'retrying' && <span> · 预计 {new Date(auto.modelRetryAt).toLocaleTimeString()} 自动重试</span>}
      </p>
      <ol className="kw-update-stages" aria-label="知识库自动同步阶段">
        {stages.map((label, index) => <li key={label} data-state={auto?.state === 'ready' || (active && index < stage) ? 'completed' : stopped && index === stage ? 'failed' : active && index === stage ? 'active' : 'pending'}>
          <b>{label}</b>
          <small>{auto?.state === 'ready' || (active && index < stage) ? '完成' : stopped && index === stage ? '待重试' : active && index === stage ? '进行中' : '等待'}</small>
        </li>)}
      </ol>
      {(error || auto?.lastError) && <p className="kw-error-text" role="alert">{error || auto?.lastError}</p>}
      <div className="kw-cr111-actions">
        <button className="btn sm" disabled={!onViewGraph} onClick={onViewGraph}>查看知识图谱</button>
      </div>
    </div>
    <p className="kw-update-note">
      {auto?.state === 'ready'
        ? '自动同步完成后即可检索；导入、保存和外部修改不会要求你再次点击更新。'
        : '后台任务不会发布半成品。本地结构图和显式引用无需模型；模型增强只在你明确授权正文发送后启用。'}
      不支持解析的格式仅保存元信息。
    </p>
  </div>;
});
