// Prepared native-host integration fixtures. No CDP/Playwright/browser driver, cargo or product DB access.
// prepare: node scripts/verify-reverse-coverage-native-20261211.mjs prepare
// serve:   node scripts/verify-reverse-coverage-native-20261211.mjs serve --prepared <prepared-dir>
// stage:   ... stage --prepared <prepared-dir> --candidate <explicit.exe> --cli-exe <explicit.exe>
// A caller supplies the authorized native invoke adapter to runNativeIpc; no synthetic flow substitutes the IPC default.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync, openSync, closeSync, fsyncSync, writeSync, unlinkSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { EXPERIMENT_ID, LEDGER as augmentationLedger, BUDGET as augmentationBudget, initializeOrigin, readOrigin, reserveAugmentationSlot, publishCandidateVersion, verifyCandidateVersion, publishModelAmendment, verifyModelAmendment, offlineBudgetTest } from '../docs/Test/reverse-coverage-20261211/scripts/augmentation-experiment.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const allowed = join(repo, 'docs', 'Test', 'reverse-coverage-20261211', 'native-fixtures');
const suite = 'reverse-coverage-native-20261211';
export const v4ProtocolToolDir = join(allowed, 'tooling', 'v4-augmentation');
export const entryMapProtocolToolDir = join(allowed, 'tooling', 'v4-entrymap');
export function verifyV4ProtocolResources(cliExe) {
  assert(isAbsolute(cliExe) && [v4ProtocolToolDir, entryMapProtocolToolDir].some(directory => existsSync(join(directory, 'claude.exe')) && realpathSync(cliExe) === realpathSync(join(directory, 'claude.exe'))), 'Explicit new v4 launcher path is required; no old fixture fallback');
  const toolDir = dirname(realpathSync(cliExe));
  assert.equal(hash(readFileSync(cliExe)), '278946048e0797284f201223ab1c8f8a63412bff4d46cbca0e47b6ba84d06949', 'Copied launcher bytes changed');
  return Object.fromEntries(['claude.exe', 'protocol-cli.mjs', 'protocol-v4-contract.mjs', 'protocol-cli-launcher.rs'].map(name => [name, hash(readFileSync(join(toolDir, name)))]));
}
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const save = (file, value) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value, null, 2) + '\n', { flag: 'wx' }); };
const within = (root, file) => { const path = relative(realpathSync(root), resolve(file)); assert(path && !path.startsWith(`..${sep}`) && path !== '..' && !isAbsolute(path), 'Path must remain inside the owned root'); return resolve(file); };
const facets = ['interaction', 'service', 'integration'];
const marker = name => `NATIVE_FIXTURE_CASE=${name}`;

function caseInputs() {
  return [
    { id: 'frontend-only', label: '纯前端预订界面', files: {
      'src/app.js': `// ${marker('frontend-only')}\nexport let selection = null;\nexport function choose(slot) { if (!slot) return { error: 'EMPTY_SLOT', retry: true }; selection = slot; return { selected: slot }; }\nexport function cancel() { selection = null; return { cancelled: true }; }\n`,
      'src/view.html': `<!doctype html>\n<!-- ${marker('frontend-only')} -->\n<button id="choose">选择时段</button><button id="cancel">取消选择</button>\n<div role="status">选择失败后可重试，取消后恢复空态</div>\n`,
    }, entries: [
      ['interaction', 'choose', '选择有效时段或对空时段提示重试', 'src/app.js', 3, ['空时段拒绝且保留重试入口'], ['未选择', '已选择'], ['EMPTY_SLOT'], ['修正时段后重新选择'], []],
      ['interaction', 'cancel', '取消后恢复未选择状态', 'src/app.js', 4, ['取消可重复执行'], ['未选择'], [], ['再次选择时段'], []],
    ] },
    { id: 'backend-only', label: '纯后端任务命令', files: {
      'src/service.py': `# ${marker('backend-only')}\njobs = {}\ndef start_job(key, allowed):\n    if not allowed: return {"error": "DENIED", "retry": "obtain_permission"}\n    if not key: return {"error": "EMPTY_KEY", "retry": "correct_key"}\n    jobs[key] = "running"\n    return {"state": jobs[key]}\ndef cancel_job(key):\n    jobs[key] = "cancelled"\n    return {"state": jobs[key], "restart": True}\n`,
    }, entries: [
      ['service', 'start', '校验权限与任务键后启动任务', 'src/service.py', 3, ['无权限拒绝', '空任务键拒绝'], ['running'], ['DENIED', 'EMPTY_KEY'], ['取得权限或修正键后重试'], ['更新进程内任务状态']],
      ['service', 'cancel', '取消任务并允许重新启动', 'src/service.py', 8, ['写入取消状态'], ['cancelled'], [], ['重新启动任务'], ['更新进程内任务状态']],
    ] },
    { id: 'mixed', label: '前后端与持久化预约', files: {
      'src/app.js': `// ${marker('mixed')}\nexport async function reserve(slot) { const response = await fetch('/reserve', {method: 'POST', body: JSON.stringify({slot})}); if (!response.ok) return {error: 'REQUEST_FAILED', retry: true}; return response.json(); }\nexport function recover() { return {selected: null, retry: true}; }\n`,
      'src/service.py': `# ${marker('mixed')}\ndef reserve(db, user, slot):\n    if not user: return {"error": "DENIED"}\n    if not slot: return {"error": "EMPTY_SLOT"}\n    db.execute("INSERT INTO reservations(user,slot) VALUES (?,?)", (user,slot))\n    db.commit()\n    return {"reserved": slot}\ndef cancel(db, user, slot):\n    db.execute("DELETE FROM reservations WHERE user=? AND slot=?", (user,slot))\n    db.commit()\n    return {"cancelled": True}\n`,
      'src/schema.sql': `-- ${marker('mixed')}\nCREATE TABLE reservations (user TEXT NOT NULL, slot TEXT NOT NULL, UNIQUE(user,slot));\n`,
    }, entries: [
      ['interaction', 'reserve-view', '提交预约并展示请求失败重试状态', 'src/app.js', 2, ['请求失败不展示预约成功'], ['submitted', 'request_failed'], ['REQUEST_FAILED'], ['重试预约'], ['发出POST请求']],
      ['interaction', 'recover-view', '恢复未选择状态并保留重试', 'src/app.js', 3, ['清空选择'], ['unselected'], [], ['重新选择后提交'], []],
      ['service', 'reserve-command', '校验身份与时段后确认预约', 'src/service.py', 2, ['无身份拒绝', '空时段拒绝'], ['reserved'], ['DENIED', 'EMPTY_SLOT'], ['修正身份或时段再提交'], ['写入预约']],
      ['service', 'cancel-command', '取消自己的预约并回读完成状态', 'src/service.py', 8, ['按用户及slot删除'], ['cancelled'], [], ['重新预约'], ['删除预约记录']],
      ['integration', 'storage', '预约记录具有非空及唯一约束', 'src/schema.sql', 2, ['user/slot非空', 'user与slot组合唯一'], [], ['唯一约束冲突'], ['更换时段后重试'], ['约束持久化数据']],
      ['integration', 'request', '请求端提交slot并解析响应', 'src/app.js', 2, ['仅证明调用端请求事实'], ['response'], ['网络或非成功响应'], ['重新提交'], ['POST /reserve']],
    ] },
  ];
}

function pages(kind, rows, fields, shared = {}) {
  const count = Math.min(2, Math.max(1, rows.length));
  return Array.from({ length: count }, (_, index) => {
    const page = { kind, schemaVersion: 1, pagination: { pageNumber: index + 1, totalPages: count }, unknowns: [], omissions: [], issueReceipts: [], ...shared };
    for (const field of fields) page[field] = [];
    for (const [i, row] of rows.entries()) if (i % count === index) for (const field of fields) page[field].push(...(row[field] ?? []));
    return page;
  });
}

function buildCase(input) {
  const entries = input.entries.map(([facet, key, behavior, path, line, rules, states, errors, recovery, sideEffects], index) => ({
    facet, key, behavior, path, line, rules, states, errors, recovery, sideEffects,
    surface: `scan-S${index + 1}`, capability: `evidence-${facet}-C${index + 1}`, story: `extract-T${index + 1}`, ac: `extract-A${index + 1}`,
    evidence: { id: `evidence-${facet}-V${index + 1}`, path, startLine: line, endLine: line },
  }));
  const evidence = entries.map(entry => entry.evidence);
  const nodes = {};
  const paths = Object.keys(input.files);
  nodes.scan = pages('surface_inventory', entries.map((entry, i) => ({
    surfaces: [{ id: entry.surface, title: entry.behavior, domainId: 'booking', facet: entry.facet, description: entry.behavior, evidenceRefs: [`scan-V${i + 1}`] }],
    evidenceRefs: [{ ...entry.evidence, id: `scan-V${i + 1}` }],
    checkedPaths: [],
  })), ['surfaces', 'evidenceRefs', 'checkedPaths'], { profile: { kind: input.id, provenance: 'synthetic_source_fixture' } });
  // Every frozen production path gets one disposition, including paths without a separate surface.
  paths.forEach((path, index) => nodes.scan[index % nodes.scan.length].checkedPaths.push({ path, status: 'checked', evidenceRefs: [] }));
  for (const facet of facets) {
    const selected = entries.filter(entry => entry.facet === facet);
    nodes[`evidence-${facet}`] = pages('capability_shard', selected.map(entry => ({
      surfaceIds: [entry.surface],
      capabilities: [{ id: entry.capability, actor: '用户', goal: entry.behavior, trigger: entry.key, behavior: entry.behavior, rules: entry.rules, states: entry.states, errors: entry.errors, recovery: entry.recovery, sideEffects: entry.sideEffects, surfaceIds: [entry.surface], evidenceRefs: [entry.evidence.id], claimType: 'observed', unknowns: [] }],
      dispositions: [{ surfaceId: entry.surface, status: 'covered', capabilityIds: [entry.capability] }], evidenceRefs: [entry.evidence],
    })), ['surfaceIds', 'capabilities', 'dispositions', 'evidenceRefs'], {
      nodeId: `evidence-${facet}`, facet, conflicts: [], notApplicable: selected.length ? null : { reason: `合成${input.id}源码无${facet}业务表面` },
    });
  }
  nodes.extract = pages('requirements_candidate', entries.map(entry => ({
    epics: [], features: [],
    stories: [{ id: entry.story, parentId: 'extract-F1', title: entry.behavior, actor: '用户', goal: entry.behavior, value: '取得可观察的业务结果', behavior: entry.behavior, rules: entry.rules, surfaceIds: [entry.surface], acceptanceCriteriaIds: [entry.ac], evidenceRefs: [entry.evidence.id], unknowns: [], confidence: 'high', claimType: 'observed' }],
    acceptanceCriteria: [{ id: entry.ac, storyId: entry.story, given: '对应角色及本条源码规定的输入状态', when: entry.key, then: entry.behavior, evidenceRefs: [entry.evidence.id], validationStatus: 'unverified' }],
    coverage: [{ surfaceId: entry.surface, status: 'covered', entityIds: [entry.story], evidenceRefs: [entry.evidence.id] }], evidenceRefs: [entry.evidence],
  })), ['epics', 'features', 'stories', 'acceptanceCriteria', 'coverage', 'evidenceRefs'], { conflicts: [] });
  nodes.extract[0].epics.push({ id: 'extract-E1', title: input.label, actor: '用户', outcome: '完成本小仓可观察业务流程', evidenceRefs: evidence.map(row => row.id) });
  nodes.extract[0].features.push({ id: 'extract-F1', parentId: 'extract-E1', title: '执行与恢复业务操作', value: '正常操作及失败后恢复', capabilityIds: entries.map(entry => entry.capability), evidenceRefs: evidence.map(row => row.id) });
  // Complete local evidence tables, including cross-page parent references; repeated coordinates are identical.
  for (const page of nodes.extract) page.evidenceRefs = evidence;
  for (const category of ['prd', 'lld', 'db', 'ui']) {
    const notApplicable = category === 'db' && input.id !== 'mixed' ? '本合成仓仅进程内状态，无持久化设计' : category === 'ui' && input.id === 'backend-only' ? '纯后端合成仓无界面' : null;
    const content = category === 'ui'
      ? '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>合成预约设计</title><style>body{font-family:sans-serif}button{padding:8px}</style></head><body><h1>合成预约</h1><button>选择</button><button>取消</button><p role="status">空态／失败后可重试</p></body></html>'
      : `# ${category.toUpperCase()} 合成资料\n\n仅验证宿主登记与回读，不代表真实产品设计或用户验收。\n\n来源：${input.id}；关联候选 extract-E1 / extract-F1 / ${entries.map(entry => entry.story).join(' / ')}。\n规则、错误与恢复：${entries.map(entry => entry.behavior).join('；')}。\nAC引用：${entries.map(entry => entry.ac).join(' / ')}；验证状态未执行。\n`;
    nodes[category] = { documents: notApplicable ? [] : [{ name: `fixture-${category}.${category === 'ui' ? 'html' : 'md'}`, content }], notApplicable };
  }
  nodes.summary = '确定性合成小仓结果；登记及评审状态必须以宿主真实回执为准，不代签用户验收。';
  return { schemaVersion: 1, suite, status: 'prepared', id: input.id, label: input.label, sourceFiles: input.files, nodes,
    expected: { productionPaths: paths, surfaces: entries.length, epics: 1, features: 1, stories: entries.length, acceptanceCriteria: entries.length, requiredFacets: [...new Set(entries.map(entry => entry.facet))], pages: Object.fromEntries(Object.entries(nodes).filter(([, value]) => Array.isArray(value)).map(([key, value]) => [key, value.length])) },
    limitations: ['Preauthored outputs test host plumbing, not model discovery, semantic completeness or similarity.', 'Protocol CLI fixture is not an installed real CLI; agent996 owns the separate installed-CLI probe.', 'No native process, IPC, model or Cargo has run during preparation.'] };
}

export function verifyPreparedCase(fixture) {
  const counts = { pages: 0, evidenceRanges: 0 };
  for (const id of ['scan', ...facets.map(facet => `evidence-${facet}`), 'extract']) {
    const all = fixture.nodes[id];
    all.forEach((page, index) => {
      assert.equal(page.schemaVersion, 1); assert.equal(page.pagination.pageNumber, index + 1); assert.equal(page.pagination.totalPages, all.length);
      assert(Array.isArray(page.unknowns) && Array.isArray(page.omissions)); counts.pages++;
      for (const proof of page.evidenceRefs) { const text = fixture.sourceFiles[proof.path]; assert.equal(typeof text, 'string'); assert(proof.startLine >= 1 && proof.endLine >= proof.startLine && proof.endLine <= text.trimEnd().split('\n').length); counts.evidenceRanges++; }
    });
  }
  assert.deepEqual(fixture.nodes.scan.flatMap(page => page.checkedPaths.map(row => row.path)).sort(), Object.keys(fixture.sourceFiles).sort());
  const entities = fixture.nodes.extract.flatMap(page => [...page.epics, ...page.features, ...page.stories, ...page.acceptanceCriteria]);
  assert.equal(new Set(entities.map(row => row.id)).size, entities.length);
  assert.equal(fixture.nodes.extract.flatMap(page => page.stories).length, fixture.expected.stories);
  assert.equal(fixture.nodes.extract.flatMap(page => page.coverage).length, fixture.expected.surfaces);
  for (const facet of facets) {
    const shards = fixture.nodes[`evidence-${facet}`];
    const assigned = fixture.nodes.scan.flatMap(page => page.surfaces).filter(row => row.facet === facet).map(row => row.id).sort();
    assert.deepEqual(shards.flatMap(page => page.surfaceIds).sort(), assigned);
    if (!assigned.length) assert(shards[0].notApplicable.reason);
  }
  return { status: 'prepared-static-sanity-passed', ...counts, nativeHost: 'not-executed', rustContractValidation: 'not-executed' };
}

export function prepare() {
  mkdirSync(allowed, { recursive: true });
  const output = join(allowed, `prepared-${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`);
  mkdirSync(output);
  const cases = caseInputs().map(buildCase);
  const manifest = { suite, schemaVersion: 1, status: 'prepared', createdAt: new Date().toISOString(), candidateExe: null, nativeRuns: [],
    source: 'Self-authored synthetic production source; no downloaded/private/production data.',
    requiredCandidate: 'Explicit full path to the post-runtime-build Tauri candidate with 18-node reverse v3, reverse_coverage and restricted review stdio. Never fall back to the portable EXE or its data.',
    database: { relativePath: 'data/db/workbench-smoke.db', mode: 'read-only evidence after real IPC; no direct inserts into runtime/review/artifact tables', tables: ['project', 'cli_sdk', 'provider', 'provider_endpoint', 'model', 'orchestration_authorization', 'orchestration_flow', 'orchestration_flow_version', 'orchestration_run', 'orchestration_node_run', 'orchestration_event', 'orchestration_review_session', 'orchestration_review_message', 'orchestration_review_vote', 'execution_task', 'execution_attempt'] },
    ipcCommands: ['smoke_reverse_coverage_flag', 'smoke_reverse_coverage_config', 'smoke_report_write', 'smoke_should_run', 'sdk_list', 'provider_save', 'set_setting', 'create_project', 'orchestration_authorize', 'orchestration_reverse_default', 'orchestration_flow_validate', 'orchestration_flow_save', 'orchestration_flow_publish', 'orchestration_plan_prepare', 'orchestration_run_now', 'orchestration_run_get', 'orchestration_run_cancel', 'read_requirements', 'read_doc', 'fs_read_file'],
    inputContract: { environment: ['TAURI_SMOKE=1', 'SMOKE_REVERSE_COVERAGE_SUITE=1', 'REVERSE_NATIVE_FIXTURE_SERVICE=http://127.0.0.1:<port>', 'SMOKE_MOCKBIN=<ownedRoot>/cli'], candidateName: 'NativeReverseCandidate.exe', ownershipMarker: '.reverse-native-fixture-owned.json', projects: 'Only <ownedRoot>/projects/frontend-only|backend-only|mixed', smokeConfig: 'Read-only fixed contract {suite,mode,baseUrl,cases:[{id,projectRoot,expected}],timeoutMs}', outputs: 'Adjacent data/logs/smoke-report.md + fresh native-run-*/result.json and per-case read-only DB evidence' },
    preparationState: { nativeHost: 'not-executed', installedCli: 'not-executed', cargo: 'not-executed', launcherCompilation: 'not-executed', typescript: 'passed-before-preparation-refresh' },
    ipcAdapter: 'Dedicated source smoke suite executes real invoke only after exact TAURI_SMOKE=1 AND SMOKE_REVERSE_COVERAGE_SUITE=1. It obtains fixed owned source roots and loopback URL from smoke_reverse_coverage_config; no caller-selected script/path execution. No external CDP client/custom browser driver. Official browser skill required only if later GUI work is needed.',
    cliModes: { protocolFixture: 'Prepared deterministic Claude-protocol driver plus Rust launcher source; native host plumbing only. Compile separately when authorized, no Cargo here.', realCliLoopback: 'Optional actual Claude with loopback Anthropic model fixture; protocol support remains unverified until run. Never reuse real provider credentials/config.' },
    safety: ['Copy candidate only into a fresh owned OS temporary directory with adjacent empty data.', 'TAURI_SMOKE=1 AND SMOKE_REVERSE_COVERAGE_SUITE=1; SMOKE_KEEP_DB=1; no storage-root pointer; no copied production DB/profile/keys.', 'Only explicit CLI executable; isolated HOME/APPDATA/LOCALAPPDATA/TEMP/USERPROFILE.', 'All provider endpoints loopback; keys fixed synthetic placeholders; deny proxy is best-effort, not firewall proof.', 'No synthetic replacement flow; save the IPC default exactly; no prompt/node/edge rewriting.', 'Historical scripts and evidence are read-only; every preparation has a fresh output directory.'],
    cases: [] };
  for (const fixture of cases) {
    const base = join(output, fixture.id); mkdirSync(base);
    for (const [path, content] of Object.entries(fixture.sourceFiles)) save(join(base, 'project', path), content);
    save(join(base, 'fixture.json'), fixture);
    manifest.cases.push({ id: fixture.id, project: join(base, 'project'), fixture: join(base, 'fixture.json'), sourceHashes: Object.fromEntries(Object.entries(fixture.sourceFiles).map(([path, text]) => [path, hash(text)])), expected: fixture.expected, staticChecks: verifyPreparedCase(fixture) });
  }
  save(join(output, 'manifest.json'), manifest);
  return { status: 'prepared', output, cases: manifest.cases.map(({ id, expected, staticChecks }) => ({ id, expected, staticChecks })), nativeRuns: 0 };
}

function loadPrepared(directory) {
  const root = within(allowed, directory); assert(lstatSync(root).isDirectory() && !lstatSync(root).isSymbolicLink());
  const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8')); assert.equal(manifest.suite, suite);
  return { root, manifest };
}

// Only this function touches the native IPC; invoke must come from the authorized host, not a fake transport.
// It returns promptly after starting the genuine run. Poll separately, preserving every real response as evidence.
export async function runNativeIpc(invoke, { projectRoot, baseUrl, caseId, requestId }) {
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  check(/^http:\/\/127\.0\.0\.1:[1-9][0-9]*$/.test(baseUrl), 'Only explicit loopback fixture endpoints are accepted');
  check(await invoke('smoke_should_run', {}) === true, 'Native host must be in SMOKE mode');
  const sdk = await invoke('sdk_list', {});
  check(sdk.some(row => row.id === 'claude' && row.enabled && row.installState === 'installed'), 'Explicit staged Claude/protocol fixture must be available');
  await invoke('set_setting', { key: 'memory.extract.enabled', value: '0' });
  await invoke('set_setting', { key: 'chat.title.semantic.enabled', value: '0' });
  const model = 'reverse-native-fixture';
  const provider = await invoke('provider_save', { draft: { id: null, name: `Native loopback fixture ${caseId}`, protocol: 'anthropic', apiMode: 'Anthropic', disabled: false, headersJson: null,
    keys: [{ id: null, alias: 'synthetic fixture only', secret: 'synthetic-not-a-real-credential', enabled: true, protocol: '', models: [] }],
    endpoints: [{ id: null, protocol: 'anthropic', baseUrl, enabled: true }],
    models: [{ id: null, modelId: model, displayName: model, text: true, vision: false, imageGen: false, efforts: {}, defaultEffort: null, contextWindow: 128000, maxTokens: 8192 }] } });
  await invoke('set_setting', { key: 'chat.lastModel', value: JSON.stringify({ providerId: provider, modelId: model }) });
  const project = await invoke('create_project', { name: `Native reverse fixture ${caseId}`, kind: 'code', rootUri: projectRoot });
  await invoke('orchestration_authorize', { projectId: project.id, enabled: true, reason: 'Owned synthetic source and loopback-only deterministic CLI/model fixture' });
  const draft = await invoke('orchestration_reverse_default', { projectId: project.id });
  const def = draft.definition;
  check(draft.templateVersion === 4 && def.nodes.length === 18 && def.edges.length === 24, 'Candidate does not expose the genuine 18-node reverse v4 default');
  check(def.nodes.some(node => node.id === 'start' && node.config.templateRef === 'reverse' && node.config.templateVersion === 4 && node.config.reverseAugmentationVersion === 1), 'Missing reverse v4 start marker');
  def.nodes.find(node => node.type === 'start').config.reverseMode = 'source-only';
  check(def.nodes.filter(node => node.type === 'review').every(node => node.config.reviewInputMode === 'restricted_artifact_read'), 'Restricted review default is absent');
  const issues = await invoke('orchestration_flow_validate', { definition: def });
  check(issues.length === 0, `Default graph rejected: ${JSON.stringify(issues)}`);
  const saved = await invoke('orchestration_flow_save', { input: { projectId: project.id, scope: 'code', id: null, name: `IPC default reverse ${caseId}`, description: 'Deterministic fixture of the unmodified native default; not semantic quality evidence', revision: 0, definition: def } });
  const target = { projectId: project.id, flowId: saved.id };
  const published = await invoke('orchestration_flow_publish', { ...target, revision: saved.revision });
  const plan = await invoke('orchestration_plan_prepare', target);
  check((plan.blockers ?? []).length === 0, `Plan blocked: ${JSON.stringify(plan.blockers)}`);
  check(plan.sourceScope?.fileCount > 0 && !plan.sourceScope.truncated, 'Source inventory is empty or truncated');
  const run = await invoke('orchestration_run_now', { ...target, requestId, planHash: plan.planHash, sourceScopeHash: plan.sourceScope.manifestHash, sourceConsent: true });
  return { status: 'started-not-verified', caseId, projectId: project.id, flowId: saved.id, runId: run.id, draft, saved, published, plan, run };
}

export function stageCandidate({ prepared, candidate, cliExe, nodeExe = process.execPath, serviceUrl }) {
  const { root: fixtureRoot, manifest } = loadPrepared(prepared);
  assert(/^http:\/\/127\.0\.0\.1:[1-9][0-9]*$/.test(serviceUrl), 'Start the loopback service first');
  for (const file of [candidate, cliExe, nodeExe]) assert(isAbsolute(file) && lstatSync(file).isFile(), 'Explicit candidate, CLI and Node files are required');
  const protocolResources = verifyV4ProtocolResources(cliExe);
  const root = mkdtempSync(join(tmpdir(), `${suite}-`));
  for (const dir of ['data', 'home', 'roaming', 'local', 'temp', 'cli', 'codex', 'claude', 'xdg', 'projects']) mkdirSync(join(root, dir));
  const exe = join(root, 'NativeReverseCandidate.exe'); copyFileSync(candidate, exe);
  copyFileSync(cliExe, join(root, 'cli', 'claude.exe'));
  copyFileSync(nodeExe, join(root, 'cli', 'node.exe'));
  for (const name of ['protocol-cli.mjs', 'protocol-v4-contract.mjs']) {
    copyFileSync(join(dirname(realpathSync(cliExe)), name), join(root, 'cli', name));
    assert.equal(hash(readFileSync(join(root, 'cli', name))), protocolResources[name], 'Staged v4 protocol resource changed');
  }
  save(join(root, 'data', 'semantic-model', '.disabled'), 'native fixture: no semantic model download\n');
  for (const row of manifest.cases) {
    const fixture = JSON.parse(readFileSync(row.fixture, 'utf8'));
    assert(['frontend-only', 'backend-only', 'mixed'].includes(fixture.id));
    verifyPreparedCase(fixture);
    for (const [path, content] of Object.entries(fixture.sourceFiles)) {
      assert(!isAbsolute(path) && path.startsWith('src/') && !path.includes('..') && !path.includes('\\'), 'Only source-only fixture paths may be staged');
      save(join(root, 'projects', fixture.id, path), content);
    }
  }
  const env = {};
  for (const key of ['SystemRoot', 'WINDIR', 'COMSPEC', 'PATHEXT', 'PROCESSOR_ARCHITECTURE', 'NUMBER_OF_PROCESSORS']) if (process.env[key]) env[key] = process.env[key];
  Object.assign(env, { PATH: `${join(root, 'cli')};${process.env.SystemRoot}\\System32;${process.env.SystemRoot}\\System32\\WindowsPowerShell\\v1.0`,
    HOME: join(root, 'home'), USERPROFILE: join(root, 'home'), APPDATA: join(root, 'roaming'), LOCALAPPDATA: join(root, 'local'), TEMP: join(root, 'temp'), TMP: join(root, 'temp'),
    CODEX_HOME: join(root, 'codex'), CLAUDE_CONFIG_DIR: join(root, 'claude'), XDG_CONFIG_HOME: join(root, 'xdg'),
    TAURI_SMOKE: '1', SMOKE_KEEP_DB: '1', SMOKE_REVERSE_COVERAGE_SUITE: '1', SMOKE_MOCKBIN: join(root, 'cli'), WEBVIEW2_USER_DATA_FOLDER: join(root, 'webview'),
    HTTP_PROXY: `${serviceUrl}/deny`, HTTPS_PROXY: `${serviceUrl}/deny`, ALL_PROXY: `${serviceUrl}/deny`, NO_PROXY: '127.0.0.1,localhost',
    REVERSE_NATIVE_FIXTURE_ROOT: fixtureRoot, REVERSE_NATIVE_FIXTURE_SERVICE: serviceUrl,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', DISABLE_AUTOUPDATER: '1', DISABLE_TELEMETRY: '1', CI: '1' });
  const staged = { suite, status: 'prepared-staged-not-launched', root, candidate: exe, candidateSha256: hash(readFileSync(candidate)), cliSourceSha256: hash(readFileSync(cliExe)), protocolVersion: 'v4-augmentation', protocolResources, fixtureRoot,
    env, cwd: root, expectedDb: join(root, 'data', 'db', 'workbench-smoke.db'),
    blockers: ['Launch only after candidate build is approved.', 'Candidate must include the exact double-gated smoke suite and config command.', 'All three source-only fixtures staged; no default data/production pointers have been copied.', 'Protocol stand-in is Claude only, never a real Claude/Codex capability claim.'] };
  save(join(root, '.reverse-native-fixture-owned.json'), { suite, root, candidateSha256: staged.candidateSha256 });
  save(join(root, 'stage.json'), staged);
  return staged;
}

export async function inspectNativeDb(root, runId) {
  const owned = JSON.parse(readFileSync(join(root, '.reverse-native-fixture-owned.json'), 'utf8'));
  assert.equal(owned.suite, suite); assert.equal(realpathSync(owned.root), realpathSync(root));
  const file = within(root, join(root, 'data', 'db', 'workbench-smoke.db'));
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const run = db.prepare('SELECT id,projectId,flowId,versionId,status,reason,inputSnapshotsJson FROM orchestration_run WHERE id=?').get(runId); assert(run, 'No native run evidence');
    const version = db.prepare('SELECT definitionJson,definitionHash FROM orchestration_flow_version WHERE id=?').get(run.versionId);
    const def = JSON.parse(version.definitionJson); assert.equal(def.nodes.length, 18);
    const nodes = db.prepare('SELECT nodeId,type,status,attempt,failureClass,reason,artifactJson,consumedJson FROM orchestration_node_run WHERE runId=? ORDER BY nodeId,attempt').all(runId);
    const reviews = db.prepare('SELECT id,phase,verdict,stateJson FROM orchestration_review_session WHERE runId=?').all(runId);
    const events = db.prepare('SELECT eventType,payloadJson FROM orchestration_event WHERE runId=? ORDER BY seq').all(runId);
    return { suite, status: 'observed-not-auto-accepted', database: file, run, versionHash: version.definitionHash, nodes, reviews, events,
      nextChecks: ['Read actual requirements via read_requirements and verify expected E/F/S counts/parent links.', 'Read registered PRD/LLD/DB/UI files and host readback receipts.', 'Check required artifact reads and source snapshot bindings; a succeeded terminal alone does not prove them.', 'Verify source file hashes unchanged and no production workbench.db exists.'] };
  } finally { db.close(); }
}

export async function startFixtureService(prepared) {
  const { root, manifest } = loadPrepared(prepared);
  const cases = manifest.cases.map(row => JSON.parse(readFileSync(row.fixture, 'utf8')));
  const requests = [];
  const server = createServer(async (req, res) => {
    try {
      assert(req.socket.remoteAddress === '127.0.0.1' || req.socket.remoteAddress === '::ffff:127.0.0.1');
      assert(/^127\.0\.0\.1:[0-9]+$/.test(req.headers.host ?? ''));
      let text = ''; for await (const bytes of req) { text += bytes; assert(Buffer.byteLength(text) < 4 * 1024 * 1024); }
      if (req.method !== 'POST' || !['/fixture-cli', '/v1/messages', '/messages'].includes(req.url)) { res.writeHead(403); res.end('LOOPBACK_FIXTURE_ONLY'); return; }
      const body = JSON.parse(text || '{}');
      requests.push({ route: req.url, time: new Date().toISOString(), caseId: body.caseId ?? null, bytes: Buffer.byteLength(text), note: 'Only synthetic request metadata; no credentials stored' });
      if (req.url === '/fixture-cli') {
        const fixture = cases.find(item => item.id === body.caseId); assert(fixture, 'Unknown synthetic case');
        const value = fixture.nodes[body.nodeId]; assert(value !== undefined, 'Unknown fixture producer');
        res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ suite, mode: 'deterministic-protocol-cli', value, referenceScan: fixture.nodes.scan })); return;
      }
      // Optional installed Claude route. It never grants tools; actual CLI catalog determines available operations.
      const prompt = JSON.stringify([body.system ?? '', body.messages?.find(row => row.role === 'user')?.content ?? '']);
      const fixture = cases.find(item => prompt.includes(marker(item.id)));
      const tools = body.tools ?? [];
      const uses = (body.messages ?? []).flatMap(row => Array.isArray(row.content) ? row.content : []).filter(row => row.type === 'tool_use');
      let action = null, final;
      if (prompt.includes('你是独立评审成员')) {
        // Real CLI restricted MCP exercise belongs to agent996. Host-integrated loopback wiring is prepared, not claimed.
        throw new Error('REAL_CLI_REVIEW_REQUIRES_AGENT996_VERIFIED_ADAPTER: use protocol CLI fixture for host-only run or integrate the verified list/read fixture before real-CLI execution');
      } else {
        assert(fixture, 'Model prompt must expose its synthetic case marker through frozen source context; do not guess a workspace');
        const nodeId = prompt.includes('surface_inventory') ? 'scan' : prompt.includes('requirements_candidate') ? 'extract'
          : facets.map(facet => `evidence-${facet}`).find(id => prompt.includes(`nodeId:\\"${id}`) || prompt.includes(`nodeId:"${id}`))
          ?? ['prd', 'lld', 'db', 'ui'].find(id => prompt.includes(`仅生成 ${id.toUpperCase()}`)) ?? 'summary';
        const value = fixture.nodes[nodeId];
        if (Array.isArray(value)) {
          const writeTool = tools.find(tool => tool.name === 'Write'); assert(writeTool, 'Installed CLI Write tool not advertised');
          const system = (Array.isArray(body.system) ? body.system.map(row => row.text ?? '').join('\n') : String(body.system ?? ''));
          const cwd = system.match(/(?:Working directory|cwd):\s*([^\r\n<]+)/i)?.[1]?.trim(); assert(cwd && isAbsolute(cwd), 'No verified absolute CLI workspace in system context');
          const next = value.findIndex((_, i) => !uses.some(use => use.name === writeTool.name && use.input?.file_path === join(cwd, '.nestcraft-output', `page-${String(i + 1).padStart(3, '0')}.json`)));
          if (next >= 0) action = { name: writeTool.name, input: { file_path: join(cwd, '.nestcraft-output', `page-${String(next + 1).padStart(3, '0')}.json`), content: JSON.stringify(value[next]) } };
          else final = 'Synthetic candidate pages written; host must validate actual receipts.';
        } else final = typeof value === 'string' ? value : JSON.stringify(value);
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const send = value => res.write(`event: ${value.type}\ndata: ${JSON.stringify(value)}\n\n`);
      send({ type: 'message_start', message: { id: `msg_fixture_${requests.length}`, type: 'message', role: 'assistant', model: body.model, content: [], usage: { input_tokens: 10, output_tokens: 0 }, stop_reason: null, stop_sequence: null } });
      send({ type: 'content_block_start', index: 0, content_block: action ? { type: 'tool_use', id: `call_fixture_${requests.length}`, name: action.name, input: {} } : { type: 'text', text: '' } });
      send({ type: 'content_block_delta', index: 0, delta: action ? { type: 'input_json_delta', partial_json: JSON.stringify(action.input) } : { type: 'text_delta', text: final } });
      send({ type: 'content_block_stop', index: 0 });
      send({ type: 'message_delta', delta: { stop_reason: action ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } });
      send({ type: 'message_stop' }); res.end();
    } catch (error) { if (!res.headersSent) res.writeHead(422, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: String(error), status: 'fixture-protocol-blocked-not-a-pass' })); }
  });
  server.on('connect', (_req, socket) => socket.end('HTTP/1.1 403 Loopback fixture only\r\n\r\n'));
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  return { server, baseUrl: `http://127.0.0.1:${server.address().port}`, requests, prepared: root };
}

export async function launchNativeCandidate(options) {
  // Opt-in launch only. No candidate/path fallback, no frontend server, no browser automation or Cargo.
  assert(options.allowLaunch === true, 'Explicit --allow-launch is required');
  const service = await startFixtureService(options.prepared);
  let child;
  const evidenceRoot = join(loadPrepared(options.prepared).root, `native-run-${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`);
  mkdirSync(evidenceRoot);
  const result = { suite, status: 'started-unverified', evidenceRoot, fixtureService: service.baseUrl, notes: ['Protocol CLI stand-in, not real model/CLI capability or semantic quality evidence'], reports: [] };
  try {
    const staged = stageCandidate({ ...options, serviceUrl: service.baseUrl });
    result.stage = staged;
    const stderr = [];
    child = spawn(staged.candidate, [], { cwd: staged.cwd, env: staged.env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', () => {});
    child.stderr.on('data', bytes => { if (stderr.length < 200) stderr.push(bytes.toString()); });
    child.on('error', error => { result.launchError = String(error); });
    const reportFile = join(staged.root, 'data', 'logs', 'smoke-report.md');
    const deadline = Date.now() + 20 * 60 * 1000;
    let final;
    while (Date.now() < deadline) {
      if (existsSync(reportFile)) {
        const raw = readFileSync(reportFile, 'utf8');
        try {
          const current = JSON.parse(raw);
          if (current.suite === suite && current.endedAt) { final = current; break; }
        } catch { /* The live writer may be between writes. Do not call partial data a pass. */ }
      }
      if (result.launchError || child.exitCode !== null) throw new Error(result.launchError ?? `Native candidate exited before final suite report: ${child.exitCode}`);
      await new Promise(done => setTimeout(done, 300));
    }
    if (!final) throw new Error('Native suite final report deadline exceeded; no pass inferred');
    result.status = final.status;
    result.reports.push(final);
    for (const record of final.records ?? []) if (record.runId) {
      const db = await inspectNativeDb(staged.root, record.runId);
      save(join(evidenceRoot, `${record.caseId}-db.json`), db);
    }
    result.sourceHashes = {};
    for (const row of loadPrepared(options.prepared).manifest.cases) {
      const project = join(staged.root, 'projects', row.id);
      for (const [path, expected] of Object.entries(row.sourceHashes)) {
        const actual = hash(readFileSync(join(project, path)));
        assert.equal(actual, expected, `Synthetic source changed: ${row.id}/${path}`);
        result.sourceHashes[`${row.id}/${path}`] = actual;
      }
    }
    assert(!existsSync(join(staged.root, 'data', 'db', 'workbench.db')), 'Production database appeared in the isolated fixture root');
    save(join(evidenceRoot, 'native-report.json'), final);
    save(join(evidenceRoot, 'native-stderr.txt'), stderr.join(''));
  } catch (error) { result.status = 'failed-or-unverified'; result.error = String(error); }
  finally {
    // Only the process started by this invocation is stopped; never discover/kill a portable user instance.
    if (child?.pid && child.exitCode === null) child.kill();
    service.server.closeAllConnections(); await new Promise(done => service.server.close(done));
    save(join(evidenceRoot, 'result.json'), result);
  }
  return result;
}

const fullContractFile = join(repo, 'docs/Test/reverse-coverage-20261211/source-current-20261211/source-contract.json');
const fullContractHash = '360eb0917b77036f94cd021edb7d13053114229f4dbf4fea5b387e913b44b5a3';
const fullSourceHash = '6931fc16f23ffbd3a958afaf1fce38040cc9f4af441880fd785ffe101b350184';
const globalFullLedger = join(repo, 'docs/Test/reverse-coverage-20261211/full-experiment-slots');
function exclusiveReceipt(path, value) {
  const fd = openSync(path, 'wx');
  try { writeSync(fd, JSON.stringify(value, null, 2) + '\n'); fsyncSync(fd); } finally { closeSync(fd); }
}
function initFullLedger(directory) {
  if (!existsSync(directory)) mkdirSync(directory);
  assert(lstatSync(directory).isDirectory() && !lstatSync(directory).isSymbolicLink());
  const origin = join(directory, 'budget-origin.json');
  if (!existsSync(origin)) {
    assert(readdirSync(directory).length === 0, 'Missing budget origin must not reset existing receipts');
    exclusiveReceipt(origin, { suite, experimentId: 'reverse-coverage-full-20261211', maxSlots: 3, sourceContractSha256: fullContractHash });
  }
  const identity = JSON.parse(readFileSync(origin, 'utf8'));
  assert(identity.suite === suite && identity.maxSlots === 3 && identity.sourceContractSha256 === fullContractHash, 'Global experiment budget identity changed');
}
function reserveFullSlotAt(directory, receipt) {
  initFullLedger(directory);
  const lock = join(directory, '.reservation.lock');
  const fd = openSync(lock, 'wx');
  try {
    const occupied = [];
    for (let slot = 1; slot <= 3; slot++) {
      const reserved = join(directory, `slot-${String(slot).padStart(3, '0')}-reserved.json`);
      const journal = join(directory, `slot-${String(slot).padStart(3, '0')}-journal.json`);
      assert(existsSync(reserved) === existsSync(journal), 'Incomplete/deleted budget receipt cannot be silently reused');
      if (existsSync(reserved)) occupied.push(slot);
      else assert(!readdirSync(directory).some(name => name.startsWith(`slot-${String(slot).padStart(3, '0')}-`)), 'Orphan slot event cannot reset a reservation');
    }
    assert(occupied.every((slot, index) => slot === index + 1), 'Budget slot gap cannot be recycled');
    assert(occupied.length < 3, 'REVERSE_FULL_LIMIT_REACHED: fourth global reservation denied');
    const slot = occupied.length + 1;
    const value = { ...receipt, suite, slot, status: 'reserved', sourceContractSha256: receipt.sourceContractSha256 ?? fullContractHash, sourceFilesHash: receipt.sourceFilesHash ?? fullSourceHash, sourceViewAdmitted: receipt.sourceViewAdmitted === true, reservedAt: new Date().toISOString() };
    exclusiveReceipt(join(directory, `slot-${String(slot).padStart(3, '0')}-reserved.json`), value);
    exclusiveReceipt(join(directory, `slot-${String(slot).padStart(3, '0')}-journal.json`), { suite, slot, requestId: value.requestId, reservationSha256: hash(JSON.stringify(value)) });
    return value;
  } finally { closeSync(fd); unlinkSync(lock); }
}
export function augmentationContractRevision(sourceContract) {
  assert(isAbsolute(sourceContract), 'Absolute augmentation contract path required');
  const evidenceBase = join(repo, 'docs/Test/reverse-coverage-20261211');
  const local = relative(evidenceBase, resolve(sourceContract)).split(sep).join('/');
  const match = /^source-production-view\/v4-augmentation(?:-r(00[1-9]|01[0-6]))?\/source-contract\.json$/.exec(local);
  assert(match, 'Only fixed v4-augmentation or r001..r016 source contract paths are admitted');
  return match[1] ? Number(match[1]) : 0;
}
export function checkedAugmentationContractPath(sourceContract) {
  const revision = augmentationContractRevision(sourceContract);
  const evidenceBase = join(repo, 'docs/Test/reverse-coverage-20261211');
  let current = resolve(evidenceBase);
  assert.equal(realpathSync(current), current, 'Evidence root reparse denied');
  for (const part of relative(evidenceBase, resolve(sourceContract)).split(sep)) {
    current = join(current, part);
    assert(!lstatSync(current).isSymbolicLink() && realpathSync(current) === current, 'Augmentation contract reparse denied');
  }
  assert(lstatSync(current).isFile(), 'Source contract must be a regular file');
  return { file: current, revision };
}
export function verifyAugmentationRevisionMetadata(sourceContract, value) {
  const revision = augmentationContractRevision(sourceContract);
  if (revision === 0) assert(!Object.hasOwn(value, 'sourceRevision'), 'Original v4 must retain no revision field');
  else assert(Number.isInteger(value.sourceRevision) && value.sourceRevision === revision, 'Source revision metadata must match fixed r001..r016 path');
  return revision;
}
function fullSourceContract(sourceContract = fullContractFile, expectedHash = fullContractHash, experimentId) {
  assert(isAbsolute(sourceContract) && /^[a-f0-9]{64}$/.test(expectedHash), 'Explicit source contract path and coordinator SHA-256 required');
  assert(hash(readFileSync(fullContractFile)) === fullContractHash, 'Original 595-path identity baseline changed');
  const original = JSON.parse(readFileSync(fullContractFile, 'utf8'));
  const evidenceBase = join(repo, 'docs/Test/reverse-coverage-20261211');
  const file = within(evidenceBase, sourceContract);
  assert(hash(readFileSync(file)) === expectedHash, 'Explicit full source contract hash changed');
  const value = JSON.parse(readFileSync(file, 'utf8'));
  assert(value.schemaVersion === 'reverse-coverage/1' && value.files.length > 0 && typeof value.currentFilesHash === 'string');
  assert(isAbsolute(value.root)); within(evidenceBase, value.root);
  if (experimentId === EXPERIMENT_ID) {
    assert.equal(checkedAugmentationContractPath(file).file, resolve(file), 'New experiment requires the admitted fixed-family coordinator v4 freeze');
    verifyAugmentationRevisionMetadata(file, value);
    assert.equal(new Set(value.files.map(row => row.path)).size, value.files.length, 'Duplicate source paths');
  } else {
    assert.equal(value.files.length, 595);
    assert.deepEqual(value.files.map(row=>row.path), original.files.map(row=>row.path), 'Safe view cannot delete/reorder the 595-path denominator');
    assert.deepEqual(value.files.map(row=>row.lines), original.files.map(row=>row.lines), 'Safe view must preserve original line coordinates');
  }
  const identities = hash(JSON.stringify(value.files.map(({ path, sha256 }) => ({ path, sha256 }))));
  assert(value.currentFilesHash === `sha256:${identities}`, 'Full source ledger identity mismatch');
  return { ...value, admittedContractHash: expectedHash, admittedFilesHash: identities };
}
function checkedListedSource(root, row) {
  const path = row.path;
  assert(typeof path === 'string' && path && !isAbsolute(path) && !path.includes('\\') && !path.includes(':') && !path.split('/').some(part => !part || part === '.' || part === '..'), 'Listed source path invalid');
  let current = resolve(root); assert(realpathSync(current) === current, 'Source root reparse denied');
  for (const part of path.split('/')) { current = join(current, part); assert(!lstatSync(current).isSymbolicLink() && realpathSync(current) === current, 'Listed source reparse denied'); }
  assert(lstatSync(current).isFile());
  const bytes = readFileSync(current); assert(bytes.length === row.bytes && `sha256:${hash(bytes)}` === row.sha256, `Listed source hash changed: ${path}`); return bytes;
}
export function prepareFullExperiment({ candidate, cliExe, sourceContract = fullContractFile, sourceContractSha256 = fullContractHash, sourceViewAdmitted = false, experimentId, generationMode = 'source-only', seedPath, model = 'group/free-model', amendmentId, amendmentSha256 }) {
  assert(!experimentId || experimentId === EXPERIMENT_ID, 'Only the explicit new experiment identity is supported');
  assert(['source-only', 'augment-existing'].includes(generationMode));
  assert(experimentId || (generationMode === 'source-only' && !seedPath), 'Legacy no-A mode cannot acquire augmentation inputs');
  const route = verifyModelAmendment({ model, endpoint: augmentationBudget.endpoint, amendmentId, amendmentSha256 });
  assert(!route.amendmentId || experimentId === EXPERIMENT_ID, 'Model amendment requires original experiment');
  const source = fullSourceContract(sourceContract, sourceContractSha256, experimentId);
  assert(!sourceViewAdmitted || sourceContractSha256 !== fullContractHash, 'Original raw182-UNKNOWN source is prepared-only, not a reviewed safe view');
  for (const file of [candidate, cliExe]) assert(isAbsolute(file) && lstatSync(file).isFile(), 'Explicit candidate and real Claude executable required for full preparation');
  const cliHash = hash(readFileSync(cliExe));
  assert(cliHash !== '278946048e0797284f201223ab1c8f8a63412bff4d46cbca0e47b6ba84d06949', 'Full mode cannot use the protocol CLI stand-in');
  const root = mkdtempSync(join(tmpdir(), 'reverse-native-full-prepared-'));
  for (const directory of ['data','home','roaming','local','temp','cli','projects/mixed','codex','claude','xdg']) mkdirSync(join(root,directory), { recursive: true });
  const exe = join(root, 'NativeReverseCandidate.exe'); copyFileSync(candidate, exe); copyFileSync(cliExe, join(root, 'cli/claude.exe'));
  const candidateSha256 = hash(readFileSync(candidate));
  for (const row of source.files) { const bytes = checkedListedSource(source.root, row); save(join(root,'projects/mixed',row.path),bytes); assert(`sha256:${hash(readFileSync(join(root,'projects/mixed',row.path)))}` === row.sha256, 'Source copy changed bytes'); }
  const minimal = source.files.map(({ path, sha256, bytes }) => ({ path, sha256, bytes }));
  save(join(root,'.reverse-full-source-manifest.json'), { sourceContractSha256: source.admittedContractHash, sourceFilesHash: source.admittedFilesHash, sourceViewAdmitted, files: minimal, policy: sourceViewAdmitted ? `Coordinator admitted line-preserving safe view; all ${source.files.length} fixed contract paths preserved; no A input` : 'inline test policy182 UNKNOWN, prepared-only, no source text removal, no A input' });
  save(join(root,'.reverse-native-fixture-owned.json'), { suite, root, candidateSha256 });
  save(join(root,'data/semantic-model/.disabled'),'full experiment: no semantic model download\n');
  let seedSha256 = hash('[]');
  if (experimentId && generationMode === 'augment-existing') {
    assert(seedPath && isAbsolute(seedPath), 'Explicit historical T0 seed required');
    const seed = JSON.parse(readFileSync(seedPath, 'utf8'));
    assert(seed.kind === 'historical-platform-requirements-seed' && seed.provenance?.runId && seed.documents?.length === 60, 'Real historical 6/20/34 seed required');
    seedSha256 = hash(readFileSync(seedPath)); save(join(root, '.reverse-t0-seed.json'), seed);
  }
  const prepared = { suite, mode: 'real-model-experiment', ...(experimentId ? { experimentId, generationMode, seedSha256 } : {}), status: 'prepared-not-executed', ownedRoot: root, candidate: exe, candidateSha256, cliSha256: cliHash,
    sourceContractSha256: source.admittedContractHash, sourceFilesHash: source.admittedFilesHash, sourceViewAdmitted, fileCount: source.files.length, byteCount: minimal.reduce((sum,row)=>sum+row.bytes,0),
    ...route, maxMinutes: 120, parallelism: 2, maxGlobalSlots: 3,
    inputs: [`Only ${source.files.length} listed production source files copied; original source root and A paths are not process inputs`],
    key: 'Real key remains only in the parent ephemeral relay memory; REVERSE_NATIVE_FULL_KEY contains only a local placeholder, never an upstream credential',
    executionGate: 'Same exact candidate must first pass all three fixture cases; preparation and validation do not reserve a slot, spawn or call a model' };
  save(join(root,'full-prepare.json'),prepared);
  mkdirSync(allowed,{recursive:true}); const evidence = join(allowed,`full-prepared-${new Date().toISOString().replace(/[:.]/g,'-')}`); mkdirSync(evidence); save(join(evidence,'prepared.json'),prepared);
  return { ...prepared, evidence };
}
function verifiedFixtureReceipt(file, candidateSha256) {
  assert(isAbsolute(file)); const path = within(allowed, file); const result = JSON.parse(readFileSync(path,'utf8'));
  assert(result.status === 'host-fixture-checks-passed-not-semantic-acceptance' && result.stage?.candidateSha256 === candidateSha256, 'Same-candidate three-fixture success required before any full execution');
  assert(result.reports?.length === 1 && result.reports[0].records?.length === 3 && result.reports[0].records.every(record=>record.status === 'host-fixture-checks-passed-not-semantic-acceptance'), 'Three fixture cases have not all passed');
  return path;
}
export function validateFullPreparation({ ownedRoot, fixtureReceipt, versionId, versionSha256 }) {
  const root = realpathSync(ownedRoot); assert(lstatSync(root).isDirectory());
  const prepared = JSON.parse(readFileSync(join(root,'full-prepare.json'),'utf8'));
  assert(prepared.suite === suite && realpathSync(prepared.ownedRoot) === root && prepared.mode === 'real-model-experiment');
  const route = verifyModelAmendment(prepared);
  assert(prepared.maxMinutes === 120 && prepared.parallelism === 2 && prepared.maxGlobalSlots === 3, 'Prepared budget changed');
  assert(!route.amendmentId || prepared.experimentId === EXPERIMENT_ID, 'Model amendment requires original experiment');
  assert(hash(readFileSync(join(root,'NativeReverseCandidate.exe'))) === prepared.candidateSha256);
  const source = JSON.parse(readFileSync(join(root,'.reverse-full-source-manifest.json'),'utf8'));
  assert(source.files.length === prepared.fileCount && (prepared.experimentId === EXPERIMENT_ID || source.files.length === 595) && source.sourceContractSha256 === prepared.sourceContractSha256 && source.sourceFilesHash === prepared.sourceFilesHash);
  if (prepared.experimentId) {
    assert.equal(prepared.experimentId, EXPERIMENT_ID);
    assert.equal(prepared.seedSha256, prepared.generationMode === 'augment-existing' ? hash(readFileSync(join(root, '.reverse-t0-seed.json'))) : hash('[]'));
  }
  assert(hash(JSON.stringify(source.files.map(({path,sha256})=>({path,sha256})))) === source.sourceFilesHash, 'Prepared source view identity changed');
  for (const row of source.files) checkedListedSource(join(root,'projects/mixed'), row);
  assert(!existsSync(join(root,'storage-root.txt')) && !existsSync(join(root,'data/db/workbench.db')));
  const hasVersion = versionId !== undefined || versionSha256 !== undefined;
  assert(!hasVersion || prepared.experimentId === EXPERIMENT_ID, 'Legacy full experiment cannot select candidate versions');
  let gate = 'not-provided-blocked'; if(fixtureReceipt) { verifiedFixtureReceipt(fixtureReceipt, prepared.candidateSha256); gate = 'same-candidate-fixture-passed'; }
  if (hasVersion) assert(fixtureReceipt, 'Candidate version requires its reviewed fixture receipt');
  if (prepared.experimentId && fixtureReceipt) {
    const origin = readOrigin();
    verifyCandidateVersion({ ...prepared, ownedRoot: root, fixtureReceipt, versionId, versionSha256, aSha256: origin.aSha256, t0Sha256: origin.t0Sha256 });
  }
  return { suite, status: 'prepared-source-validated-not-executed', ...route, ownedRoot: root, candidateSha256: prepared.candidateSha256, sourceContractSha256: prepared.sourceContractSha256, sourceFilesHash: prepared.sourceFilesHash, sourceViewAdmitted: source.sourceViewAdmitted === true, files: source.files.length, ...(prepared.experimentId ? { experimentId: prepared.experimentId, generationMode: prepared.generationMode, seedSha256: prepared.seedSha256, ...(hasVersion ? { versionId, versionSha256 } : {}) } : {}), fixtureGate: gate, fullSlotsReserved: 0, modelRequests: 0, spawned: false };
}
export function fullLedgerSelfTest() {
  mkdirSync(allowed,{recursive:true}); const out=join(allowed,`full-ledger-test-${new Date().toISOString().replace(/[:.]/g,'-')}`);mkdirSync(out);const ledger=join(out,'isolated-test-ledger');
  const slots=[];for(let i=0;i<3;i++)slots.push(reserveFullSlotAt(ledger,{ownedRoot:`synthetic-root-${i}`,requestId:`test-${i}`,candidateSha256:'synthetic-candidate'}).slot);
  assert.deepEqual(slots,[1,2,3]);assert.throws(()=>reserveFullSlotAt(ledger,{requestId:'fourth-new-host'}),/fourth global reservation denied/);
  const lock=join(ledger,'.reservation.lock');exclusiveReceipt(lock,{test:true});assert.throws(()=>reserveFullSlotAt(ledger,{requestId:'concurrent'}));unlinkSync(lock);
  const receipt={status:'isolated-ledger-tests-passed',slots,checks:['exclusive atomic reservation','new owned roots share three slots','fourth global slot refused','concurrent lock refused'],realLedger:globalFullLedger+' untouched',fullSpawns:0,modelRequests:0};save(join(out,'receipt.json'),receipt);return{...receipt,evidence:out};
}
export function verifyNativeRelayInputs(env, binding = {}) {
  const route = verifyModelAmendment({ model: env.REVERSE_NATIVE_FULL_MODEL, endpoint: env.REVERSE_NATIVE_FULL_ENDPOINT, ...binding });
  assert(env.REVERSE_NATIVE_FULL_MODEL === route.model && env.REVERSE_NATIVE_FULL_ENDPOINT === route.endpoint, 'Canonical full upstream/model required');
  assert(/^reverse-relay-placeholder-[a-f0-9]{64}$/.test(env.REVERSE_NATIVE_FULL_KEY ?? ''), 'Only an ephemeral local relay placeholder may enter the native process');
  const url = new URL(env.REVERSE_NATIVE_KEY_RELAY_URL ?? '');
  assert(url.protocol === 'http:' && url.hostname === '127.0.0.1' && /^[1-9][0-9]*$/.test(url.port) && Number(url.port) <= 65535 && Number(url.port) !== 3425 && !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash, 'Explicit ephemeral loopback key relay URL required');
  return { relayUrl: url.origin, placeholderOnly: true };
}
export async function launchFullExperiment({ ownedRoot, fixtureReceipt, allowFullExperiment, versionId, versionSha256, abort }) {
  assert(allowFullExperiment===true,'Future explicit --allow-full-experiment required');
  assert(!abort?.aborted, 'Full execution aborted before reservation');
  const checked=validateFullPreparation({ownedRoot,fixtureReceipt,versionId,versionSha256});assert(checked.fixtureGate==='same-candidate-fixture-passed');assert(checked.sourceViewAdmitted===true && checked.sourceContractSha256!==fullContractHash,'Reviewed line-preserving safe-view admission required; original UNKNOWN raw source is prepare-only');
  const route = verifyModelAmendment(checked);
  const relayInput = verifyNativeRelayInputs(process.env, route);
  const root=checked.ownedRoot;const prepared=JSON.parse(readFileSync(join(root,'full-prepare.json'),'utf8'));const requestId=randomUUID();
  const binding = {...route,ownedRoot:root,requestId,candidateSha256:checked.candidateSha256,sourceContractSha256:checked.sourceContractSha256,sourceFilesHash:checked.sourceFilesHash,sourceViewAdmitted:checked.sourceViewAdmitted,fixtureReceipt:verifiedFixtureReceipt(fixtureReceipt,checked.candidateSha256)};
  const newOrigin = checked.experimentId ? readOrigin() : null;
  const reservation = newOrigin ? reserveAugmentationSlot({ ...binding, ...(checked.versionId ? { versionId: checked.versionId, versionSha256: checked.versionSha256 } : {}), generationMode: checked.generationMode, seedSha256: checked.seedSha256, aSha256: newOrigin.aSha256, t0Sha256: newOrigin.t0Sha256 }) : reserveFullSlotAt(globalFullLedger, binding);
  const ledger = newOrigin ? augmentationLedger : globalFullLedger;
  const slot=`slot-${String(reservation.slot).padStart(3,'0')}`;let child;const out=join(allowed,`full-run-${slot}-${new Date().toISOString().replace(/[:.]/g,'-')}`);mkdirSync(out);
  const result={suite,mode:'real-model-experiment',...route,...(newOrigin ? {experimentId: EXPERIMENT_ID, reverseMode: checked.generationMode, seedSha256: checked.seedSha256, ...(checked.versionId ? {versionId: checked.versionId, versionSha256: checked.versionSha256} : {})} : {}),status:'reserved',slot:reservation.slot,requestId,ownedRoot:root,candidateSha256:checked.candidateSha256,sourceContractSha256:checked.sourceContractSha256,sourceFilesHash:checked.sourceFilesHash};
  try{
    exclusiveReceipt(join(ledger,`${slot}-started.json`),{suite,slot:reservation.slot,requestId,startedAt:new Date().toISOString(),ownedRoot:root});
    const env={};for(const key of ['SystemRoot','WINDIR','COMSPEC','PATHEXT','PROCESSOR_ARCHITECTURE','NUMBER_OF_PROCESSORS'])if(process.env[key])env[key]=process.env[key];
    Object.assign(env,{PATH:`${join(root,'cli')};${process.env.SystemRoot}\\System32;${process.env.SystemRoot}\\System32\\WindowsPowerShell\\v1.0`,HOME:join(root,'home'),USERPROFILE:join(root,'home'),APPDATA:join(root,'roaming'),LOCALAPPDATA:join(root,'local'),TEMP:join(root,'temp'),TMP:join(root,'temp'),CODEX_HOME:join(root,'codex'),CLAUDE_CONFIG_DIR:join(root,'claude'),XDG_CONFIG_HOME:join(root,'xdg'),
      TAURI_SMOKE:'1',SMOKE_KEEP_DB:'1',SMOKE_REVERSE_COVERAGE_SUITE:'1',REVERSE_NATIVE_MODE:'real-model-experiment',REVERSE_NATIVE_FULL_ENDPOINT:'http://127.0.0.1:3425',REVERSE_NATIVE_FULL_MODEL:route.model,...(route.amendmentId ? {REVERSE_NATIVE_MODEL_AMENDMENT_ID:route.amendmentId,REVERSE_NATIVE_MODEL_AMENDMENT_SHA256:route.amendmentSha256} : {}),REVERSE_NATIVE_FULL_KEY:process.env.REVERSE_NATIVE_FULL_KEY,REVERSE_NATIVE_KEY_RELAY_URL:relayInput.relayUrl,REVERSE_NATIVE_FULL_SLOT:String(reservation.slot),REVERSE_NATIVE_FULL_REQUEST_ID:requestId,...(newOrigin ? {REVERSE_NATIVE_EXPERIMENT_ID:EXPERIMENT_ID,REVERSE_NATIVE_GENERATION_MODE:checked.generationMode} : {}),WEBVIEW2_USER_DATA_FOLDER:join(root,'webview'),CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:'1',CLAUDE_CODE_DISABLE_AUTO_MEMORY:'1',DISABLE_AUTOUPDATER:'1',DISABLE_TELEMETRY:'1',CI:'1'});
    const errors=[];child=spawn(join(root,'NativeReverseCandidate.exe'),[],{cwd:root,env,windowsHide:true,stdio:['ignore','pipe','pipe']});child.stdout.on('data',()=>{});child.stderr.on('data',bytes=>{if(errors.length<200)errors.push(bytes.toString().replaceAll(process.env.REVERSE_NATIVE_FULL_KEY,'<REDACTED>'));});
    const reportFile=join(root,'data/logs/smoke-report.md');const deadline=Date.now()+125*60000;
    while(Date.now()<deadline){if(abort?.aborted)throw Error('Full execution aborted; only owned native process will be stopped');if(existsSync(reportFile)){try{const report=JSON.parse(readFileSync(reportFile,'utf8'));if(report.mode==='real-model-experiment' && report.endedAt){result.report=report;result.status=report.status;break;}}catch{}}if(child.exitCode!==null)throw Error('Full host exited before final report');await new Promise(done=>setTimeout(done,1000));}
    if(!result.report)throw Error('Full host/report deadline exceeded; result unknown');
    save(join(out,'stderr.txt'),errors.join(''));
  }catch(error){result.status='failed-or-unverified';result.error=String(error).replaceAll(process.env.REVERSE_NATIVE_FULL_KEY,'<REDACTED>');}
  finally{if(child?.pid&&child.exitCode===null)child.kill();exclusiveReceipt(join(ledger,`${slot}-finished.json`),{suite,slot:reservation.slot,requestId,status:result.status,...(newOrigin ? {experimentId:EXPERIMENT_ID,allocatedGenerationMs:7200000} : {}),finishedAt:new Date().toISOString(),evidence:out});save(join(out,'result.json'),result);}
  return {...result,evidence:out};
}

export function prepareHistoricalSeed(output) {
  assert(isAbsolute(output)); assert(!existsSync(output), 'Fresh output file required');
  const input = join(repo, 'docs/Test/ipc-v3-20261210/orchestration/memory-refactor/run_full.json');
  const bytes = readFileSync(input); const run = JSON.parse(bytes);
  assert.equal(run.id, 'flowrun-ce6849888e46461b860016c4ce50da14');
  const node = run.nodes.find(item => item.nodeId === 'extract'); assert.equal(node.status, 'succeeded');
  const result = JSON.parse(node.output); const documents = result.requirements;
  assert.equal(documents.length, 60);
  assert.deepEqual(['epic','feature','story'].map(kind => documents.filter(row => row.kind === kind).length), [6,20,34]);
  for (const row of documents) assert.equal(`sha256:${hash(Buffer.from(row.content))}`, row.documentHash, 'Historical body exact hash mismatch');
  const seed = { kind: 'historical-platform-requirements-seed', schemaVersion: 1, provenance: { input, inputSha256: hash(bytes), runId: run.id, projectId: run.projectId, nodeRunId: node.id, attempt: node.attempt, scope: 'Historical real reverse candidate bodies; not copied from evaluation A; original failed review state preserved', nativeStatus: run.status }, documents };
  save(output, seed); return { output, sha256: hash(readFileSync(output)), counts: [6,20,34], networkRequests: 0 };
}

async function main() {
  const [mode = 'prepare', ...args] = process.argv.slice(2);
  const option = name => { const i = args.indexOf(`--${name}`); return i < 0 ? undefined : args[i + 1]; };
  if (mode === 'prepare') console.log(JSON.stringify(prepare(), null, 2));
  else if (mode === 'serve') { const service = await startFixtureService(option('prepared')); console.log(JSON.stringify({ status: 'fixture-service-ready-native-not-started', baseUrl: service.baseUrl, prepared: service.prepared })); }
  else if (mode === 'stage') console.log(JSON.stringify(stageCandidate({ prepared: option('prepared'), candidate: option('candidate'), cliExe: option('cli-exe'), nodeExe: option('node-exe') ?? process.execPath, serviceUrl: option('service-url') }), null, 2));
  else if (mode === 'inspect-db') console.log(JSON.stringify(await inspectNativeDb(option('root'), option('run-id')), null, 2));
  else if (mode === 'launch') console.log(JSON.stringify(await launchNativeCandidate({ prepared: option('prepared'), candidate: option('candidate'), cliExe: option('cli-exe'), nodeExe: option('node-exe') ?? process.execPath, allowLaunch: args.includes('--allow-launch') }), null, 2));
  else if (mode === 'full-prepare') console.log(JSON.stringify(prepareFullExperiment({ candidate: option('candidate'), cliExe: option('cli-exe'), sourceContract: option('source-contract') ?? fullContractFile, sourceContractSha256: option('source-contract-sha256') ?? fullContractHash, sourceViewAdmitted: args.includes('--source-view-admitted'), experimentId: option('experiment-id'), generationMode: option('generation-mode') ?? 'source-only', seedPath: option('seed'), model: option('model') ?? 'group/free-model', amendmentId: option('amendment-id'), amendmentSha256: option('amendment-sha256') }),null,2));
  else if (mode === 'full-validate') console.log(JSON.stringify(validateFullPreparation({ ownedRoot: option('owned-root'), fixtureReceipt: option('fixture-receipt'), versionId: option('version-id'), versionSha256: option('version-sha256') }),null,2));
  else if (mode === 'full-ledger-test') console.log(JSON.stringify(fullLedgerSelfTest(),null,2));
  else if (mode === 'augmentation-origin') console.log(JSON.stringify(initializeOrigin(JSON.parse(readFileSync(option('origin'), 'utf8'))),null,2));
  else if (mode === 'augmentation-seed') console.log(JSON.stringify(prepareHistoricalSeed(option('output')),null,2));
  else if (mode === 'augmentation-model-amendment') {
    assert(args.length === 2 && args[0] === '--input' && isAbsolute(args[1]), 'Offline publication takes only --input <absolute JSON path>; no ledger-path or launch options');
    console.log(JSON.stringify(publishModelAmendment(JSON.parse(readFileSync(args[1], 'utf8'))), null, 2));
  }
  else if (mode === 'augmentation-version') {
    assert(args.length === 2 && args[0] === '--input' && isAbsolute(args[1]), 'Offline publication takes only --input <absolute JSON path>; no ledger-path or launch options');
    console.log(JSON.stringify(publishCandidateVersion(JSON.parse(readFileSync(args[1], 'utf8'))), null, 2));
  }
  else if (mode === 'launch-full') console.log(JSON.stringify(await launchFullExperiment({ownedRoot:option('owned-root'),fixtureReceipt:option('fixture-receipt'),versionId:option('version-id'),versionSha256:option('version-sha256'),allowFullExperiment:args.includes('--allow-full-experiment')}),null,2));
  else throw new Error('Use fixture prepare/serve/stage/inspect-db/launch, full-prepare/full-validate/full-ledger-test, or future explicitly admitted launch-full.');
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
