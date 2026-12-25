/* UI-CR195-v1 可操作设计稿脚本（仅设计演示，不接入正式软件、不读取真实项目或文件系统）。
   场景由 URL 参数 scene 与 theme 选择；演示数据全部为合成业务情景夹具。 */
(function () {
  "use strict";

  const L = (...lines) => lines.join("\n");
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const cap = (s) => s ? s.charAt(0).toUpperCase() + s.slice(1) : s;

  /* ---------------- 图标（线稿，与项目 24 栅格图标语言一致） ---------------- */
  const ICONS = {
    panelRight: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M15 4v16"/>',
    arrowLeft: '<path d="M19 12H5"/><path d="m11 6-6 6 6 6"/>',
    x: '<path d="M18 6 6 18M6 6l12 12"/>',
    refresh: '<path d="M20 11a8 8 0 0 0-14.6-3.4"/><path d="M4 5v4h4"/><path d="M4 13a8 8 0 0 0 14.6 3.4"/><path d="M20 19v-4h-4"/>',
    maximize: '<path d="M8 3H5.5A2.5 2.5 0 0 0 3 5.5V8"/><path d="M16 3h2.5A2.5 2.5 0 0 1 21 5.5V8"/><path d="M8 21H5.5A2.5 2.5 0 0 1 3 18.5V16"/><path d="M16 21h2.5a2.5 2.5 0 0 0 2.5-2.5V16"/>',
    restore: '<path d="M8 3v3a2 2 0 0 1-2 2H3"/><path d="M16 3v3a2 2 0 0 0 2 2h3"/><path d="M8 21v-3a2 2 0 0 0-2-2H3"/><path d="M16 21v-3a2 2 0 0 1 2-2h3"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m20.5 20.5-4-4"/>',
    chevronRight: '<path d="m9 5.5 6.5 6.5L9 18.5"/>',
    chevronDown: '<path d="m5.5 9 6.5 6.5L18.5 9"/>',
    globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3c2.5 2.6 3.8 5.7 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.7-3.8-9S9.5 5.6 12 3Z"/>',
    lock: '<rect x="4.5" y="10.5" width="15" height="10" rx="2.2"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/>',
    external: '<path d="M14 4h6v6"/><path d="M20 4l-9 9"/><path d="M18 13.5v4.5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4.5"/>',
    copy: '<rect x="8" y="8" width="14" height="14" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
    wrench: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    monitor: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
    home: '<path d="M3.5 10.5 12 3.5l8.5 7"/><path d="M5.5 9.5V20h13V9.5"/><path d="M10 20v-5h4v5"/>',
    folder: '<path d="M3.5 6.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-10Z"/>',
    history: '<path d="M3 12a9 9 0 1 0 2.7-6.4"/><path d="M3 4v5h5"/><path d="M12 7.5V12l3 2"/>',
    bell: '<path d="M18 9a6 6 0 0 0-12 0c0 7-2.5 7-2.5 8.5h17C20.5 16 18 16 18 9Z"/><path d="M10 20a2.2 2.2 0 0 0 4 0"/>',
    moon: '<path d="M20.5 14.2A8.5 8.5 0 0 1 9.8 3.5a8.5 8.5 0 1 0 10.7 10.7Z"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M4.6 4.6l1.4 1.4M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4 6 18M18 6l1.4-1.4"/>',
    minus: '<path d="M5 12h14"/>',
    square: '<rect x="4.5" y="4.5" width="15" height="15" rx="1.5"/>',
    users: '<circle cx="9" cy="8" r="3.2"/><path d="M2.8 20a6.2 6.2 0 0 1 12.4 0"/><path d="M16 5.2a3 3 0 0 1 0 5.6"/><path d="M17.5 14.4A5.5 5.5 0 0 1 21.5 20"/>',
    checkCircle: '<circle cx="12" cy="12" r="9"/><path d="m8 12.3 2.7 2.7L16 9.5"/>',
    terminal: '<rect x="3" y="4" width="18" height="16" rx="2.2"/><path d="m7 9 3 3-3 3M13 15h4"/>',
    sparkles: '<path d="M12 3.5 13.6 8l4.4 1.6-4.4 1.6L12 15.6l-1.6-4.4L6 9.6 10.4 8 12 3.5Z"/><path d="M18.5 15.5l.7 2 2 .7-2 .7-.7 2-.7-2-2-.7 2-.7.7-2Z"/><path d="M5 14.5l.5 1.4 1.5.5-1.5.5L5 18.3l-.5-1.4L3 16.4l1.5-.5L5 14.5Z"/>',
    arrowUp: '<path d="M12 19V5M6 11l6-6 6 6"/>',
    gauge: '<path d="M4 16a8.5 8.5 0 1 1 16 0"/><path d="m12 13 3.5-3.5"/><circle cx="12" cy="13" r="1.2" fill="currentColor" stroke="none"/>',
    database: '<ellipse cx="12" cy="5.5" rx="7.5" ry="3"/><path d="M4.5 5.5v6c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3v-6"/><path d="M4.5 11.5v6c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3v-6"/>',
    cpu: '<rect x="6.5" y="6.5" width="11" height="11" rx="2"/><rect x="10" y="10" width="4" height="4" rx=".6"/><path d="M9 3v3.5M15 3v3.5M9 17.5V21M15 17.5V21M3 9h3.5M3 15h3.5M17.5 9H21M17.5 15H21"/>',
    alertTriangle: '<path d="M12 4 2.8 19.5h18.4L12 4Z"/><path d="M12 9.5v4.5"/><circle cx="12" cy="16.8" r=".8" fill="currentColor" stroke="none"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5.5"/><circle cx="12" cy="8" r=".9" fill="currentColor" stroke="none"/>',
    fileText: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4M9 12h6M9 16h6"/>',
    dot: '<circle cx="12" cy="12" r="2" fill="currentColor" stroke="none"/>'
  };
  const ic = (name, size = 16) => '<svg viewBox="0 0 24 24" width="' + size + '" height="' + size + '" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' + (ICONS[name] || ICONS.dot) + '</svg>';

  /* ---------------- 文件类型图标（CR080 B 变体：淡底 + 同色内容符号） ---------------- */
  function fti(kind, size = 16) {
    const dim = ' style="width:' + size + 'px;height:' + size + 'px"';
    if (kind === 'folder') {
      return '<span class="fti" data-kind="folder"' + dim + ' aria-hidden="true"><svg viewBox="0 0 20 20"><path d="M2.9 6.2a1.7 1.7 0 0 1 1.7-1.7h3.5l1.9 2h5.4a1.7 1.7 0 0 1 1.7 1.7v.9H2.9Z" fill="currentColor" opacity=".3"/><path d="M2.9 7.5h14.2v7.4a1.7 1.7 0 0 1-1.7 1.7H4.6a1.7 1.7 0 0 1-1.7-1.7Z" fill="var(--ftbg)" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg></span>';
    }
    const glyphs = {
      code: '<g stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" fill="none"><path d="m8.2 11.4-2.2 2 2.2 2m4-4 2.2 2-2.2 2m-1.2-5-1.4 6.4"/></g>',
      text: '<g stroke="currentColor" stroke-width="1.45" stroke-linecap="round" fill="none"><path d="M7.2 12.4h5.8M7.2 15h5.8M7.2 17.6h3.6"/></g>',
      md: '<g stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" fill="none"><path d="M6.6 17.5v-4.2l2.5 2.7 2.5-2.7v4.2M13.7 13.2v4.2m-1.4-1.4 1.4 1.5 1.4-1.5"/></g>',
      json: '<g stroke="currentColor" stroke-width="1.45" stroke-linecap="round" fill="none"><path d="M10 12.2c-1.4 0-1.4 4.9 0 4.9M13.2 12.2c1.4 0 1.4 4.9 0 4.9"/></g><circle cx="11.6" cy="14.9" r=".9" fill="currentColor"/>',
      image: '<circle cx="14.5" cy="12.6" r="1.15" fill="currentColor"/><path d="m6.6 17.8 3.5-4.6 2.2 2.6 1.5-1.8 3 3.8Z" fill="currentColor"/>',
      pdf: '<path d="M9.3 12v6.6l2.7-2.2 2.7 2.2V12Z" fill="currentColor"/>',
      csv: '<g stroke="currentColor" stroke-width="1.35" fill="none"><rect x="6.7" y="12.2" width="9.2" height="5.4" rx=".9"/><path d="M6.7 14.6h9.2M11.2 12.2v5.4"/></g>',
      unknown: '<g fill="currentColor"><circle cx="8" cy="15.2" r="1"/><circle cx="11.4" cy="15.2" r="1"/><circle cx="14.8" cy="15.2" r="1"/></g>'
    };
    return '<span class="fti" data-kind="' + kind + '"' + dim + ' aria-hidden="true"><svg viewBox="0 0 20 20" fill="none"><path d="M5.3 2.7h6.2l4.3 4.3v9.2a1.5 1.5 0 0 1-1.5 1.5H5.3a1.5 1.5 0 0 1-1.5-1.5V4.2a1.5 1.5 0 0 1 1.5-1.5Z" fill="var(--ftbg)" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round"/><path d="M11.5 2.7v3.1a1.2 1.2 0 0 0 1.2 1.2h3.1Z" fill="currentColor" opacity=".3"/>' + (glyphs[kind] || glyphs.unknown) + '</svg></span>';
  }

  /* ---------------- 业务情景夹具（合成演示数据） ---------------- */
  const CAPACITY_TS = L(
    'import { SLOT_CAPACITY, type SlotId } from "./slot";',
    '',
    '/** 预订时段剩余容量：扣减失败时不产生部分写入。 */',
    'export interface CapacityResult {',
    '  slotId: SlotId;',
    '  remaining: number;',
    '  accepted: boolean;',
    '}',
    '',
    'export function reserveSeat(slot: SlotId, held: number): CapacityResult {',
    '  const total = SLOT_CAPACITY[slot] ?? 0;',
    '  const remaining = Math.max(0, total - held);',
    '  if (remaining === 0) {',
    '    return { slotId: slot, remaining, accepted: false };',
    '  }',
    '  return { slotId: slot, remaining: remaining - 1, accepted: true };',
    '}',
    '',
    'export function releaseSeat(slot: SlotId, held: number): CapacityResult {',
    '  const total = SLOT_CAPACITY[slot] ?? 0;',
    '  const remaining = Math.max(0, total - held);',
    '  return { slotId: slot, remaining, accepted: held > 0 };',
    '}',
    '',
    'export function describeCapacity(result: CapacityResult): string {',
    '  if (result.accepted) return "已确认，剩余 " + result.remaining + " 位";',
    '  return "当前时段已满，已加入候补";',
    '}'
  );

  const CAPACITY_TEST_TS = L(
    'import { describe, expect, it } from "vitest";',
    'import { reserveSeat, describeCapacity } from "./capacity";',
    '',
    'describe("容量校验", () => {',
    '  it("剩余为 0 时不接受预订", () => {',
    '    const result = reserveSeat("morning", 24);',
    '    expect(result.accepted).toBe(false);',
    '    expect(describeCapacity(result)).toContain("已加入候补");',
    '  });',
    '',
    '  it("扣减成功后剩余数量减一", () => {',
    '    const result = reserveSeat("morning", 10);',
    '    expect(result.remaining).toBe(13);',
    '  });',
    '});'
  );

  const RESERVATION_TS = L(
    'import { reserveSeat, releaseSeat, describeCapacity, type CapacityResult } from "./capacity";',
    'import { type SlotId } from "./slot";',
    'import { addToWaitlist, removeFromWaitlist } from "./waitlist";',
    '',
    'export interface ReservationDraft {',
    '  slotId: SlotId;',
    '  partySize: number;',
    '  contact: string;',
    '  note?: string;',
    '}',
    '',
    'export interface ReservationRecord {',
    '  id: string;',
    '  slotId: SlotId;',
    '  partySize: number;',
    '  status: "held" | "confirmed" | "waitlisted" | "cancelled";',
    '  createdAt: string;',
    '}',
    '',
    'export type ReservationErrorCode = "SLOT_FULL" | "INVALID_SIZE" | "DUPLICATE_REQUEST";',
    '',
    'export class ReservationError extends Error {',
    '  readonly code: ReservationErrorCode;',
    '  constructor(code: ReservationErrorCode, message: string) {',
    '    super(message);',
    '    this.code = code;',
    '  }',
    '}',
    '',
    'const MAX_PARTY_SIZE = 8;',
    'const held = new Map<string, number>();',
    '',
    'function validate(draft: ReservationDraft): void {',
    '  if (!Number.isInteger(draft.partySize) || draft.partySize < 1) {',
    '    throw new ReservationError("INVALID_SIZE", "人数必须为 1–8 的整数");',
    '  }',
    '  if (draft.partySize > MAX_PARTY_SIZE) {',
    '    throw new ReservationError("INVALID_SIZE", "单次预订最多 8 位");',
    '  }',
    '}',
    '',
    'export function createReservation(draft: ReservationDraft): ReservationRecord {',
    '  validate(draft);',
    '  const current = held.get(draft.slotId) ?? 0;',
    '  let last: CapacityResult | null = null;',
    '  for (let i = 0; i < draft.partySize; i += 1) {',
    '    const result = reserveSeat(draft.slotId, current + i);',
    '    last = result;',
    '    if (!result.accepted) break;',
    '  }',
    '  if (last && !last.accepted) {',
    '    for (let i = 0; i < draft.partySize; i += 1) releaseSeat(draft.slotId, current);',
    '    addToWaitlist(draft.slotId, draft.partySize);',
    '    return { id: crypto.randomUUID(), slotId: draft.slotId, partySize: draft.partySize, status: "waitlisted", createdAt: new Date().toISOString() };',
    '  }',
    '  held.set(draft.slotId, current + draft.partySize);',
    '  return { id: crypto.randomUUID(), slotId: draft.slotId, partySize: draft.partySize, status: "held", createdAt: new Date().toISOString() };',
    '}',
    '',
    'export function cancelReservation(record: ReservationRecord): void {',
    '  if (record.status === "waitlisted") {',
    '    removeFromWaitlist(record.id);',
    '    return;',
    '  }',
    '  if (record.status !== "held" && record.status !== "confirmed") return;',
    '  const current = held.get(record.slotId) ?? 0;',
    '  held.set(record.slotId, Math.max(0, current - record.partySize));',
    '  releaseSeat(record.slotId, current);',
    '}',
    '',
    'export function summarize(record: ReservationRecord, held: number): string {',
    '  const result = releaseSeat(record.slotId, held);',
    '  return describeCapacity({ ...result, accepted: true });',
    '}'
  );

  const SLOT_TS = L(
    'export type SlotId = "morning" | "afternoon" | "evening";',
    '',
    'export const SLOT_CAPACITY: Record<SlotId, number> = {',
    '  morning: 24,',
    '  afternoon: 32,',
    '  evening: 18,',
    '};',
    '',
    'export const SLOT_LABEL: Record<SlotId, string> = {',
    '  morning: "上午场 09:00–12:00",',
    '  afternoon: "下午场 14:00–17:00",',
    '  evening: "晚间场 19:00–21:00",',
    '};'
  );

  const WAITLIST_TS = L(
    '// 候补队列（合成演示文件）',
    'const queues = new Map<string, number>();',
    '',
    'export function addToWaitlist(slotId: string, partySize: number): number {',
    '  const next = (queues.get(slotId) ?? 0) + partySize;',
    '  queues.set(slotId, next);',
    '  return next;',
    '}',
    '',
    'export function removeFromWaitlist(id: string): void {',
    '  queues.delete(id);',
    '}',
    '',
    'export function waitlistSize(slotId: string): number {',
    '  return queues.get(slotId) ?? 0;',
    '}'
  );

  const README_MD = L(
    '# 预约服务（Booking）',
    '',
    '社区活动预约的演示仓库：按时段计算容量，满员后进入候补队列。',
    '',
    '## 本地运行',
    '',
    '```bash',
    'npm install',
    'npm run dev',
    '```',
    '',
    '## 目录结构',
    '',
    '- `src/booking` — 容量计算与预约主流程',
    '- `src/web` — 页面、时段选择与座位图',
    '- `docs` — 需求与架构说明',
    '',
    '> 修改容量规则前，请先运行 `npm test`，确认已有用例通过。'
  );

  const DOCS_SPEC = L(
    '# 预约服务需求规格',
    '',
    '## 目标',
    '',
    '社区活动开放线上预约，按时段控制容量，满员后进入候补队列。',
    '',
    '## 核心规则',
    '',
    '- 每个时段有独立容量上限，容量为 0 时拒绝新的预订。',
    '- 预订失败时不产生部分写入，也不扣减其他预订。',
    '- 取消预订后释放对应名额。',
    '- 满员时允许登记候补，并在有空位时按顺序通知。',
    '',
    '## 验收范围',
    '',
    '- AC-01 时段列表正确展示剩余名额。',
    '- AC-02 容量校验在并发请求下保持一致。',
    '- AC-03 事务失败时完整回滚。'
  );

  const DOCS_ARCH = L(
    '# 架构说明',
    '',
    '预约服务由三层组成，保持单向依赖。',
    '',
    '## 分层',
    '',
    '- `src/booking`：纯函数容量计算与预订编排，不依赖界面。',
    '- `src/api`：请求封装与数据映射。',
    '- `src/web`：页面与交互组件。',
    '',
    '## 约束',
    '',
    '- 容量计算必须先校验后扣减，失败时一次回滚。',
    '- 界面层不能直接改写容量数据。'
  );

  const PACKAGE_JSON = L(
    '{',
    '  "name": "booking-service",',
    '  "private": true,',
    '  "version": "0.2.0",',
    '  "scripts": {',
    '    "dev": "vite",',
    '    "test": "vitest run"',
    '  },',
    '  "dependencies": {',
    '    "react": "^18.3.1",',
    '    "react-dom": "^18.3.1"',
    '  }',
    '}'
  );

  const TSCONFIG_JSON = L(
    '{',
    '  "compilerOptions": {',
    '    "target": "ES2022",',
    '    "module": "ESNext",',
    '    "strict": true,',
    '    "jsx": "react-jsx",',
    '    "noEmit": true',
    '  },',
    '  "include": ["src"]',
    '}'
  );

  const VITE_CONFIG = L(
    'import { defineConfig } from "vite";',
    '',
    'export default defineConfig({',
    '  server: { port: 5173 },',
    '  build: { outDir: "dist" },',
    '});'
  );

  const GITIGNORE = L('node_modules', 'dist', 'coverage', '.env.local');

  const f = (name, kind, content, extra = {}) => ({ name, type: 'file', kind, ...(content !== undefined ? { content } : {}), ...extra });
  const d = (name, children, extra = {}) => ({ name, type: 'dir', kind: 'folder', children, ...extra });

  const TREE = assignPaths(d('预约服务', [
    d('docs', [
      f('需求规格.md', 'md', DOCS_SPEC),
      f('架构说明.md', 'md', DOCS_ARCH),
      f('验收清单.pdf', 'pdf'),
      d('images', []),
      f('.gitkeep', 'text', ''),
    ]),
    d('public', [
      f('seat-map.png', 'image'),
    ]),
    d('scripts', [
      f('seed.ts', 'code'),
    ]),
    d('src', [
      d('api', [
        f('client.ts', 'code'),
        f('reservations.ts', 'code'),
      ]),
      d('booking', [
        f('capacity.ts', 'code', CAPACITY_TS),
        f('capacity.test.ts', 'code', CAPACITY_TEST_TS),
        f('reservation.ts', 'code', RESERVATION_TS),
        f('slot.ts', 'code', SLOT_TS),
        f('waitlist.ts', 'code', WAITLIST_TS),
      ]),
      d('web', [
        d('components', [
          f('BookingForm.tsx', 'code'),
          f('CalendarGrid.tsx', 'code'),
          f('SeatMap.tsx', 'code'),
          f('StatusBadge.tsx', 'code'),
          f('TimeSlotPicker.tsx', 'code'),
        ]),
        d('pages', [
          f('BookingPage.tsx', 'code'),
          f('ReportsPage.tsx', 'code'),
          f('SchedulePage.tsx', 'code'),
        ]),
        f('App.tsx', 'code'),
        f('styles.css', 'css'),
      ]),
      f('main.ts', 'code'),
      f('vite-env.d.ts', 'code'),
    ]),
    d('tests', [
      f('booking.e2e.ts', 'code'),
      f('capacity.test.ts', 'code'),
    ]),
    d('data', [
      f('seat-export.csv', 'csv', undefined, { tooLarge: true, sizeLabel: '12.4 MB' }),
    ]),
    f('README.md', 'md', README_MD),
    f('package.json', 'json', PACKAGE_JSON),
    f('tsconfig.json', 'json', TSCONFIG_JSON),
    f('vite.config.ts', 'code', VITE_CONFIG),
    f('.gitignore', 'text', GITIGNORE),
  ]));

  function assignPaths(node, parent = '') {
    node.path = parent;
    if (node.type === 'dir') node.children.forEach((child) => assignPaths(child, parent ? parent + '/' + child.name : child.name));
    return node;
  }

  function findNode(path) {
    const walk = (node) => {
      if (node.path === path) return node;
      if (node.children) for (const child of node.children) { const hit = walk(child); if (hit) return hit; }
      return null;
    };
    return walk(TREE);
  }

  function ancestorsOf(path) {
    const parts = path.split('/');
    const out = [''];
    for (let i = 1; i < parts.length; i += 1) out.push(parts.slice(0, i).join('/'));
    return out;
  }

  function defaultContent(node) {
    if (node.content !== undefined) return node.content;
    const ext = node.name.split('.').pop().toLowerCase();
    const base = node.name.replace(/\.[^.]+$/, '');
    const ident = base.replace(/[^A-Za-z0-9_$]/g, '_');
    if (ext === 'tsx') {
      return L(
        'import { useMemo, useState } from "react";',
        '',
        'export function ' + cap(ident) + '() {',
        '  const [open, setOpen] = useState(false);',
        '  const label = useMemo(() => (open ? "收起" : "展开"), [open]);',
        '',
        '  return (',
        '    <section className="booking-panel">',
        '      <h2>' + node.name + '</h2>',
        '      <button type="button" onClick={() => setOpen((value) => !value)}>{label}</button>',
        '      {open ? <p>这里是合成演示内容，不连接真实服务。</p> : null}',
        '    </section>',
        '  );',
        '}'
      );
    }
    if (ext === 'css') {
      return L(
        '/* ' + node.name + ' · 预约服务样式（合成夹具） */',
        '.booking-page {',
        '  display: grid;',
        '  gap: 16px;',
        '  padding: 24px;',
        '  max-width: 1120px;',
        '}',
        '',
        '.booking-panel {',
        '  padding: 16px;',
        '  border: 1px solid #e6e8eb;',
        '  border-radius: 10px;',
        '  background: #ffffff;',
        '}'
      );
    }
    if (ext === 'json') return JSON.stringify({ name: base }, null, 2) + '\n';
    if (ext === 'ts') {
      return L(
        '// ' + node.path + '（合成演示代码）',
        'export interface ' + cap(ident) + 'Options {',
        '  retries?: number;',
        '  timeoutMs?: number;',
        '}',
        '',
        'export async function ' + ident + '(options: ' + cap(ident) + 'Options = {}): Promise<void> {',
        '  const { retries = 2, timeoutMs = 8000 } = options;',
        '  for (let attempt = 0; attempt <= retries; attempt += 1) {',
        '    try {',
        '      await Promise.resolve({ timeoutMs, attempt });',
        '      return;',
        '    } catch (error) {',
        '      if (attempt === retries) throw error;',
        '    }',
        '  }',
        '}'
      );
    }
    return '（合成演示文件）\n' + node.path + '\n';
  }

  /* ---------------- Markdown 最小渲染（仅用于设计稿夹具） ---------------- */
  function inlineMd(text) {
    return esc(text)
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  }
  function mdToHtml(md) {
    const lines = String(md || "").split("\n");
    let html = "", inFence = false, fence = [], listOpen = false;
    const closeList = () => { if (listOpen) { html += "</ul>"; listOpen = false; } };
    for (const line of lines) {
      if (line.trim().startsWith("```")) {
        if (!inFence) { closeList(); inFence = true; fence = []; }
        else { html += "<pre><code>" + esc(fence.join("\n")) + "</code></pre>"; inFence = false; }
        continue;
      }
      if (inFence) { fence.push(line); continue; }
      const t = line.trim();
      if (!t) { closeList(); continue; }
      if (t.startsWith("## ")) { closeList(); html += "<h2>" + inlineMd(t.slice(3)) + "</h2>"; }
      else if (t.startsWith("# ")) { closeList(); html += "<h1>" + inlineMd(t.slice(2)) + "</h1>"; }
      else if (t.startsWith("- ")) { if (!listOpen) { html += "<ul>"; listOpen = true; } html += "<li>" + inlineMd(t.slice(2)) + "</li>"; }
      else if (t.startsWith("> ")) { closeList(); html += "<blockquote>" + inlineMd(t.slice(2)) + "</blockquote>"; }
      else { closeList(); html += "<p>" + inlineMd(t) + "</p>"; }
    }
    if (inFence) html += "<pre><code>" + esc(fence.join("\n")) + "</code></pre>";
    closeList();
    return html;
  }

  /* ---------------- 合成座位图（图片预览夹具，PNG 以 SVG data URL 演示） ---------------- */
  function seatMapUrl() {
    const zones = [
      { x: 104, name: "A 区 · 靠舞台", color: "#e9a13b", tint: "#fff5e4" },
      { x: 408, name: "B 区 · 中央", color: "#2b6cf6", tint: "#eef3ff" },
      { x: 712, name: "C 区 · 后排", color: "#0f9f8f", tint: "#e8f8f3" },
    ];
    let s = '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="640" viewBox="0 0 1200 640">';
    s += '<rect width="1200" height="640" rx="22" fill="#f8fafc"/>';
    s += '<rect x="368" y="42" width="464" height="58" rx="18" fill="#dfeaff" stroke="#a9c2f7" stroke-width="2"/>';
    s += '<text x="600" y="78" text-anchor="middle" font-family="Microsoft YaHei, PingFang SC, sans-serif" font-size="22" font-weight="600" fill="#2b5bd7">舞台 · 社区活动厅</text>';
    zones.forEach((z, zi) => {
      s += '<rect x="' + z.x + '" y="128" width="316" height="372" rx="24" fill="' + z.tint + '" stroke="' + z.color + '" stroke-opacity=".28" stroke-width="2"/>';
      s += '<text x="' + (z.x + 20) + '" y="164" font-family="Microsoft YaHei, PingFang SC, sans-serif" font-size="16" font-weight="600" fill="' + z.color + '">' + esc(z.name) + '</text>';
      for (let r = 0; r < 6; r += 1) {
        for (let c = 0; c < 8; c += 1) {
          const cx = z.x + 36 + c * 34.5, cy = 208 + r * 44;
          const booked = ((r * 8 + c + zi * 3) % 5 === 0) || (r === 2 && c === 4 && zi === 1) || (r === 4 && c === 2 && zi === 0);
          if (booked) s += '<circle cx="' + cx + '" cy="' + cy + '" r="10.5" fill="' + z.color + '" opacity=".86"/>';
          else s += '<circle cx="' + cx + '" cy="' + cy + '" r="10.5" fill="#ffffff" stroke="' + z.color + '" stroke-width="2" stroke-opacity=".55"/>';
        }
      }
    });
    s += '<circle cx="120" cy="566" r="10" fill="#2b6cf6" opacity=".86"/><text x="140" y="572" font-family="Microsoft YaHei, PingFang SC, sans-serif" font-size="17" fill="#4e5969">已预订</text>';
    s += '<circle cx="242" cy="566" r="10" fill="#ffffff" stroke="#2b6cf6" stroke-width="2" stroke-opacity=".55"/><text x="262" y="572" font-family="Microsoft YaHei, PingFang SC, sans-serif" font-size="17" fill="#4e5969">可选</text>';
    s += '<text x="1080" y="572" text-anchor="end" font-family="Microsoft YaHei, PingFang SC, sans-serif" font-size="15" fill="#86909c">合成演示座位图 · 1200 × 640</text>';
    s += '</svg>';
    return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(s);
  }
  const SEAT_MAP_URL = seatMapUrl();

  /* ---------------- 代码高亮（轻量演示） ---------------- */
  function highlightLine(line) {
    const re = /(\/\/.*$)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|\b(import|from|export|interface|type|function|return|const|let|if|else|for|while|new|async|await|extends|implements|class|default|null|undefined|true|false|void|throw|try|catch|number|string|boolean|readonly)\b|\b(\d+(?:\.\d+)?)\b|([A-Za-z_$][\w$]*)(?=\s*\()/g;
    let out = "", last = 0, m;
    while ((m = re.exec(line))) {
      out += esc(line.slice(last, m.index));
      if (m[1]) out += '<span class="tc">' + esc(m[1]) + '</span>';
      else if (m[2]) out += '<span class="ts">' + esc(m[2]) + '</span>';
      else if (m[3]) out += '<span class="tk">' + esc(m[3]) + '</span>';
      else if (m[4]) out += '<span class="tn">' + esc(m[4]) + '</span>';
      else if (m[5]) out += '<span class="tf">' + esc(m[5]) + '</span>';
      last = m.index + m[0].length;
    }
    out += esc(line.slice(last));
    return out || " ";
  }
  function normalized(content) { const s = content || ""; return s.endsWith("\n") ? s.slice(0, -1) : s; }
  function codeHtml(node) {
    const lines = normalized(defaultContent(node)).split("\n");
    return lines.map((line, i) => '<div class="code-line"><span class="ln">' + (i + 1) + '</span><span class="lc">' + highlightLine(line) + '</span></div>').join("");
  }

  const EXT_LANG = { ts: "TypeScript", tsx: "TypeScript React", js: "JavaScript", jsx: "JavaScript React", css: "CSS", json: "JSON", md: "Markdown", html: "HTML", py: "Python", rs: "Rust", sql: "SQL" };
  function typeLabel(node) {
    if (node.kind === "image") return "PNG";
    if (node.kind === "pdf") return "PDF";
    if (node.kind === "csv") return "CSV";
    if (node.kind === "md") return "Markdown";
    if (node.kind === "json") return "JSON";
    if (node.kind === "folder") return "目录";
    if (node.kind === "text") return "文本";
    const ext = node.name.split(".").pop().toLowerCase();
    return EXT_LANG[ext] || "Code";
  }
  function fmtBytes(bytes) { return bytes < 1024 ? bytes + " B" : (bytes / 1024).toFixed(1) + " KB"; }
  function isUnsupported(node) { return node.kind === "pdf" || node.kind === "unknown"; }

  /* ---------------- 状态与场景 ---------------- */
  const qs = new URLSearchParams(location.search);
  const SCENE = qs.get("scene") || "home";
  const state = {
    theme: qs.get("theme") === "dark" ? "dark" : "light",
    auxOpen: true,
    mode: "home",
    selected: null,
    expanded: new Set([""]),
    dirStates: {},
    treeWidth: 248,
    homePref: 360,
    filesPref: 720,
    maximized: false,
    mdView: "preview",
    query: "",
    narrowView: "tree",
    loadingFile: false,
    error: null,
    treeError: false,
    focusPath: "",
    openSeq: 0,
    _layout: null,
    _renderedSelected: null,
    _renderedMode: null,
    _resetPreviewScroll: false,
    _resetTreeScroll: false,
  };

  function selectPath(path) {
    state.selected = path;
    state.query = "";
    state.error = null;
    state.loadingFile = false;
    state.mdView = "preview";
    state.narrowView = "tree";
    state.focusPath = path;
    ancestorsOf(path).forEach((p) => state.expanded.add(p));
  }

  function applyScene(name) {
    state.mode = "files";
    document.body.dataset.scene = name;
    switch (name) {
      case "home": state.mode = "home"; state.expanded = new Set([""]); break;
      case "browser": state.mode = "browser"; break;
      case "files": state.expanded = new Set([""]); break;
      case "file-code": selectPath("src/booking/capacity.ts"); break;
      case "file-long": selectPath("src/booking/reservation.ts"); break;
      case "file-md": selectPath("README.md"); break;
      case "file-md-source": selectPath("README.md"); state.mdView = "source"; break;
      case "file-image": selectPath("public/seat-map.png"); break;
      case "file-pdf": selectPath("docs/验收清单.pdf"); break;
      case "file-large": selectPath("data/seat-export.csv"); break;
      case "file-empty": selectPath("docs/.gitkeep"); break;
      case "file-loading": selectPath("src/booking/capacity.ts"); state.loadingFile = true; break;
      case "file-error": selectPath("src/booking/waitlist.ts"); state.error = { path: state.selected, message: "文件不存在或已被移动（ENOENT）" }; break;
      case "folder-empty": state.expanded = new Set(["", "docs", "docs/images"]); break;
      case "tree-loading": state.expanded = new Set(["", "src", "src/web", "src/web/pages"]); state.dirStates = { "src/web/pages": "loading" }; break;
      case "tree-error": state.expanded = new Set([""]); state.treeError = true; break;
      case "tree-scroll": selectPath("src/booking/slot.ts"); ["", "src", "src/api", "src/booking", "src/web", "src/web/components", "src/web/pages"].forEach((p) => state.expanded.add(p)); break;
      case "narrow-files": state.expanded = new Set(["", "src", "src/booking"]); state.narrowView = "tree"; break;
      case "narrow-preview": selectPath("src/booking/capacity.ts"); state.narrowView = "preview"; break;
      default: state.mode = "home"; state.expanded = new Set([""]); break;
    }
    state._renderedSelected = state.selected;
    state._renderedMode = state.mode;
  }

  /* ---------------- 布局计算（沿用现有工作台约束：历史 288 + 中栏 ≥360；≤960 覆盖抽屉） ---------------- */
  const HIST_W = 288, MIN_CENTER = 360, NARROW_BREAK = 600;
  function computeLayout() {
    const vw = window.innerWidth;
    const overlay = vw <= 960;
    let eff = 0, narrow = false;
    if (state.auxOpen) {
      if (state.mode === "files") {
        const pref = state.maximized ? 1000 : state.filesPref;
        const upper = overlay ? Math.max(0, vw - 24) : Math.max(0, vw - HIST_W - MIN_CENTER);
        eff = Math.max(0, Math.min(pref, upper));
        narrow = eff < NARROW_BREAK;
      } else {
        const pref = state.homePref;
        const upper = overlay ? Math.max(0, vw - 24) : Math.min(520, Math.max(0, vw - HIST_W - MIN_CENTER));
        eff = Math.max(0, Math.min(pref, upper));
      }
    }
    return { eff, overlay, narrow };
  }

  /* ---------------- 视图渲染 ---------------- */
  function markName(name, q) {
    if (!q) return esc(name);
    const lower = name.toLowerCase(), at = lower.indexOf(q);
    if (at < 0) return esc(name);
    return esc(name.slice(0, at)) + '<mark class="fm-mark">' + esc(name.slice(at, at + q.length)) + '</mark>' + esc(name.slice(at + q.length));
  }

  function filterNode(node, q) {
    const isRoot = node.path === "";
    const selfMatch = !isRoot && node.name.toLowerCase().includes(q);
    if (node.type === "dir") {
      const children = node.children || [];
      if (isRoot) return { ...node, children: children.map((c) => filterNode(c, q)).filter(Boolean) };
      if (selfMatch) return node;
      const kids = children.map((c) => filterNode(c, q)).filter(Boolean);
      return kids.length ? { ...node, children: kids } : null;
    }
    return selfMatch ? node : null;
  }

  function countTree(node) {
    if (node.type !== "dir") return 1;
    return (node.children || []).reduce((n, c) => n + countTree(c), 0);
  }

  function renderTreeRows() {
    const rawQ = state.query.trim();
    const q = rawQ.toLowerCase();
    const queryActive = !!q;
    const tree = queryActive ? filterNode(TREE, q) : TREE;
    if (queryActive && countTree(tree) === 0) {
      return '<div class="fm-search-empty"><b>没有匹配「' + esc(rawQ) + '」的文件</b>试试更短的关键词，或清空筛选查看全部目录。</div>';
    }
    const focusPath = state.focusPath ?? state.selected ?? "";
    const out = [];
    const walk = (node, depth) => {
      const isDir = node.type === "dir";
      const expanded = isDir && (queryActive ? true : state.expanded.has(node.path));
      const selected = !isDir && node.path === state.selected;
      const loading = isDir && state.dirStates[node.path] === "loading";
      const isRoot = node.path === "";
      const tabbable = node.path === focusPath || (focusPath === "" && isRoot);
      const chev = isDir ? '<span class="fm-chev">' + ic("chevronRight", 12) + '</span>' : '<span class="fm-chev" aria-hidden="true"></span>';
      let attrs = ' class="fm-row ' + (isDir ? "dir" : "file") + (isRoot ? " root" : "") + (selected ? " selected" : "") + '"';
      attrs += ' data-path="' + esc(node.path) + '" data-type="' + (isDir ? "dir" : "file") + '"';
      attrs += ' role="treeitem" aria-level="' + (depth + 1) + '" tabindex="' + (tabbable ? "0" : "-1") + '"';
      if (isDir) attrs += ' aria-expanded="' + (expanded ? "true" : "false") + '"';
      else if (selected) attrs += ' aria-selected="true" aria-current="true"';
      attrs += ' style="--depth:' + depth + '" title="' + esc(node.name) + '"';
      out.push('<div' + attrs + '>' + chev + fti(isDir ? "folder" : node.kind, 16) + '<span class="fm-name">' + markName(node.name, q) + '</span>' + (loading ? '<span class="row-spin" aria-hidden="true"></span>' : '') + '</div>');
      if (isDir && expanded) {
        if (loading) {
          out.push('<div class="fm-note" style="--depth:' + depth + '" role="status"><span class="spin" aria-hidden="true"></span>正在读取目录…</div>');
        } else if ((node.children || []).length === 0) {
          out.push('<div class="fm-note" style="--depth:' + depth + '">空文件夹</div>');
        } else {
          node.children.forEach((child) => walk(child, depth + 1));
          if (node.truncated) out.push('<div class="fm-note" style="--depth:' + depth + '">仅显示前面的条目，目录内容过多</div>');
        }
      }
    };
    walk(tree, 0);
    return out.join("");
  }

  function renderTreePane() {
    const clearBtn = state.query ? '<button type="button" class="search-clear" data-act="clear-search" aria-label="清空筛选" title="清空筛选">' + ic("x", 11) + '</button>' : "";
    const body = state.treeError
      ? '<div class="fm-tree-error" role="alert"><span class="err-ico">' + ic("alertTriangle", 20) + '</span><b>无法读取项目目录</b><span>目录不存在或已被移动（ENOENT）。请确认项目根目录仍然可用，然后重试。</span><button type="button" class="btn sm" data-act="retry-tree">' + ic("refresh", 12) + '重试</button></div>'
      : '<div class="fm-tree-list" role="tree" aria-label="' + esc(TREE.name) + ' 目录树">' + renderTreeRows() + '</div>';
    return '<section class="fm-tree-pane" aria-label="项目文件目录树">'
      + '<div class="fm-tree-toolbar"><label class="fm-search">' + ic("search", 13)
      + '<input id="fmSearch" type="search" autocomplete="off" spellcheck="false" placeholder="筛选文件名" aria-label="筛选文件名" value="' + esc(state.query) + '">' + clearBtn + '</label></div>'
      + '<div class="fm-tree-scroll" id="treeScroll" data-scrollbar>' + body + '</div>'
      + '</section>';
  }

  function metaFor(node) {
    if (state.loadingFile && state.selected === node.path) return "读取中…";
    if (state.error && state.error.path === node.path) return typeLabel(node) + ' · 无法读取';
    if (node.kind === "image") return "PNG · 1200 × 640 · 84 KB";
    if (node.tooLarge) return typeLabel(node) + ' · ' + node.sizeLabel;
    if (node.kind === "pdf") return "PDF · 248 KB";
    if (isUnsupported(node)) return typeLabel(node) + ' · 文件';
    const content = normalized(defaultContent(node));
    if (!content) return typeLabel(node) + ' · 0 字节';
    return typeLabel(node) + ' · ' + content.split("\n").length + ' 行 · ' + fmtBytes(new TextEncoder().encode(content).length);
  }

  function renderPreview(node) {
    if (!node) {
      return '<section class="fm-preview" aria-label="文件预览"><div class="fm-preview-body empty"><div class="fm-empty">'
        + '<span class="fm-empty-ico">' + ic("fileText", 24) + '</span><b>选择文件查看内容</b>'
        + '<p>从左侧目录树点击文件，将在这里只读显示；不会修改原件。</p>'
        + '<small>' + ic("lock", 11) + '只读预览</small></div></div></section>';
    }
    const isMd = node.kind === "md" && !isUnsupported(node);
    const special = state.loadingFile || state.error || isUnsupported(node) || node.tooLarge;
    const parents = node.path.split("/").slice(0, -1);
    const crumb = [TREE.name].concat(parents).join(" / ");
    const tools = [];
    if (isMd && !state.loadingFile && !state.error) {
      tools.push('<div class="seg" role="group" aria-label="Markdown 显示方式"><button type="button" data-act="md-view" data-view="preview" aria-pressed="' + (state.mdView === "preview") + '">预览</button><button type="button" data-act="md-view" data-view="source" aria-pressed="' + (state.mdView === "source") + '">源码</button></div>');
    }
    if (!special) tools.push('<span class="tag">只读</span>');
    tools.push('<button type="button" class="icon-btn" data-act="copy-path" aria-label="复制文件路径" title="复制路径">' + ic("copy", 14) + '</button>');

    let body = "";
    if (state.loadingFile) {
      const widths = [72, 54, 86, 64, 78, 48, 82, 60, 70, 44];
      body = '<div class="skeleton" role="status" aria-label="正在读取 ' + esc(node.name) + '">' + widths.map((w) => '<div class="skel-row"><span class="skel-ln"></span><span class="skel-bar" style="width:' + w + '%"></span></div>').join("") + '</div>';
    } else if (state.error) {
      body = '<div class="fm-state error" role="alert"><span class="state-ico">' + ic("alertTriangle", 22) + '</span><b>无法读取这个文件</b><p>' + esc(state.error.message) + '</p><button type="button" class="btn sm" data-act="retry-file">' + ic("refresh", 12) + '重试</button></div>';
    } else if (node.tooLarge) {
      body = '<div class="fm-state info"><span class="state-ico">' + fti(node.kind, 24) + '</span><b>文件较大，未在侧栏预览</b><p>文件大小 ' + esc(node.sizeLabel) + '，超过侧栏 2 MB 的只读预览上限；可在编码区打开查看。</p></div>';
    } else if (isUnsupported(node)) {
      body = '<div class="fm-state info"><span class="state-ico">' + fti(node.kind, 24) + '</span><b>暂不支持在侧栏预览此文件</b><p>' + esc(typeLabel(node)) + ' 等二进制文件不会在侧栏加载；请在编码页签或对应系统应用中打开。</p></div>';
    } else if (node.kind === "image") {
      body = '<div class="img-view"><div class="img-canvas"><img src="' + SEAT_MAP_URL + '" alt="社区活动厅座位分区示意图（合成演示图片）" width="1200" height="640"></div><div class="img-caption">' + ic("image", 12) + '座位分区示意图 · 合成演示图片</div></div>';
    } else if (isMd) {
      body = state.mdView === "source"
        ? '<pre class="md-source" aria-label="' + esc(node.name) + ' 源码">' + esc(normalized(defaultContent(node))) + '</pre>'
        : '<div class="md-view" role="document" aria-label="' + esc(node.name) + ' 渲染预览">' + mdToHtml(defaultContent(node)) + '</div>';
    } else if (!normalized(defaultContent(node))) {
      body = '<div class="fm-state"><span class="state-ico">' + ic("fileText", 22) + '</span><b>这是一个空文件</b><p>文件内容为空（0 字节），没有可显示的内容。</p></div>';
    } else {
      body = '<div class="code-view" role="region" aria-label="' + esc(node.name) + ' 代码内容">' + codeHtml(node) + '</div>';
    }

    return '<section class="fm-preview" aria-label="文件预览">'
      + '<header class="fm-preview-head">'
      + '<button type="button" class="icon-btn pv-back" data-act="back-tree" aria-label="返回目录" title="返回目录">' + ic("arrowLeft", 16) + '</button>'
      + '<span class="pv-ico">' + fti(node.kind, 18) + '</span>'
      + '<div class="pv-titles"><b class="pv-name" title="' + esc(node.name) + '">' + esc(node.name) + '</b><span class="pv-path" title="' + esc(crumb) + '">' + esc(crumb) + '</span></div>'
      + '<div class="pv-tools">' + tools.join("") + '</div>'
      + '</header>'
      + '<div class="fm-preview-body" id="pvBody" data-scrollbar>' + body + '</div>'
      + '<footer class="fm-preview-foot"><span class="pv-meta" title="' + esc(metaFor(node)) + '">' + esc(metaFor(node)) + '</span><button type="button" class="btn sm" data-act="open-editor">' + ic("external", 12) + '在编码中打开</button></footer>'
      + '</section>';
  }

  function renderFiles() {
    const layout = computeLayout();
    const node = state.selected ? findNode(state.selected) : null;
    const head = '<header class="aux-head fm-head">'
      + '<button type="button" class="icon-btn fm-back" data-act="back-home" aria-label="返回工具" title="返回工具">' + ic("arrowLeft", 16) + '</button>'
      + '<span class="fm-head-ico">' + ic("folder", 14) + '</span>'
      + '<b class="fm-head-title">文件管理</b>'
      + '<span class="fm-root" title="项目根目录：' + esc(TREE.name) + '">' + ic("folder", 11) + '<span>' + esc(TREE.name) + '</span></span>'
      + '<span class="spacer"></span>'
      + '<button type="button" class="icon-btn" data-act="refresh" aria-label="刷新目录" title="刷新目录">' + ic("refresh", 15) + '</button>'
      + '<button type="button" class="icon-btn" data-act="maximize" aria-label="' + (state.maximized ? "还原文件管理" : "最大化文件管理") + '" title="' + (state.maximized ? "还原" : "最大化") + '">' + ic(state.maximized ? "restore" : "maximize", 15) + '</button>'
      + '<button type="button" class="icon-btn" data-act="close-aux" aria-label="关闭辅助栏" title="关闭">' + ic("x", 14) + '</button>'
      + '</header>';
    const splitMax = Math.min(320, Math.max(180, layout.eff - 1 - 300));
    const split = layout.narrow ? "" : '<div class="fm-split" role="separator" aria-orientation="vertical" aria-label="调整目录树宽度" aria-valuemin="180" aria-valuemax="' + splitMax + '" aria-valuenow="' + state.treeWidth + '" tabindex="0"></div>';
    return head + '<div class="fm-body" style="--tree-w:' + state.treeWidth + 'px">' + renderTreePane() + split + renderPreview(node) + '</div>';
  }

  function renderHome() {
    return '<header class="aux-head"><b>工具</b><span class="tag">只读</span><span class="spacer"></span><button type="button" class="icon-btn" data-act="close-aux" aria-label="关闭辅助栏" title="关闭">' + ic("x", 14) + '</button></header>'
      + '<div class="home-body" data-scrollbar><div class="home-inner">'
      + '<div class="home-hero"><span class="hero-tile">' + ic("wrench", 22) + '</span><b>工作台工具</b><p>选择一个工具在侧栏打开，不会打断当前会话。</p></div>'
      + '<div class="tool-cards" role="group" aria-label="可用工具">'
      + '<button type="button" class="tool-card" data-tool="files" aria-label="打开文件管理"><span class="tool-ico files">' + ic("folder", 19) + '</span><span class="tool-text"><span class="tool-title">文件管理</span><span class="tool-desc">浏览项目目录，点击文件在右侧只读预览</span></span><span class="tool-arrow">' + ic("chevronRight", 16) + '</span></button>'
      + '<button type="button" class="tool-card" data-tool="browser" aria-label="打开浏览器"><span class="tool-ico browser">' + ic("globe", 19) + '</span><span class="tool-text"><span class="tool-title">浏览器</span><span class="tool-desc">在侧栏内打开网页，交给 AI 搜索与验证</span></span><span class="tool-arrow">' + ic("chevronRight", 16) + '</span></button>'
      + '</div>'
      + '<div class="home-note">' + ic("lock", 11) + '只读访问，不会修改项目文件</div>'
      + '</div></div>';
  }

  function renderBrowser() {
    return '<header class="aux-head fm-head">'
      + '<button type="button" class="icon-btn fm-back" data-act="back-home" aria-label="返回工具" title="返回工具">' + ic("arrowLeft", 16) + '</button>'
      + '<span class="fm-head-ico" style="background:var(--primary-soft);color:var(--primary-strong)">' + ic("globe", 14) + '</span>'
      + '<b class="fm-head-title">浏览器</b><span class="spacer"></span>'
      + '<button type="button" class="icon-btn" data-act="close-aux" aria-label="关闭辅助栏" title="关闭">' + ic("x", 14) + '</button></header>'
      + '<div class="browser-stub"><span class="stub-ico">' + ic("globe", 22) + '</span><b>浏览器视图</b><p>沿用现有侧栏浏览器实现。<br>本稿只新增工具卡片入口，不改变浏览器内容。</p></div>';
  }

  function applyLayout() {
    const layout = computeLayout();
    state._layout = layout;
    const aux = document.getElementById("wbAux");
    aux.hidden = !state.auxOpen;
    aux.style.width = layout.eff + "px";
    aux.dataset.mode = state.mode || "home";
    aux.dataset.narrow = layout.narrow ? "true" : "false";
    aux.dataset.narrowView = (layout.narrow && state.narrowView === "preview" && state.selected) ? "preview" : "tree";
    aux.dataset.maximized = state.maximized ? "true" : "false";
    const toggle = document.getElementById("auxToggle");
    toggle.setAttribute("aria-expanded", state.auxOpen ? "true" : "false");
    const label = state.auxOpen ? "关闭侧边栏" : "打开侧边栏";
    toggle.setAttribute("aria-label", label);
    toggle.title = label;
    return layout;
  }

  function renderAux() {
    const aux = document.getElementById("wbAux");
    const prevTree = document.getElementById("treeScroll")?.scrollTop ?? 0;
    const prevPv = document.getElementById("pvBody")?.scrollTop ?? 0;
    const prevMode = state._renderedMode;
    const prevSelected = state._renderedSelected;
    if (state.auxOpen) {
      const body = state.mode === "home" ? renderHome() : state.mode === "browser" ? renderBrowser() : renderFiles();
      aux.innerHTML = '<span class="aux-resize" data-act="resize-aux" role="separator" aria-orientation="vertical" aria-label="调整辅助栏宽度"></span>' + body;
    } else {
      aux.innerHTML = "";
    }
    applyLayout();
    state._renderedMode = state.mode;
    state._renderedSelected = state.selected;
    if (state._resetTreeScroll) { state._resetTreeScroll = false; }
    else if (prevMode === state.mode) { const ts = document.getElementById("treeScroll"); if (ts) ts.scrollTop = prevTree; }
    if (state._resetPreviewScroll) { state._resetPreviewScroll = false; }
    else if (prevMode === state.mode && prevSelected === state.selected) { const pv = document.getElementById("pvBody"); if (pv) pv.scrollTop = prevPv; }
    bindScrollbars(aux);
    document.body.dataset.mode = state.mode;
  }

  /* ---------------- UI-SCROLL-001（UI-CR049-v1）：700ms 后隐藏 ---------------- */
  function bindScrollbars(root) {
    root.querySelectorAll("[data-scrollbar]").forEach((el) => {
      if (el.dataset.sbBound) return;
      el.dataset.sbBound = "1";
      let timer = 0;
      el.addEventListener("scroll", () => {
        el.classList.add("scrollbar-active");
        clearTimeout(timer);
        timer = setTimeout(() => el.classList.remove("scrollbar-active"), 700);
      }, { passive: true });
    });
  }

  /* ---------------- 交互 ---------------- */
  let toastTimer = 0;
  function toast(msg) {
    const el = document.getElementById("toast");
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("show"), 1800);
  }

  function enterTool(tool) {
    if (tool === "files") {
      state.mode = "files";
      state.query = "";
      state.error = null;
      state.loadingFile = false;
      state.narrowView = "tree";
      state._resetPreviewScroll = true;
      renderAux();
    } else if (tool === "browser") {
      state.mode = "browser";
      renderAux();
    }
  }

  function toggleDir(path) {
    if (state.expanded.has(path)) state.expanded.delete(path); else state.expanded.add(path);
    renderAux();
    const row = document.querySelector('#wbAux .fm-row[data-path="' + cssEscape(path) + '"]');
    if (row) { row.setAttribute("tabindex", "0"); row.focus({ preventScroll: true }); }
  }
  function cssEscape(value) { return (window.CSS && CSS.escape) ? CSS.escape(value) : String(value).replace(/["\\]/g, "\\$&"); }

  function openFileInteractive(path) {
    state.selected = path;
    state.error = null;
    state.loadingFile = true;
    state.mdView = "preview";
    state.focusPath = path;
    state._resetPreviewScroll = true;
    ancestorsOf(path).forEach((p) => state.expanded.add(p));
    if (state._layout && state._layout.narrow) state.narrowView = "preview";
    const seq = ++state.openSeq;
    renderAux();
    setTimeout(() => {
      if (seq !== state.openSeq) return;
      const node = findNode(path);
      if (!node) return;
      state.loadingFile = false;
      renderAux();
    }, 180);
  }

  function closeAux() {
    state.openSeq += 1;
    state.auxOpen = false;
    renderAux();
  }

  function reopenAux() {
    state.auxOpen = true;
    renderAux();
  }

  function handleAction(el) {
    const act = el.dataset.act;
    if (!act || act === "resize-aux") return;
    if (act === "back-home") { state.mode = "home"; state.query = ""; state._resetPreviewScroll = true; renderAux(); return; }
    if (act === "back-tree") { state.narrowView = "tree"; renderAux(); const row = document.querySelector('#wbAux .fm-row[aria-current="true"]'); if (row) row.focus({ preventScroll: true }); return; }
    if (act === "clear-search") { state.query = ""; state._resetTreeScroll = true; renderAux(); const input = document.getElementById("fmSearch"); if (input) input.focus(); return; }
    if (act === "retry-tree") { state.treeError = false; renderAux(); toast("已重新读取项目目录"); return; }
    if (act === "retry-file") {
      state.error = null;
      state.loadingFile = true;
      state._resetPreviewScroll = true;
      const seq = ++state.openSeq;
      renderAux();
      setTimeout(() => { if (seq !== state.openSeq) return; state.loadingFile = false; renderAux(); }, 380);
      return;
    }
    if (act === "md-view") { state.mdView = el.dataset.view; state._resetPreviewScroll = true; renderAux(); return; }
    if (act === "copy-path") { toast("已复制路径：" + (state.selected || "")); return; }
    if (act === "open-editor") { toast("在编码页签中打开 " + (state.selected || "") + "（设计演示）"); return; }
    if (act === "refresh") {
      el.classList.add("is-spinning");
      setTimeout(() => el.classList.remove("is-spinning"), 650);
      toast("已重新读取项目目录");
      return;
    }
    if (act === "maximize") { state.maximized = !state.maximized; renderAux(); return; }
    if (act === "close-aux") { closeAux(); return; }
  }

  document.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const actEl = target.closest("[data-act]");
    if (actEl) { handleAction(actEl); return; }
    const tool = target.closest("[data-tool]");
    if (tool) { enterTool(tool.dataset.tool); return; }
    const row = target.closest(".fm-row");
    if (row) {
      const path = row.dataset.path;
      state.focusPath = path;
      if (row.dataset.type === "dir") toggleDir(path);
      else openFileInteractive(path);
    }
  });

  document.getElementById("auxToggle").addEventListener("click", () => {
    if (state.auxOpen) closeAux(); else reopenAux();
  });

  document.getElementById("themeBtn").addEventListener("click", () => {
    state.theme = state.theme === "dark" ? "light" : "dark";
    applyTheme();
  });

  function applyTheme() {
    document.documentElement.dataset.theme = state.theme;
    const btn = document.getElementById("themeBtn");
    btn.innerHTML = ic(state.theme === "dark" ? "sun" : "moon", 16);
    btn.setAttribute("aria-label", state.theme === "dark" ? "切换到浅色主题" : "切换到深色主题");
    btn.title = state.theme === "dark" ? "切换到浅色主题" : "切换到深色主题";
  }

  document.getElementById("wbAux").addEventListener("input", (event) => {
    const t = event.target;
    if (t && t.id === "fmSearch") {
      state.query = t.value;
      state.focusPath = "";
      state._resetTreeScroll = true;
      renderAux();
      const input = document.getElementById("fmSearch");
      if (input) { input.focus(); const n = input.value.length; try { input.setSelectionRange(n, n); } catch {} }
    }
  });

  /* ---- 目录树宽度拖动（内侧分隔条） ---- */
  let dragSplit = null;
  function setTreeWidth(width) {
    const body = document.querySelector("#wbAux .fm-body");
    if (!body) return;
    const maxW = Math.min(320, Math.max(180, (state._layout?.eff ?? 720) - 1 - 300));
    const w = Math.max(180, Math.min(maxW, width));
    state.treeWidth = w;
    body.style.setProperty("--tree-w", w + "px");
    const split = document.querySelector("#wbAux .fm-split");
    if (split) { split.setAttribute("aria-valuenow", String(w)); split.setAttribute("aria-valuemax", String(maxW)); }
  }
  document.addEventListener("pointerdown", (event) => {
    const t = event.target instanceof Element ? event.target : null;
    if (!t) return;
    const split = t.closest(".fm-split");
    if (split) {
      if (!state._layout || state._layout.narrow) return;
      event.preventDefault();
      split.classList.add("dragging");
      try { split.setPointerCapture(event.pointerId); } catch {}
      dragSplit = { split, startX: event.clientX, startW: state.treeWidth, pointerId: event.pointerId };
      return;
    }
    const handle = t.closest(".aux-resize");
    if (handle) {
      event.preventDefault();
      handle.classList.add("dragging");
      try { handle.setPointerCapture(event.pointerId); } catch {}
      dragAux = { handle, startX: event.clientX, startW: state._layout?.eff ?? 360, mode: state.mode, pointerId: event.pointerId };
    }
  });
  let dragAux = null;
  document.addEventListener("pointermove", (event) => {
    if (dragSplit) {
      setTreeWidth(Math.round(dragSplit.startW + (event.clientX - dragSplit.startX)));
      return;
    }
    if (dragAux) {
      const dx = dragAux.startX - event.clientX;
      const min = dragAux.mode === "files" ? 480 : 280;
      const max = dragAux.mode === "files" ? 1000 : 520;
      const w = Math.round(Math.max(min, Math.min(max, dragAux.startW + dx)));
      if (dragAux.mode === "files") state.filesPref = w; else state.homePref = w;
      applyLayout();
      if (state.mode === "files") setTreeWidth(state.treeWidth);
    }
  });
  function endDrag() {
    if (dragSplit) { dragSplit.split.classList.remove("dragging"); try { dragSplit.split.releasePointerCapture(dragSplit.pointerId); } catch {} dragSplit = null; }
    if (dragAux) { dragAux.handle.classList.remove("dragging"); try { dragAux.handle.releasePointerCapture(dragAux.pointerId); } catch {} dragAux = null; }
  }
  document.addEventListener("pointerup", endDrag);
  document.addEventListener("pointercancel", endDrag);

  /* ---- 键盘：树导航、分隔条、Escape 返回目录 ---- */
  function focusTreeRow(path) {
    const rows = Array.from(document.querySelectorAll("#wbAux .fm-row"));
    const row = rows.find((r) => r.dataset.path === path);
    if (!row) return;
    rows.forEach((r) => r.setAttribute("tabindex", "-1"));
    row.setAttribute("tabindex", "0");
    state.focusPath = path;
    row.focus({ preventScroll: true });
    if (typeof row.scrollIntoView === "function") row.scrollIntoView({ block: "nearest" });
  }
  function handleTreeKey(event) {
    const rows = Array.from(document.querySelectorAll("#wbAux .fm-row"));
    const index = rows.indexOf(event.target);
    if (index < 0) return;
    const row = rows[index];
    const path = row.dataset.path;
    const isDir = row.dataset.type === "dir";
    let next = null;
    if (event.key === "ArrowDown") next = rows[Math.min(rows.length - 1, index + 1)];
    else if (event.key === "ArrowUp") next = rows[Math.max(0, index - 1)];
    else if (event.key === "Home") next = rows[0];
    else if (event.key === "End") next = rows[rows.length - 1];
    if (next) { event.preventDefault(); focusTreeRow(next.dataset.path); return; }
    if (event.key === "ArrowRight" && isDir) {
      event.preventDefault();
      if (row.getAttribute("aria-expanded") !== "true") toggleDir(path);
      else if (rows[index + 1]) focusTreeRow(rows[index + 1].dataset.path);
      return;
    }
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      if (isDir && row.getAttribute("aria-expanded") === "true") { toggleDir(path); return; }
      const parent = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
      focusTreeRow(parent);
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (isDir) toggleDir(path); else openFileInteractive(path);
    }
  }
  document.addEventListener("keydown", (event) => {
    const t = event.target instanceof Element ? event.target : null;
    if (event.key === "Escape" && state.mode === "files" && state._layout && state._layout.narrow && state.narrowView === "preview") {
      state.narrowView = "tree";
      renderAux();
      const current = document.querySelector('#wbAux .fm-row[aria-current="true"]');
      if (current) current.focus({ preventScroll: true });
      return;
    }
    if (t && t.closest(".fm-row") && event.target.classList.contains("fm-row")) { handleTreeKey(event); return; }
    if (t && t.closest(".fm-split") && ["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      const maxW = Math.min(320, Math.max(180, (state._layout?.eff ?? 720) - 1 - 300));
      let next = state.treeWidth;
      if (event.key === "ArrowLeft") next -= 12;
      else if (event.key === "ArrowRight") next += 12;
      else if (event.key === "Home") next = 180;
      else if (event.key === "End") next = maxW;
      setTreeWidth(next);
    }
  });

  window.addEventListener("resize", () => { renderAux(); });

  /* ---------------- 初始化 ---------------- */
  function init() {
    document.querySelectorAll("[data-ic]").forEach((el) => { el.innerHTML = ic(el.dataset.ic, Number(el.dataset.size) || 16); });
    applyTheme();
    applyScene(SCENE);
    renderAux();
    document.body.dataset.ready = "1";
  }
  init();
})();
