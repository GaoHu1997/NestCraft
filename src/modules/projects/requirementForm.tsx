/** CR-073：需求实体表单与 front matter 工具的共享模块。
 *  由「编辑需求」弹窗（Workspace.tsx）与导图右侧内联编辑面板（requirements）共用，
 *  保证校验规则、AC 编号规则与写回格式只有一个来源。 */
import { Field } from "@/components/ui";
import type { RequirementNode } from "@/api";

export interface NodeForm {
  title: string;
  status: string;
  owner: string;
  summary: string;
  estimate: string;
  acs: string;
  body: string;
}

export const NODE_STATUSES = ["待澄清", "待确认", "已就绪", "设计中", "开发中", "验证中", "待验收", "已完成", "阻塞", "取消"];

export const blankNodeForm = (): NodeForm => ({ title: "", status: "待澄清", owner: "", summary: "", estimate: "", acs: "", body: "" });

/** 手动新建需求时的默认正文骨架：与逆向统一格式同构，只给每节填写说明，不含示例数据。 */
export function defaultRequirementBody(kind: RequirementNode["kind"]): string {
  if (kind === "epic") return [
    "## 业务说明",
    "",
    "### 业务目标",
    "填写：该史诗对应的简短、稳定的业务目标或领域成果。",
    "",
    "### 目标用户与价值",
    "填写：目标角色是谁，完成后获得什么价值。",
    "",
    "### 范围与边界",
    "填写：本次包含什么、明确不包含什么。",
    "",
    "### 成功标准",
    "填写：业务成果的衡量标准，汇总子特性验收结果，不复制用户故事验收标准。",
    "",
    "## 子项",
    "填写：下属特性链接。",
    "",
    "## 相关文档",
    "填写：适用的需求、方案、数据或界面资料链接。",
    "",
  ].join("\n");
  if (kind === "feature") return [
    "## 业务说明",
    "",
    "### 能力目标",
    "填写：支撑所属史诗的完整业务能力。",
    "",
    "### 用户价值",
    "填写：用户获得的价值。",
    "",
    "### 范围与边界",
    "填写：能力包含与不包含的内容。",
    "",
    "### 业务规则",
    "填写：该能力的业务规则与判定口径。",
    "",
    "### 依赖与约束",
    "填写：前置依赖、外部约束与限制。",
    "",
    "## 子项",
    "填写：下属用户故事链接。",
    "",
    "## 相关文档",
    "填写：适用的数据库模型及 PRD／LLD／UI 资料链接；数据库不适用时写明依据。",
    "",
  ].join("\n");
  if (kind === "story") return [
    "## 业务说明",
    "",
    "### 用户故事",
    "填写：作为……，我希望……，以便……。",
    "",
    "### 范围与边界",
    "填写：本故事包含与不包含的内容。",
    "",
    "### 逻辑设计",
    "",
    "#### 输入",
    "填写：输入字段、业务含义、单位、来源与校验条件。",
    "",
    "#### 输出",
    "填写：输出结果、单位、明细、状态与副作用。",
    "",
    "#### 计算与规则",
    "填写：公式、取值与判定规则、变量含义及适用条件；非计算故事写具体判定、映射或筛选规则。",
    "",
    "#### 处理流程",
    "填写：按顺序写输入检查、数据取得、规则处理、结果生成与完成条件。",
    "",
    "#### 分支与异常",
    "填写：条件→处理→结果，包括空值、权限、失败与恢复。",
    "",
    "#### 精度与边界",
    "填写：日期口径、舍入模式与阶段、数值精度与上下限；不适用时写明依据。",
    "",
    "### 待核验项",
    "填写：资料无法确认、需进一步核实的口径与缺项。",
    "",
    "## 相关文档",
    "填写：适用的数据库模型及 PRD／LLD／UI 资料链接；数据库不适用时写明依据。",
    "",
  ].join("\n");
  return "";
}

export function frontMatter(text: string): Record<string, string> {
  const block = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)?.[1] ?? "";
  return Object.fromEntries(block.split(/\r?\n/).map(line => /^([^:]+):\s*(.*)$/.exec(line)).filter((m): m is RegExpExecArray => !!m).map(m => [m[1].trim(), m[2].trim().replace(/^"|"$/g, "")]));
}

export function patchFrontMatter(text: string, fields: Record<string, string>): string {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  const lines = match ? match[1].split(/\r?\n/) : [];
  for (const [key, value] of Object.entries(fields)) {
    const i = lines.findIndex(line => line.startsWith(`${key}:`));
    const line = `${key}: ${value.replace(/[\r\n]/g, " ")}`;
    if (i < 0) lines.push(line); else lines[i] = line;
  }
  return `---\n${lines.join("\n")}\n---\n\n${match ? text.slice(match[0].length).trimStart() : text.trimStart()}`;
}

export function stripFrontMatter(md: string): string {
  if (md.startsWith("---")) {
    const end = md.indexOf("---", 3);
    if (end >= 0) return md.slice(end + 3).trimStart();
  }
  return md;
}

export function acSection(body: string): string {
  return /(?:^|\n)##\s+验收标准[^\n]*\n([\s\S]*?)(?=\n##\s|$)/.exec(body)?.[1].trim() ?? "";
}

export function writeAcSection(body: string, acs: string): string {
  const section = /(?:^|\n)##\s+验收标准[^\n]*\n[\s\S]*?(?=\n##\s|$)/;
  if (section.test(body)) return body.replace(section, `\n## 验收标准\n\n${acs.trim()}\n`);
  return acs.trim() ? `${body.trimEnd()}\n\n## 验收标准\n\n${acs.trim()}\n` : body;
}

/** 可观察验收条目：每行一条，保留已有 AC 编号，缺编号则按序号补齐。 */
export function normalizeAcs(raw: string, entityId: string): string {
  return raw.split(/\r?\n/).filter(line => line.trim())
    .map((line, i) => /AC-/.test(line) ? line.trim() : `- AC-${entityId}-${String(i + 1).padStart(2, "0")}：${line.trim()}`)
    .join("\n");
}

export const KIND_DIR: Record<string, string> = { epic: "Epic", feature: "Feature", story: "Story", bug: "Story" };

export function NodeFields({ kind, form, setForm, parent, disabled }: {
  kind: RequirementNode["kind"];
  form: NodeForm;
  setForm: (f: NodeForm) => void;
  parent: string;
  disabled: boolean;
}) {
  const field = (key: keyof NodeForm, value: string) => setForm({ ...form, [key]: value });
  return <div className="project-form-grid">
    <div className="form-two"><Field label="类型"><input className="input" value={{ epic: "史诗 Epic", feature: "特性 Feature", story: "用户故事 Story", bug: "缺陷 Bug", vision: "愿景 Vision" }[kind]} readOnly /></Field>
      <Field label="状态"><select className="input" value={form.status} disabled={disabled} onChange={e => field("status", e.target.value)}>{[...new Set([...NODE_STATUSES, form.status])].map(s => <option key={s}>{s}</option>)}</select></Field></div>
    <Field label="标题"><input className="input" value={form.title} disabled={disabled} onChange={e => field("title", e.target.value)} /></Field>
    <Field label="摘要"><textarea className="textarea" rows={2} value={form.summary} disabled={disabled} onChange={e => field("summary", e.target.value)} /></Field>
    <div className="form-two"><Field label="负责人"><input className="input" value={form.owner} disabled={disabled} onChange={e => field("owner", e.target.value)} /></Field><Field label="工作量"><input className="input" value={form.estimate} disabled={disabled} placeholder="例如：2 人日" onChange={e => field("estimate", e.target.value)} /></Field></div>
    {(kind === "story" || kind === "bug") && <Field label="可观察验收（每行一条，保留已有 AC 编号）"><textarea className="textarea mono" rows={4} value={form.acs} disabled={disabled} onChange={e => field("acs", e.target.value)} /></Field>}
    <Field label="所属"><input className="input" value={parent} readOnly /></Field>
    <Field label="正文（Markdown）" hint="保留未涉及的章节、历史记录和 AC 编号。"><textarea className="textarea mono" rows={8} value={form.body} disabled={disabled} onChange={e => field("body", e.target.value)} /></Field>
  </div>;
}
