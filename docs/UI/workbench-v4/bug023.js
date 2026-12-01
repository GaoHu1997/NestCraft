/* UI-BUG023-v1：仅加载时机仿真；复用完整现行页面，不连接真实IPC或文件。 */
(function () {
  if (!new URLSearchParams(location.search).has("bug023")) return;
  const states = new Map(), timers = new Map();
  const failure = new URLSearchParams(location.search).get("state") === "error";
  function wrap(name, key) {
    const original = Screens[name];
    if (typeof original !== "function") return;
    Screens[name] = function (project) {
      const id = project.id + ":" + key;
      if (!states.has(id)) {
        states.set(id, "loading");
        timers.set(id, setTimeout(() => { states.set(id, failure ? "error" : "ready"); timers.delete(id); UI.render(); }, 900));
      }
      if (states.get(id) === "ready") return original.apply(this, arguments);
      if (states.get(id) === "error") return '<div class="empty" role="alert"><b>读取资料失败</b><p>演示目录暂时不可访问，请重试；当前会话和草稿仍保留。</p><button class="btn" data-bug023-retry="' + id + '">重试</button></div>';
      return '<div class="empty" role="status" aria-live="polite"><b>读取资料…</b></div>';
    };
  }
  wrap("designTab", "design"); wrap("tasksTab", "tasks"); wrap("codeTab", "code");
  document.addEventListener("click", event => {
    const button = event.target.closest("[data-bug023-retry]");
    if (!button) return;
    states.set(button.dataset.bug023Retry, "ready"); UI.render();
  });
  window.Bug023Design = { version: "UI-BUG023-v1", states, timers };
  const project = UI.D.projects.find(item => item.kind === "code");
  if (project) UI.openWindow("project", project.id, project.name, { projectTab: "workbench" });
})();
