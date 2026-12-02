import assert from "node:assert/strict";
import { mergeMissingTerminalFailures, promoteLastTerminalFailure, turnFailureMessageId } from "../src/modules/chat/chatErrors.ts";

let checks = 0;
const check = (name, condition) => {
  assert.ok(condition, name);
  checks += 1;
};

const user = { id: "user-1", role: "user", createdAt: 1 };
const localError = {
  id: "error-session-1-2",
  role: "error",
  turnId: "turn-1",
  kind: "turnFailure",
  content: "失败",
  createdAt: 4,
};
const persistedError = {
  id: turnFailureMessageId("turn-1"),
  role: "error",
  turnId: "turn-1",
  kind: "turnFailure",
  content: "失败",
  createdAt: 4,
};

check("本地终态错误 ID 与后端持久化 ID 对齐", persistedError.id === "msg-turn-1-failure");
const existing = mergeMissingTerminalFailures([user, persistedError], [user, localError]);
check("同轮快照已有错误时不保留本地重复项",
  existing.length === 2 && existing.filter(message => message.turnId === "turn-1").length === 1);

const merged = mergeMissingTerminalFailures([user, { id: "stream-1", role: "assistant", createdAt: 3 }], [user, localError]);
check("快照暂缺错误时保留本地终态错误", merged.some(message => message.id === localError.id));
check("补回错误不重复其他快照消息", merged.filter(message => message.id === user.id).length === 1);

const promoted = promoteLastTerminalFailure([
  user,
  { id: "assistant-1", role: "assistant", createdAt: 2 },
  localError,
  { id: "tool-1", role: "tool_result", createdAt: 5 },
  { id: "agent-1", role: "subagent", createdAt: 6 },
]);
check("错误之后还有迟到过程块时仍移到本轮末位", promoted.at(-1)?.id === localError.id);
check("提升错误不改变其他块顺序",
  promoted.slice(0, -1).map(message => message.id).join(",") === "user-1,assistant-1,tool-1,agent-1");

const nextTurn = promoteLastTerminalFailure([
  user,
  localError,
  { id: "assistant-1", role: "assistant", createdAt: 5 },
  { id: "user-2", role: "user", createdAt: 6 },
  { id: "assistant-2", role: "assistant", createdAt: 7 },
]);
check("错误只在本轮内提升，不跨过下一条用户消息", nextTurn.findIndex(message => message.id === "user-2") > nextTurn.findIndex(message => message.id === localError.id));

const legacyFailure = { id: "legacy", role: "system", kind: "turnFailure", createdAt: 3 };
check("system+turnFailure 也识别为终态错误", promoteLastTerminalFailure([user, legacyFailure, { id: "late", role: "assistant" }]).at(-1)?.id === "legacy");

console.log(`BUG-033 前端错误合并回归：${checks} 项通过`);
