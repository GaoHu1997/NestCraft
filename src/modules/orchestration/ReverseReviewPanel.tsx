import { useEffect, useMemo, useState } from "react";
import type { ReverseReconcileDecision, ReverseReconcilePlan, ReverseReconcileReceipt, ReverseReconcileSnapshot } from "./types";
import "./reverse-review.css";

export type ReverseReviewChoice = ReverseReconcileDecision["choice"];

export interface ReverseReviewDecisionInput {
  identityId: string;
  path: ReverseReconcileDecision["path"];
  differenceHash: string;
  choice: ReverseReviewChoice;
  selectedValue?: unknown;
}

export interface ReverseReviewPanelProps {
  snapshot: ReverseReconcileSnapshot | null;
  plan: ReverseReconcilePlan | null;
  receipt: ReverseReconcileReceipt | null;
  readOnly?: boolean;
  loading?: boolean;
  error?: string;
  notice?: string;
  saving?: boolean;
  preparing?: boolean;
  applying?: boolean;
  reconciling?: boolean;
  onSaveDecisions: (decisions: ReverseReviewDecisionInput[]) => Promise<void>;
  onPrepareSelection: (decisions: ReverseReviewDecisionInput[]) => Promise<void>;
  onApplyPrepared: (plan: ReverseReconcilePlan) => Promise<ReverseReconcileReceipt>;
  onReconcile: () => Promise<ReverseReconcileReceipt | void>;
  onRetry?: () => void;
}

type Selection = { choice: ReverseReviewChoice; value?: unknown; differenceHash: string };
type SelectionMap = Record<string, Selection>;
type Field = ReverseReconcileSnapshot["items"][number]["fields"][number];
type Item = ReverseReconcileSnapshot["items"][number];

function fieldLabel(path: Field["path"]): string {
  if (path === "title") return "标题";
  if (path === "content") return "业务描述与规则";
  if (path === "acceptanceCriteria") return "验收条件";
  const id = path.slice("acceptanceCriteria:".length);
  return id.startsWith("local:")
    ? `本地独有验收条件 · ${id.slice("local:".length)}`
    : `验收条件 · ${id}`;
}

const kindLabels: Record<Item["kind"], string> = {
  epic: "史诗",
  feature: "特性",
  story: "用户故事",
};

const stateLabels: Record<string, string> = {
  matched: "已找到关联条目",
  unmatched_candidate: "建议新增",
  possible_rename: "可能是重命名",
  ambiguous: "归属有歧义",
  previously_linked_source_missing: "上次关联条目已缺失",
  parent_unresolved: "父项未确认",
  code_only: "代码发生变化",
  local_only: "只有本地修改",
  conflict: "本地与代码均有修改",
  no_baseline_conflict: "首次比对存在差异",
  same: "内容一致",
  converged: "双方已一致",
};

function slotKey(identityId: string, path: string): string {
  return `${identityId}\u0000${path}`;
}

function displayValue(value: unknown): string {
  if (value === null || value === undefined || value === "") return "（空）";
  if (Array.isArray(value)) return value.map(item => String(item)).join("\n");
  if (typeof value === "string") return value;
  return JSON.stringify(value, null, 2);
}

function mergeValue(path: Field["path"], value: string): unknown {
  if (path === "acceptanceCriteria") return value.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  return value;
}

function mergeText(value: unknown): string {
  return Array.isArray(value) ? value.map(item => String(item)).join("\n") : typeof value === "string" ? value : "";
}

function initialChoice(choice: string | null | undefined): ReverseReviewChoice | null {
  if (choice === "accept_code" || choice === "keep_local" || choice === "manual_merge" || choice === "defer" || choice === "reject_candidate") return choice;
  return null;
}

function initialSelections(items: Item[]): SelectionMap {
  const selections: SelectionMap = {};
  for (const item of items) {
    const candidateChoice = initialChoice(item.candidateDecision);
    if (candidateChoice) selections[slotKey(item.identityId, "$candidate")] = {
      choice: candidateChoice,
      differenceHash: item.candidateDifferenceHash,
    };
    for (const field of item.fields) {
      const choice = initialChoice(field.decision);
      if (!choice) continue;
      selections[slotKey(item.identityId, field.path)] = {
        choice,
        differenceHash: field.differenceHash,
        ...(field.selectedValue !== undefined ? { value: field.selectedValue } : {}),
      };
    }
  }
  return selections;
}

function reconcileSelections(current: SelectionMap, items: Item[]): SelectionMap {
  const next = { ...current };
  const latest = initialSelections(items);
  for (const [key, selection] of Object.entries(latest)) if (!next[key]) next[key] = selection;
  return next;
}

function liveSelection(selections: SelectionMap, item: Item, path: ReverseReconcileDecision["path"], hash: string): Selection | undefined {
  const selection = selections[slotKey(item.identityId, path)];
  return selection?.differenceHash === hash ? selection : undefined;
}

function staleSelection(selections: SelectionMap, item: Item, path: ReverseReconcileDecision["path"], hash: string): Selection | undefined {
  const selection = selections[slotKey(item.identityId, path)];
  return selection && selection.differenceHash !== hash ? selection : undefined;
}

function toDecisionInputs(items: Item[], selections: SelectionMap, includeOnlyApplicable: boolean): ReverseReviewDecisionInput[] {
  const output: ReverseReviewDecisionInput[] = [];
  for (const item of items) {
    const candidate = liveSelection(selections, item, "$candidate", item.candidateDifferenceHash);
    const candidateChoiceAllowed = item.matchState === "unmatched_candidate"
      ? ["accept_code", "reject_candidate", "defer"].includes(candidate?.choice ?? "")
      : ["reject_candidate", "defer"].includes(candidate?.choice ?? "");
    if (candidate && candidateChoiceAllowed && (!includeOnlyApplicable || item.matchState === "unmatched_candidate" && candidate.choice === "accept_code")) {
      output.push({ identityId: item.identityId, path: "$candidate", differenceHash: candidate.differenceHash, choice: candidate.choice });
    }
    if (item.matchState !== "matched") continue;
    for (const field of item.fields) {
      const selection = liveSelection(selections, item, field.path, field.differenceHash);
      if (!selection || includeOnlyApplicable && !["accept_code", "manual_merge"].includes(selection.choice)) continue;
      output.push({
        identityId: item.identityId,
        path: field.path,
        differenceHash: field.differenceHash,
        choice: selection.choice,
        ...(selection.choice === "manual_merge" ? { selectedValue: selection.value } : {}),
      });
    }
  }
  return output;
}

function isFieldDifference(field: Field): boolean {
  return ["code_only", "conflict", "no_baseline_conflict"].includes(field.state);
}

function hasCandidateDecision(item: Item): boolean {
  return item.matchState !== "matched";
}

function actionableItem(item: Item): boolean {
  return hasCandidateDecision(item) || item.matchState === "matched" && item.fields.some(isFieldDifference);
}

function isSettled(item: Item, selections: SelectionMap): boolean {
  if (!actionableItem(item)) return true;
  if (hasCandidateDecision(item)) {
    const selection = liveSelection(selections, item, "$candidate", item.candidateDifferenceHash);
    return item.matchState === "unmatched_candidate"
      ? selection?.choice === "accept_code" || selection?.choice === "reject_candidate"
      : selection?.choice === "reject_candidate";
  }
  return item.fields.filter(isFieldDifference).every(field => {
    const selection = liveSelection(selections, item, field.path, field.differenceHash);
    if (!selection || !["keep_local", "accept_code", "manual_merge"].includes(selection.choice)) return false;
    if (selection.choice !== "manual_merge") return true;
    return typeof selection.value === "string" ? selection.value.trim().length > 0 :
      Array.isArray(selection.value) && selection.value.length > 0 && selection.value.every(value => typeof value === "string" && value.trim().length > 0);
  });
}

export function ReverseReviewPanel({
  snapshot,
  plan,
  receipt,
  readOnly = false,
  loading = false,
  error = "",
  notice = "",
  saving = false,
  preparing = false,
  applying = false,
  reconciling = false,
  onSaveDecisions,
  onPrepareSelection,
  onApplyPrepared,
  onReconcile,
  onRetry,
}: ReverseReviewPanelProps) {
  const items = snapshot?.items ?? [];
  const [selectedIdentity, setSelectedIdentity] = useState("");
  const [selections, setSelections] = useState<SelectionMap>(() => initialSelections(items));
  const [preview, setPreview] = useState(false);
  const [localError, setLocalError] = useState("");

  useEffect(() => {
    setSelections(current => reconcileSelections(current, items));
  }, [items]);

  const sortedItems = useMemo(() => [...items], [items]);
  const activeItem = sortedItems.find(item => item.identityId === selectedIdentity) ?? sortedItems[0];
  const unresolved = sortedItems.filter(item => actionableItem(item) && !isSettled(item, selections));
  const applicable = toDecisionInputs(sortedItems, selections, true);
  const decisions = toDecisionInputs(sortedItems, selections, false);
  const acceptedCandidates = applicable.filter(decision => decision.path === "$candidate").length;
  const acceptedFields = applicable.filter(decision => decision.path !== "$candidate").length;
  const selectedCount = acceptedCandidates + acceptedFields;
  const blocked = !!snapshot && (snapshot.readOnly || snapshot.blockReasons.length > 0);

  const setChoice = (item: Item, path: ReverseReconcileDecision["path"], hash: string, choice: ReverseReviewChoice, value?: unknown) => {
    setSelections(current => ({ ...current, [slotKey(item.identityId, path)]: { choice, value, differenceHash: hash } }));
    setLocalError("");
  };

  const saveDecisions = async () => {
    if (readOnly || blocked || !decisions.length || saving) return;
    setLocalError("");
    try { await onSaveDecisions(decisions); }
    catch (cause) { setLocalError(String(cause)); }
  };

  const createPreview = async () => {
    if (readOnly || blocked || !applicable.length || preparing) return;
    const invalidMerge = applicable.some(decision => decision.choice === "manual_merge" &&
      (typeof decision.selectedValue === "string" ? !decision.selectedValue.trim() :
        !Array.isArray(decision.selectedValue) || !decision.selectedValue.length || decision.selectedValue.some(value => typeof value !== "string" || !value.trim())));
    if (invalidMerge) { setLocalError("手工合并内容不能为空。"); return; }
    setLocalError("");
    try { await onPrepareSelection(applicable); setPreview(true); }
    catch (cause) { setLocalError(String(cause)); }
  };

  const applyPrepared = async () => {
    if (readOnly || blocked || !plan || applying) return;
    setLocalError("");
    try { await onApplyPrepared(plan); setPreview(false); }
    catch (cause) { setLocalError(String(cause)); }
  };

  if (loading) return <section className="reverse-review" aria-busy="true"><div className="reverse-review-empty" role="status">正在读取封存候选与本地需求…</div></section>;
  if (error && !snapshot) return <section className="reverse-review"><div className="reverse-review-empty" role="alert"><strong>暂时无法读取逆向审核内容</strong><p>{error}</p>{onRetry && <button type="button" onClick={onRetry}>重新读取</button>}</div></section>;
  if (!snapshot) return <section className="reverse-review"><div className="reverse-review-empty" role="status">正在准备审核快照…</div></section>;
  if (!items.length) return <section className="reverse-review"><div className="reverse-review-empty"><strong>暂无已封存候选</strong><p>运行并封存候选后，可在这里逐项比对。候选封存不会自动写入需求。</p></div></section>;

  if (preview) {
    const targets = plan?.targets ?? [];
    return <section className="reverse-review" aria-label="逆向候选真实接纳预览">
      <header className="reverse-review-head"><div><h2>核对真实接纳预览</h2><p>以下目标正文来自宿主生成并绑定哈希的写入计划。</p></div><span className="reverse-review-count">{targets.length} 个写入目标</span></header>
      {(error || notice || localError) && <p className={`reverse-review-message${localError || error ? " error" : ""}`} role={localError || error ? "alert" : "status"}>{localError || error || notice}</p>}
      {plan ? <div className="reverse-review-preview scroll-region" tabIndex={0} aria-label="宿主写入计划完整正文">
        <dl className="reverse-review-plan-meta"><dt>运行</dt><dd>{plan.runId}</dd><dt>审核版本</dt><dd>{plan.reviewHash}</dd><dt>候选版本</dt><dd>{plan.candidateHash}</dd><dt>源码清单</dt><dd>{plan.sourceManifestHash}</dd><dt>本地需求清单</dt><dd>{plan.localManifestHash}</dd><dt>接纳计划</dt><dd>{plan.planHash}</dd></dl>
        {targets.map(target => <article className="reverse-review-preview-row" key={target.targetId}>
          <b>{target.action === "create" ? "新增" : "局部更新"} · {kindLabels[target.kind]} {target.entityId}</b>
          <small className="reverse-review-source">目标文件：{target.path}</small>
          {target.parentEntityId && <small className="reverse-review-source">父项：{target.parentEntityId}</small>}
          <small className="reverse-review-source">原件哈希：{target.expectedHash ?? "新文件"} · 新正文哈希：{target.newHash}</small>
          <pre className="reverse-review-document" tabIndex={0}>{target.content}</pre>
        </article>)}
      </div> : <div className="reverse-review-empty" role="status"><strong>尚未生成真实预览</strong><p>返回审核页后重新生成宿主写入计划。</p></div>}
      {receipt && <div className={`reverse-review-receipt${receipt.state === "applied" ? " success" : " error"}`} role="status">
        <strong>{receipt.state === "applied" ? "宿主确认写入完成" : `写入状态：${receipt.state}`}</strong>
        {receipt.error && <p>{receipt.error}</p>}
        {receipt.targets.map(target => <p key={target.targetId}>{target.action === "create" ? "新增" : "更新"} {target.entityId} · {target.path} · {target.state}</p>)}
      </div>}
      <footer className="reverse-review-foot"><button type="button" disabled={applying || preparing || reconciling} onClick={() => setPreview(false)}>返回审核</button><div>
        {receipt && receipt.state !== "applied" && <button type="button" disabled={readOnly || blocked || applying || reconciling} onClick={() => void onReconcile().catch(cause => setLocalError(String(cause)))}>{reconciling ? "正在对账…" : "核对并恢复写入"}</button>}
        <button type="button" className="primary" disabled={readOnly || blocked || applying || reconciling || !plan || !!receipt} onClick={() => void applyPrepared()}>{applying ? "正在确认写入…" : "确认接纳并写入"}</button>
      </div></footer>
    </section>;
  }

  return <section className="reverse-review" aria-label="逆向候选审核">
    <header className="reverse-review-head"><div><h2>逆向结果审核</h2><p>候选与当前需求逐项对照。生成和审核不会自动登记。</p></div><span className="reverse-review-count">待处理 {unresolved.length} 项 · 共 {items.length} 项</span></header>
    {(error || notice || localError) && <p className={`reverse-review-message${localError || error ? " error" : ""}`} role={localError || error ? "alert" : "status"}>{localError || error || notice}</p>}
    {error && onRetry && <div className="reverse-review-retry"><button type="button" disabled={loading || saving || preparing || applying || reconciling} onClick={onRetry}>重新读取当前需求与候选</button></div>}
    {blocked && <p className="reverse-review-message error" role="alert">宿主当前阻止写入。{snapshot.blockReasons.length ? ` ${snapshot.blockReasons.join("；")}` : "快照标记为只读，需由宿主确认项目权限与需求树完整性。"}</p>}
    {receipt && <div className={`reverse-review-receipt${receipt.state === "applied" ? " success" : " error"}`} role="status">
      <strong>{receipt.state === "applied" ? "宿主确认写入完成" : `写入状态：${receipt.state}`}</strong>
      {receipt.error && <p>{receipt.error}</p>}
      {receipt.targets.map(target => <p key={target.targetId}>{target.action === "create" ? "新增" : "更新"} {target.entityId} · {target.path} · {target.state}</p>)}
      {receipt.state !== "applied" && <button type="button" disabled={readOnly || blocked || reconciling} onClick={() => void onReconcile().catch(cause => setLocalError(String(cause)))}>{reconciling ? "正在对账…" : "核对并恢复写入"}</button>}
    </div>}
    <div className="reverse-review-columns">
      <nav className="reverse-review-list scroll-region" tabIndex={0} aria-label="候选条目列表">
        <h3>候选与差异</h3>
        {sortedItems.map(item => {
          const settled = isSettled(item, selections);
          const deferred = item.matchState === "unmatched_candidate"
            ? liveSelection(selections, item, "$candidate", item.candidateDifferenceHash)?.choice === "defer"
            : item.fields.some(field => liveSelection(selections, item, field.path, field.differenceHash)?.choice === "defer");
          return <button type="button" key={item.identityId} className={item.identityId === (activeItem?.identityId ?? "") ? "active" : ""} aria-pressed={item.identityId === (activeItem?.identityId ?? "")} onClick={() => setSelectedIdentity(item.identityId)}>
            <span className={`reverse-review-badge ${settled ? "settled" : item.matchState === "ambiguous" || item.matchState === "parent_unresolved" ? "ambiguous" : "pending"}`}>{deferred ? "暂缓待处理" : settled ? "已决定／无差异" : stateLabels[item.matchState] ?? "待决定"}</span>
            <strong>{item.candidate.title}</strong>
            <small>{kindLabels[item.kind]} · {item.localEntityId ?? item.candidateKey}</small>
          </button>;
        })}
      </nav>
      <main className="reverse-review-detail scroll-region" tabIndex={0} aria-label="候选差异详情">
        {activeItem && <>
          <div className="reverse-review-titleline"><div><small>{kindLabels[activeItem.kind]} · {activeItem.candidateKey}</small><h3>{activeItem.candidate.title}</h3></div><span className={`reverse-review-badge ${activeItem.matchState === "ambiguous" || activeItem.matchState === "parent_unresolved" ? "ambiguous" : ""}`}>{stateLabels[activeItem.matchState] ?? activeItem.matchState}</span></div>
          <p className="reverse-review-reason">{activeItem.matchReason} · 匹配度 {(activeItem.matchScore * 100).toFixed(0)}%</p>
          {activeItem.localEntityId && <dl className="reverse-review-meta"><dt>本地编号</dt><dd>{activeItem.localEntityId}</dd><dt>父项</dt><dd>{activeItem.parentEntityId ?? "无"}</dd><dt>原件</dt><dd>{activeItem.localSourceUri ?? "未定位"}</dd></dl>}
          <div className="reverse-review-candidate"><small>代码候选语义字段</small><h4>{activeItem.candidate.title}</h4><p>{activeItem.candidate.content || "候选未提供描述。"}</p>{activeItem.candidate.acceptanceCriteria.length > 0 && <ul>{activeItem.candidate.acceptanceCriteria.map((criterion, index) => <li key={`${activeItem.candidateKey}:ac:${index}`}>{criterion}</li>)}</ul>}<small>这是语义投影。预览与接纳以宿主解析出的完整需求文件正文为准。</small></div>
          {activeItem.matchState === "unmatched_candidate" ? <fieldset className="reverse-review-decisions" disabled={readOnly || blocked || saving || preparing || applying}>
            <legend>处理新增候选</legend>
            {staleSelection(selections, activeItem, "$candidate", activeItem.candidateDifferenceHash) && <p className="reverse-review-stale" role="status">候选差异已变化。旧决定保留作参考，但必须重新核对后再选择。</p>}
            <div className="reverse-review-options">
              {([ ["accept_code", "接纳候选"], ["reject_candidate", "拒绝新增"], ["defer", "暂缓，仍待处理"] ] as const).map(([choice, label]) => <label key={choice}><input type="radio" name={`candidate:${activeItem.identityId}`} checked={liveSelection(selections, activeItem, "$candidate", activeItem.candidateDifferenceHash)?.choice === choice} onChange={() => setChoice(activeItem, "$candidate", activeItem.candidateDifferenceHash, choice)} />{label}</label>)}
            </div>
            {activeItem.parentKey && <small>候选父项：{activeItem.parentKey}。预览会显示宿主分配的完整父子链及目标编号。</small>}
          </fieldset> : activeItem.matchState !== "matched" ? <fieldset className="reverse-review-decisions" disabled={readOnly || blocked || saving || preparing || applying}>
            <legend>待核实的匹配</legend>
            {staleSelection(selections, activeItem, "$candidate", activeItem.candidateDifferenceHash) && <p className="reverse-review-stale" role="status">候选差异已变化。旧决定保留作参考，但必须重新核对后再选择。</p>}
            <p className="reverse-review-blocked">当前没有唯一且存在的本地目标，因此不能接纳或新建。可暂缓或拒绝此候选；复核身份、父链或原需求后再重新比较。</p>
            <div className="reverse-review-options">
              {([ ["defer", "暂缓，仍待处理"], ["reject_candidate", "拒绝此候选"] ] as const).map(([choice, label]) => <label key={choice}><input type="radio" name={`candidate:${activeItem.identityId}`} checked={liveSelection(selections, activeItem, "$candidate", activeItem.candidateDifferenceHash)?.choice === choice} onChange={() => setChoice(activeItem, "$candidate", activeItem.candidateDifferenceHash, choice)} />{label}</label>)}
            </div>
          </fieldset> : activeItem.fields.map(field => {
            const difference = isFieldDifference(field);
            const current = liveSelection(selections, activeItem, field.path, field.differenceHash);
            const stale = staleSelection(selections, activeItem, field.path, field.differenceHash);
            const persisted = initialChoice(field.decision);
            const valueText = current?.value !== undefined ? mergeText(current.value) : stale?.value !== undefined ? mergeText(stale.value) : mergeText(field.selectedValue ?? field.local);
            return <article className={`reverse-review-field ${difference ? "changed" : "unchanged"}`} data-field-path={field.path} key={`${field.path}:${field.differenceHash}`}>
              <h4>{fieldLabel(field.path)} <span>{stateLabels[field.state] ?? field.state}</span></h4>
              <div className="reverse-review-versions">
                {field.baselineCode !== undefined && <div><small>上次确认的代码</small><pre>{displayValue(field.baselineCode)}</pre></div>}
                {field.baselineLocal !== undefined && <div><small>上次确认的本地值</small><pre>{displayValue(field.baselineLocal)}</pre></div>}
                <div><small>本地当前值</small><pre>{displayValue(field.local)}</pre></div>
                <div><small>本轮代码建议</small><pre>{displayValue(field.code)}</pre></div>
              </div>
              {difference ? <fieldset className="reverse-review-decisions" disabled={readOnly || blocked || saving || preparing || applying}>
                <legend>如何处理此字段</legend>
                <div className="reverse-review-options">
                  {([ ["keep_local", "保留本地"], ["accept_code", "采用代码"], ["manual_merge", "手工合并"], ["defer", "暂缓，仍待处理"] ] as const).map(([choice, label]) => <label key={choice}><input type="radio" name={`${activeItem.identityId}:${field.path}`} checked={current?.choice === choice} onChange={() => setChoice(activeItem, field.path, field.differenceHash, choice, choice === "manual_merge" ? mergeValue(field.path, valueText) : undefined)} />{label}</label>)}
                </div>
                {stale && <p className="reverse-review-stale" role="status">差异哈希已变化。旧手工稿已保留，但旧决定已失效；重新核对后选择处理方式。</p>}
                {stale?.choice === "manual_merge" && <label className="reverse-review-merge">旧手工稿（未提交到本轮差异）<textarea value={valueText} rows={4} disabled={readOnly || blocked || saving || preparing || applying} onChange={event => setSelections(current => ({ ...current, [slotKey(activeItem.identityId, field.path)]: { ...stale, value: mergeValue(field.path, event.target.value) } }))} /><button type="button" disabled={readOnly || blocked || saving || preparing || applying} onClick={() => setChoice(activeItem, field.path, field.differenceHash, "manual_merge", mergeValue(field.path, valueText))}>核对后用于当前差异</button></label>}
                {current?.choice === "manual_merge" && <label className="reverse-review-merge">合并后的字段内容<textarea value={valueText} rows={4} onChange={event => setChoice(activeItem, field.path, field.differenceHash, "manual_merge", mergeValue(field.path, event.target.value))} /><small>仅提交本字段。其他未选字段与正文扩展内容由宿主局部定位并保留。</small></label>}
              </fieldset> : <p className="reverse-review-equal">{field.state === "local_only" ? "代码没有变化，保留本地人工修改；不会重复提示或改写。" : "本地与代码内容一致，不需要写入。"}{persisted && ` 已记录：${persisted}。`}</p>}
            </article>;
          })}
          {activeItem.matchState === "matched" && activeItem.fields.length === 0 && <p className="reverse-review-blocked">此关联条目没有字段差异，当前不会重复提示或改写。</p>}
          <section className="reverse-review-evidence"><h4>源码证据</h4>{activeItem.evidence.length ? <ul>{activeItem.evidence.map(evidence => <li key={evidence.id}><code>{evidence.path}:{evidence.startLine}–{evidence.endLine}</code><small>{evidence.id}</small></li>)}</ul> : <p>候选没有可用源码定位证据，不能把推断当作源码事实。</p>}</section>
        </>}
      </main>
    </div>
    <footer className="reverse-review-foot"><span>{selectedCount} 个候选选择写入 · {unresolved.length} 项仍待处理</span><div>
      <button type="button" disabled={readOnly || blocked || saving || !decisions.length} onClick={() => void saveDecisions()}>{saving ? "正在保存…" : "保存决定"}</button>
      <button type="button" className="primary" disabled={readOnly || blocked || preparing || !selectedCount} onClick={() => void createPreview()}>{preparing ? "正在生成宿主预览…" : `生成真实预览（${selectedCount}）`}</button>
    </div></footer>
    {readOnly && <p className="reverse-review-readonly" role="status">当前页面仅允许查看。</p>}
  </section>;
}
