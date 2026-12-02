/* UI-CR111-FEAT005-v1.7-candidate.1: 合成业务代码及语义输出，不是仓库提取或真实模型运行。 */
(() => {
  'use strict';
  const reservationCore = `type Actor = { id: string; workspaceId: string; role: 'member' | 'admin' };
type Slot = { id: string; workspaceId: string; capacity: number; reserved: number };
type Reservation = { id: string; ownerId: string; slotId: string; state: 'confirmed' | 'cancelled' };
type Store = {
  getSlot(id: string): Slot | undefined;
  getReservation(id: string): Reservation | undefined;
  findActive(ownerId: string, slotId: string): Reservation | undefined;
  transaction<T>(fn: () => T): T;
  saveReservation(reservation: Reservation): void;
  incrementReserved(slotId: string, amount: number): void;
};

export function createReservation(actor: Actor, slotId: string, store: Store) {
  if (!actor.id) throw new Error('authentication_required');
  const slot = store.getSlot(slotId);
  if (!slot) throw new Error('slot_not_found');
  if (slot.workspaceId !== actor.workspaceId) {
    throw new Error('workspace_forbidden');
  }
  return store.transaction(() => {
    const active = store.findActive(actor.id, slotId);
    if (active) return { reservation: active, reused: true };
    if (slot.reserved >= slot.capacity) {
      throw new Error('slot_full');
    }
    const reservation: Reservation = {
      id: crypto.randomUUID(),
      ownerId: actor.id,
      slotId,
      state: 'confirmed'
    };
    store.incrementReserved(slotId, 1);
    store.saveReservation(reservation);
    return { reservation, reused: false };
  });
}

export function cancelReservation(actor: Actor, id: string, store: Store) {
  const reservation = store.getReservation(id);
  if (!reservation) throw new Error('reservation_not_found');
  const slot = store.getSlot(reservation.slotId);
  if (!slot || slot.workspaceId !== actor.workspaceId) {
    throw new Error('workspace_forbidden');
  }
  if (actor.id !== reservation.ownerId && actor.role !== 'admin') {
    throw new Error('owner_or_admin_required');
  }
  if (reservation.state === 'cancelled') {
    return { reservation, reused: true };
  }
  return store.transaction(() => {
    reservation.state = 'cancelled';
    store.saveReservation(reservation);
    store.incrementReserved(reservation.slotId, -1);
    return { reservation, reused: false };
  });
}

export function availableCapacity(slot: Slot) {
  return Math.max(0, slot.capacity - slot.reserved);
}

export function validateSlot(slot: Slot) {
  if (!Number.isInteger(slot.capacity) || slot.capacity < 1) {
    throw new Error('invalid_capacity');
  }
  if (!Number.isInteger(slot.reserved) || slot.reserved < 0) {
    throw new Error('invalid_reserved');
  }
  if (slot.reserved > slot.capacity) {
    throw new Error('over_capacity');
  }
  return slot;
}`;
  const reservationLines = reservationCore.split('\n').length;
  const reservations = reservationCore + '\n' + Array.from({ length: 460 - reservationLines }, (_, index) => {
    const line = reservationLines + index + 1;
    return index === 0
      ? '// 合成冻结分页语料（设计夹具，不是真实仓库正文）'
      : `// 冻结审计行 ${line} · 仅用于验证 200 行分页、页失败与越界状态的可见反馈`;
  }).join('\n');
  const members = `type Actor = { id: string; workspaceId: string; role: 'member' | 'admin' };
type Invite = { email: string; workspaceId: string; state: 'pending' | 'accepted' };
type Store = { findInvite(workspaceId: string, email: string): Invite | undefined; saveInvite(invite: Invite): void };

export function inviteMember(actor: Actor, rawEmail: string, store: Store) {
  if (actor.role !== 'admin') throw new Error('admin_required');
  const email = rawEmail.trim().toLowerCase();
  if (!email.includes('@')) throw new Error('invalid_email');
  const existing = store.findInvite(actor.workspaceId, email);
  if (existing) return { invite: existing, reused: true };
  const invite: Invite = { email, workspaceId: actor.workspaceId, state: 'pending' };
  store.saveInvite(invite);
  return { invite, reused: false };
}`;
  const source = [
    { id: 'source-reservation', path: 'src/reservations.ts', language: 'javascript-typescript', text: reservations },
    { id: 'source-members', path: 'src/members.ts', language: 'javascript-typescript', text: members }
  ];
  const range = (id, first, last) => {
    const file = source.find(s => s.id === id), lines = file.text.split('\n');
    const startLine = lines.findIndex(line => line.includes(first)) + 1;
    const endLine = last ? lines.findIndex((line, i) => i >= startLine - 1 && line.includes(last)) + 1 : startLine;
    return { fileId: id, startLine, endLine, symbol: id === 'source-members' ? 'inviteMember' : startLine < 38 ? 'createReservation' : 'cancelReservation' };
  };
  const claims = [
    { id: 'claim-capacity', type: '边界', text: '剩余容量不足时拒绝创建，错误为 slot_full；成功分支在事务内增加名额并保存 confirmed 记录。', evidence: range('source-reservation', 'if (slot.reserved >=', 'return { reservation, reused: false }') },
    { id: 'claim-workspace', type: '权限', text: '预约时段必须属于操作者当前空间；跨空间请求返回 workspace_forbidden。', evidence: range('source-reservation', 'if (slot.workspaceId !==', "throw new Error('workspace_forbidden')") },
    { id: 'claim-deduplicate', type: '幂等', text: '同一操作者与时段已有有效预约时，返回原记录，reused 为 true。', evidence: range('source-reservation', 'const active =', 'if (active) return') },
    { id: 'claim-cancel', type: '权限与状态', text: '仅预约本人或管理员可以取消；已取消记录直接返回，不再次释放名额。', evidence: range('source-reservation', "if (actor.id !==", 'return { reservation, reused: true }') },
    { id: 'claim-release', type: '写入', text: '取消事务先将记录设为 cancelled，再将时段 reserved 减一。', evidence: range('source-reservation', "reservation.state = 'cancelled'", 'return { reservation, reused: false }') },
    { id: 'claim-members', type: '权限与校验', text: '只有管理员可以邀请；邮箱去除两端空格并转小写，缺少 @ 时拒绝。', evidence: range('source-members', "if (actor.role !==", "throw new Error('invalid_email')") }
  ];
  const scenario = (id, title, branch, given, when, then, claimIds) => ({ id, title, branch, given, when, then, claimIds, ac: `${given}，当${when}，则${then}` });
  const nodes = [
    { id: 'e-reservation', kind: 'Epic', parent: null, title: '用户可靠地预约与释放服务名额', value: '让用户在容量与归属约束内管理预约。该业务成果分组为推断，待用户核定。', claims: ['claim-capacity', 'claim-cancel'], scenarios: [] },
    { id: 'f-reservation', kind: 'Feature', parent: 'e-reservation', title: '创建预约并保护时段容量', value: '把有效用户的预约请求转成受容量约束的记录，并避免重复占位。', claims: ['claim-capacity', 'claim-workspace', 'claim-deduplicate'], scenarios: [] },
    { id: 's-create', kind: 'Story', parent: 'f-reservation', title: '在可用时段创建预约', value: '作为当前空间的用户，我希望预约可用时段，以便获得确认的服务名额。用户角色与业务价值为推断。', claims: ['claim-capacity', 'claim-workspace', 'claim-deduplicate'], scenarios: [
      scenario('SC-DEMO-CREATE-01', '有名额时创建成功', '正常', '用户已认证，时段属于当前空间且未满', '用户请求创建预约', '在事务中增加名额并保存 confirmed 记录', ['claim-capacity']),
      scenario('SC-DEMO-CREATE-02', '重复请求复用记录', '替代', '同一用户在同一时段已有有效预约', '再次请求预约', '返回已有记录且 reused 为 true，不再占位', ['claim-deduplicate']),
      scenario('SC-DEMO-CREATE-03', '拒绝跨空间预约', '权限', '目标时段不属于用户当前空间', '请求创建预约', '返回 workspace_forbidden，不进入写入事务', ['claim-workspace'])
    ] },
    { id: 's-full', kind: 'Story', parent: 'f-reservation', title: '名额耗尽时收到明确反馈', value: '作为预约用户，我希望名额耗尽时得到明确结果，避免系统保存超额预约。', claims: ['claim-capacity'], scenarios: [
      scenario('SC-DEMO-FULL-01', '容量边界拒绝', '边界', '当前 reserved 大于或等于 capacity', '用户请求创建新预约', '返回 slot_full，不新建记录或增加名额', ['claim-capacity'])
    ] },
    { id: 'f-cancel', kind: 'Feature', parent: 'e-reservation', title: '取消预约并释放名额', value: '让预约本人或管理员受控取消，重复取消不重复释放容量。', claims: ['claim-cancel', 'claim-release'], scenarios: [] },
    { id: 's-cancel', kind: 'Story', parent: 'f-cancel', title: '受权限约束地取消预约', value: '作为预约本人或管理员，我希望取消记录并恢复名额；其他成员不能取消。', claims: ['claim-cancel', 'claim-release'], scenarios: [
      scenario('SC-DEMO-CANCEL-01', '本人取消有效预约', '正常', '预约有效且操作者为预约本人', '用户取消预约', '事务中写 cancelled 并释放一次名额', ['claim-release']),
      scenario('SC-DEMO-CANCEL-02', '非本人且非管理员', '权限', '操作者不是预约本人且不具有 admin 角色', '请求取消', '返回 owner_or_admin_required，不改变记录', ['claim-cancel']),
      scenario('SC-DEMO-CANCEL-03', '重复取消', '替代', '预约已经 cancelled', '再次取消', '返回原记录，不重复释放名额', ['claim-cancel'])
    ] },
    { id: 'e-workspace', kind: 'Epic', parent: null, title: '管理员维护协作空间', value: '通过受控邀请建立空间协作关系。原始业务目标与分组待确认。', claims: ['claim-members'], scenarios: [] },
    { id: 'f-members', kind: 'Feature', parent: 'e-workspace', title: '管理成员邀请', value: '规范邮箱并限制管理员创建邀请，已有邀请可复用。', claims: ['claim-members'], scenarios: [] },
    { id: 's-members', kind: 'Story', parent: 'f-members', title: '管理员邀请新成员', value: '作为管理员，我希望发起格式合规的成员邀请；这里只观察到保存邀请，没有邮件发送证据。', claims: ['claim-members'], scenarios: [
      scenario('SC-DEMO-MEMBER-01', '管理员提交合规邮箱', '正常', '操作者为 admin，邮箱规范化后包含 @', '请求邀请', '保存 pending 邀请或复用已有邀请', ['claim-members']),
      scenario('SC-DEMO-MEMBER-02', '成员或无效邮箱被拒绝', '异常', '操作者非 admin 或输入邮箱缺少 @', '请求邀请', '分别返回 admin_required 或 invalid_email', ['claim-members'])
    ] }
  ];
  window.RRV_FIXTURE = { synthetic: true, version: 'synthetic-reservation-v1', source, claims, nodes, coverage: {
    // 宿主 DTO 形状的合成投影；路径和原因只复现宿主会展示的值，不从名称推导证据。
    provenance: 'host-shaped synthetic projection; native omission values replayed read-only',
    reasonLabels: {
      not_utf8_product_source: '非 UTF-8 产品源码',
      snapshot_budget_exceeded: '超出快照预算',
      model_did_not_analyze_declared_file: '模型未分析已声明文件'
    },
    snapshots: {
      reservation: {
        snapshotId: '23d64b02734f0a8aebc6c2de7ec21b8aad7549d7cb32bd9b8b9263d0ec6514ea',
        manifestHash: 'f59e08f37719fb74d5b32088a19fc9ab24baa0c4b63f52646fc51bf1f4de0f48'
      },
      members: {
        snapshotId: '936ba644aea156bc541ea32b875f721c3e45e01558129ff227e9f12c6838f147',
        manifestHash: '3028c1ec9a0ae2435cd6fdc4dc14f3a78056ded1bd4d76118be70a4cd8f85b5d'
      },
      capacity: {
        snapshotId: 'd6840e5d30db21a9df9b09c0d8c579a72031f599455847e3ab8a98f14397091b',
        manifestHash: 'b4778d0aa0943c32e4f212f3d58b81d23bf55a863a9c9d17b7d5c2df52d813ad'
      },
      legacy: {
        snapshotId: 'd463d4fa72579ecca6eb513b8aa4b83c54b4dcda9a5102e4c0362f11723f4780',
        manifestHash: '4309a9f6f8d4c9536744917d202fdef48ce8e891d5611d3c7b3b11f4c3199ed3'
      }
    },
    coverages: {
      partial: {
        analyzedFileIds: ['source-reservation', 'source-members'],
        omitted: [
          { fileId: null, relativePath: 'src/invalid.ts', reason: 'not_utf8_product_source' },
          { fileId: null, relativePath: 'src/oversize.ts', reason: 'snapshot_budget_exceeded' }
        ],
        partial: true
      },
      modelAdded: {
        analyzedFileIds: ['source-reservation', 'source-members'],
        omitted: [
          { fileId: null, relativePath: 'src/invalid.ts', reason: 'not_utf8_product_source' },
          { fileId: null, relativePath: 'src/oversize.ts', reason: 'snapshot_budget_exceeded' },
          { fileId: 'source-order', relativePath: 'src/order.ts', reason: 'model_did_not_analyze_declared_file' }
        ],
        partial: true
      },
      historyMembers: {
        analyzedFileIds: ['source-members'],
        omitted: [
          { fileId: null, relativePath: 'src/invite-batch.ts', reason: 'snapshot_budget_exceeded' },
          { fileId: 'source-invite-mailer', relativePath: 'src/invite-mailer.ts', reason: 'model_did_not_analyze_declared_file' }
        ],
        partial: true
      },
      complete: {
        analyzedFileIds: ['source-reservation', 'source-members', 'source-order'],
        omitted: [],
        partial: false
      }
    },
    views: {
      partial: {
        draftId: 'DEMO-DRAFT-RSV-A',
        revision: 4,
        snapshotKey: 'reservation',
        coverageKey: 'partial',
        titleNode: 's-create',
        state: 'awaiting_review',
        historyRevisions: {
          '1': { snapshotKey: 'legacy', coverageKey: 'complete', entries: [{ id: 's-create', title: '在可用时段创建预约（历史修订 1）', value: '该只读样例代表修订 1 当时保存的候选正文；不安装到当前草稿。' }] },
          '2': { snapshotKey: 'legacy', coverageKey: 'complete', entries: [{ id: 's-create', title: '在可用时段创建预约（历史修订 2）', value: '该只读样例代表修订 2 当时保存的候选正文；当前草稿、选择与计划保持不变。' }] },
          '3': { snapshotKey: 'legacy', coverageKey: 'complete', entries: [{ id: 's-create', title: '在可用时段创建预约（历史修订 3）', value: '该只读样例代表修订 3 当时保存的候选正文；旧决定不继承为当前授权。' }] }
        }
      },
      modelAdded: {
        draftId: 'DEMO-DRAFT-RSV-A',
        revision: 4,
        snapshotKey: 'reservation',
        coverageKey: 'modelAdded',
        titleNode: 's-create',
        state: 'awaiting_review'
      },
      unknown: {
        draftId: 'DEMO-DRAFT-LEGACY-D',
        revision: 1,
        snapshotKey: 'legacy',
        coverageKey: null,
        titleNode: 's-cancel',
        state: 'awaiting_review'
      },
      historyMembers: {
        draftId: 'DEMO-DRAFT-MEM-B',
        revision: 2,
        snapshotKey: 'members',
        coverageKey: 'historyMembers',
        titleNode: 's-members',
        state: 'rejected',
        historyRevisions: {
          '1': { snapshotKey: 'legacy', coverageKey: 'complete', entries: [{ id: 's-members', title: '管理员邀请新成员（历史修订 1）', value: '该只读样例代表修订 1 当时保存的候选正文；拒绝状态来自当前草稿 head。' }] }
        }
      },
      historyComplete: {
        draftId: 'DEMO-DRAFT-CAP-C',
        revision: 1,
        snapshotKey: 'capacity',
        coverageKey: 'complete',
        titleNode: 's-full',
        state: 'accepted_candidate'
      }
    },
    current: {
      partial: 'partial',
      modelAdded: 'modelAdded',
      unknown: 'unknown',
      multi: 'partial'
    },
    history: ['partial', 'historyMembers', 'historyComplete', 'unknown']
  }, unknowns: [
    '原始史诗分组、原编号、历史确认与编码授权无法由当前源码唯一恢复。',
    '持久化 Store 的事务隔离级别、线上唯一索引与并发竞争实现未提供，不能据接口名断言数据库保证。',
    '邀请邮件投递、支付、取消时间限制与跨服务行为没有源码证据；不得补成已实现规则。',
    '本样例没有真实模型运行、语义保真分数或用户验收；这里只演示审核流程。'
  ] };
})();
