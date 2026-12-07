/* UI-CR111-FEAT023-v3.2 revision2：在 UI-CR107-FEAT023-v5.1 设置壳内组合已评审业务工具行。
   直接导入 feat023-tools-cr111/tools.js 的原始行，并按 baseline.js 的作者全序
   重排既有 58 行，使同壳组内顺序与既有 standalone 有效稿一致；不复制产品源。 */
(function (root) {
  "use strict";

  const D = root.DEMO;
  const rows = root.CR111_TOOL_ROWS;
  const baselineRows = root.BASE_TOOL_ROWS;
  const groupIds = { "项目与需求": "requirements", "服务器": "servers", "其他": "other" };

  if (!D?.settings || !Array.isArray(D.settings.toolTree)) {
    throw new Error("FEAT-023 adapter：设置工具树尚未载入");
  }
  if (!Array.isArray(rows) || rows.length !== 13) {
    throw new Error("FEAT-023 adapter：原始业务工具行必须为 13 条");
  }
  if (!Array.isArray(baselineRows) || baselineRows.length !== 58) {
    throw new Error("FEAT-023 adapter：作者基线必须为 58 条");
  }

  const builtin = D.settings.toolTree.find((group) => group.id === "nestcraft");
  if (!builtin || !Array.isArray(builtin.tools) || !builtin.kind?.startsWith("builtin")) {
    throw new Error("FEAT-023 adapter：未找到 NestCraft 内置工具组");
  }

  const categories = {};
  const added = rows.map((row) => {
    if (!Array.isArray(row) || row.length < 7) {
      throw new Error("FEAT-023 adapter：业务工具行结构无效");
    }
    const [id, group, risk, , desc, , state] = row;
    const category = groupIds[group];
    if (!category) {
      throw new Error(`FEAT-023 adapter：不支持的业务工具分组 ${group}`);
    }
    const name = `workbench.${id}`;
    categories[name] = category;
    return { name, risk, desc, on: state === "ready" };
  });

  const existing = new Set(builtin.tools.map((tool) => tool.name));
  const duplicates = added.filter((tool) => existing.has(tool.name));
  if (duplicates.length) {
    throw new Error(`FEAT-023 adapter：工具重复 ${duplicates.map((tool) => tool.name).join("、")}`);
  }

  builtin.tools.push(...added);
  const byName = new Map(builtin.tools.map((tool) => [tool.name, tool]));
  const baselineNames = baselineRows.map((row) => row?.name);
  if (baselineNames.some((name) => typeof name !== "string") || new Set(baselineNames).size !== baselineRows.length) {
    throw new Error("FEAT-023 adapter：作者基线名称无效或重复");
  }
  const missing = baselineNames.filter((name) => !byName.has(name));
  if (missing.length) {
    throw new Error(`FEAT-023 adapter：设置工具树缺少作者基线行 ${missing.join("、")}`);
  }
  const baselineNameSet = new Set(baselineNames);
  const orderedBaseline = baselineNames.map((name) => byName.get(name));
  const remaining = builtin.tools.filter((tool) => !baselineNameSet.has(tool.name));
  if (remaining.length !== added.length) {
    throw new Error(`FEAT-023 adapter：作者基线外工具应为 ${added.length} 条，实际 ${remaining.length} 条`);
  }
  builtin.tools.splice(0, builtin.tools.length, ...orderedBaseline, ...remaining);
  root.CR111_TOOL_CATEGORY = Object.freeze(categories);
  root.CR111_FEAT023_ADAPTER = Object.freeze({
    version: "UI-CR111-FEAT023-v3.2",
    revision: 2,
    shell: "UI-CR107-FEAT023-v5.1",
    source: "docs/UI/feat023-tools-cr111/tools.js",
    orderSource: "docs/UI/feat023-tools-cr111/baseline.js",
    added: added.length,
    totalBuiltin: builtin.tools.length,
    groupOrder: Object.freeze(["基础", "搜索", "项目与需求", "知识库", "服务器", "其他"])
  });
})(window);
