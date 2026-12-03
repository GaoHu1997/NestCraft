/** CR-136：本地确定性提示词规范，不调用模型，不覆盖原稿。 */
export interface PromptCandidate {
  original: string;
  normalized: string;
  originalHash: string;
  createdAt: number;
}

export function promptHash(text: string): string {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return `fnv1a-${(hash >>> 0).toString(16).padStart(8, "0")}`;
}

function isReadonly(raw: string) {
  return /只读|不改文件|不修改文件|不修改源码|仅调研|只做调研|read[- ]?only/i.test(raw);
}

export function normalizePrompt(raw: string, nodeTitle = ""): PromptCandidate {
  const original = raw.trim();
  const title = nodeTitle.trim() || "当前节点";
  const readonly = isReadonly(original);
  const normalized = `【目标】
完成「${title}」的可复核工作，并明确给出结果、证据与未决项。

【原始要求（逐字保留）】
${original}

【输入】
1. 使用上游节点产物与本节点固定的文件快照。
2. 缺少必要输入时明确说明缺什么，不读取未授权范围，不补造事实。

【必须遵守】
1. 逐字保留原稿中的路径、命令、URL、数字、版本号、技术标识、范围、顺序、否定条件、授权强度和待确认状态。
2. 先核对原始要求，再执行；不得省略原稿中的限制。
3. ${readonly ? "保持只读：不修改文件、不写入源码、不创建提交。" : "只在原稿授权的范围内修改；未授权文件保持不动。"}
4. 事实必须有证据；不确定项单列，不把推断写成已验证结论。

【禁止事项】
1. 不扩大原稿范围，不擅自改变业务规则、权限或验收标准。
2. 不把未执行、失败或未验证的项目写成通过。
3. 不在输出中泄露密钥、令牌或无关的个人信息。

【输出格式】
1. 结论。
2. 实际执行或核对的内容。
3. 证据路径、命令结果或可复核依据。
4. 未决项、风险与需要用户确认的事项。

【完成判定】
逐条覆盖「原始要求」；每项都有结果或明确的未完成原因；没有无证据的完成声明。`;
  return {
    original: raw,
    normalized,
    originalHash: promptHash(raw),
    createdAt: Date.now(),
  };
}
