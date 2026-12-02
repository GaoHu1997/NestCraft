(() => {
  const params = new URLSearchParams(location.search);
  const html = document.documentElement;
  const scenarioSelect = document.querySelector("#scenario");
  const block = document.querySelector("#thinking-block");
  const label = document.querySelector("#thinking-label");
  const live = document.querySelector("#think-live");
  const duration = document.querySelector("#thinking-duration");
  const body = document.querySelector("#thinking-content");
  const themeButton = document.querySelector("#theme-toggle");
  const fullThinking = [
    "先核对已授权的项目需求、稳定标识和源文件版本。",
    "逐个场景检查正常路径、失败路径、权限边界及状态迁移。",
    "对照有效的设计版本，列明实现位置与需要运行的验证。",
    "如果发现源文件变化，会重读当前基线并重新核验对应证据。",
    "任何未验证的外部服务或用户验收都会明确保留为待完成。"
  ].join("\n\n");
  const examples = {
    "stream-short": { title: "正在核对已授权的项目需求和实现范围", label: "思考中", streaming: true, ms: null },
    "stream-long": { title: "正在逐条检查本次确认的需求来源、所属特性、用户故事场景、验收标准、当前设计版本、实现文件、授权边界以及每个正常、异常和权限分支对应的验证证据", label: "思考中", streaming: true, ms: null },
    "stream-empty": { title: "", label: "思考中", streaming: false, ms: null },
    "complete-duration": { title: "", label: "思考", streaming: false, ms: 18400 },
    "complete-unknown": { title: "", label: "思考", streaming: false, ms: null }
  };
  function applyScenario(value) {
    const s = examples[value] ?? examples["stream-short"];
    block.dataset.state = value;
    block.hidden = value === "stream-empty";
    label.textContent = s.label;
    live.textContent = s.title;
    live.title = s.title || "";
    duration.hidden = s.ms == null;
    duration.textContent = s.ms == null ? "" : `持续了 ${Math.floor(s.ms / 1000)} 秒`;
    if (!s.streaming && value.startsWith("complete-")) block.open = true;
    if (s.streaming) block.open = false;
  }
  scenarioSelect.value = params.get("scenario") || "stream-short";
  scenarioSelect.addEventListener("change", () => applyScenario(scenarioSelect.value));
  themeButton.addEventListener("click", () => {
    html.dataset.theme = html.dataset.theme === "dark" ? "light" : "dark";
  });
  html.dataset.theme = params.get("theme") === "dark" ? "dark" : "light";
  body.textContent = `${fullThinking}\n\n${fullThinking}\n\n${fullThinking}\n\n${fullThinking}`;
  applyScenario(scenarioSelect.value);
  window.__chatThinkingDesign = { version: "UI-CR107-FEAT010-v1", synthetic: true, fullThinkingLines: body.textContent.split("\n").length, applyScenario };
})();
