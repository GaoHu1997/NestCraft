const sections = {
  PRD: {
    root: ["产品", "变更记录"].map(name => ({ name, dir: true })),
    files: [
      "PRD-001-个人Agent界面需求.md",
      "PRD-large.md",
      "CR-027-Code项目设计资料与按需加载.md",
      "CR-049-滚动条仅在滚动时显示.md",
      "CR-127-编码区布局与目录加载优化.md",
      "BUG-043-设计资料目录分页.md"
    ]
  },
  UI: {
    root: [{ name: "历史", dir: true }],
    files: ["UI-CR027-设计资料四入口.md", "UI-BUG043-设计资料目录分页.md", "UI-CR049-滚动条按需显示.md"]
  },
  LLD: {
    root: [{ name: "ADR", dir: true }],
    files: ["LLD-CR027-设计资料与按需工具契约.md", "LLD-CR127-编码目录加载与布局调整.md"]
  },
  DB: {
    root: [],
    files: ["DB-CR027-设计资料索引与模型记录.md"]
  }
};
let section = "PRD";
let path = [];
let extraPage = false;
let forcedState = "";
let selected = "PRD-001-个人Agent界面需求.md";
let largeIndex = 0;
const scrollTimers = new Map();

const root = document.documentElement;
const list = document.querySelector("#file-list");
const more = document.querySelector("#more");
const parent = document.querySelector("#parent");
const state = document.querySelector("#browser-state");
const pathLabel = document.querySelector("#browser-path");
const largeRange = document.querySelector("#large-range");
const largePosition = document.querySelector("#large-position");
const largeText = document.querySelector("#large-text");
const largePrevious = document.querySelector("#large-previous");
const largeNext = document.querySelector("#large-next");
const largeBaseline = largeText.textContent;
const largePages = [
  { range: "原件字节 0–65536 / 134217728", suffix: "", position: "第 1 段" },
  { range: "原件字节 65536–131072 / 134217728", suffix: "\n\n## 第二段\n\n下一段读取期间保留当前片段，读取成功后从新的源文件字节边界开始显示。", position: "第 2 段" },
  { range: "原件字节 131072–196608 / 134217728", suffix: "\n\n## 第三段\n\n上一段只复用最近窗口缓存；失败不会替换当前正文，文档切换会释放读取租约。", position: "第 3 段" },
];

function records() {
  const data = sections[section];
  if (!path.length) return [...data.root, ...data.files.map(name => ({ name, dir: false }))];
  return Array.from({ length: 42 }, (_, index) => ({ name: `归档设计-${String(index + 1).padStart(2, "0")}.md`, dir: false }));
}

function renderLargeWindow() {
  const page = largePages[largeIndex];
  largeRange.textContent = page.range;
  largePosition.textContent = page.position;
  largePrevious.disabled = largeIndex === 0;
  largeNext.disabled = largeIndex === largePages.length - 1;
  largeText.textContent = largeBaseline + page.suffix;
}

function render() {
  const rows = forcedState === "empty" ? [] : records();
  if (forcedState !== "empty" && extraPage) {
    rows.push(...Array.from({ length: 18 }, (_, index) => ({ name: `后续资料-${String(index + 1).padStart(2, "0")}.md`, dir: false })));
  }
  pathLabel.textContent = `docs/${section}/${path.map(item => item + "/").join("")}`;
  parent.hidden = !path.length;
  list.innerHTML = rows.map(item => `<button class="file-row ${!item.dir && item.name === selected ? "selected" : ""}" role="treeitem" data-name="${item.name}" data-dir="${item.dir}"><span class="kind">${item.dir ? "▰" : "MD"}</span><span class="name">${item.name}${item.dir ? "/" : ""}</span></button>`).join("");
  more.hidden = forcedState === "loading" || forcedState === "empty" || !path.length || rows.length < 10;
  state.className = `browser-state${forcedState === "error" ? " error" : ""}`;
  state.textContent = forcedState === "loading" ? "正在读取下一页…旧目录仍可用" : forcedState === "error" ? "刷新失败：当前旧目录和正文已保留" : forcedState === "empty" ? "当前目录没有可列出的资料" : rows.length ? `已载入 ${rows.length} 项 · 滚动接近底部继续读取` : "";
  const large = forcedState === "large";
  document.querySelector("#large-window").hidden = !large;
  document.querySelector("#editor-pane").hidden = forcedState !== "editing";
  document.querySelector("#document").hidden = large || forcedState === "editing";
  if (large) renderLargeWindow();
}

list.addEventListener("click", event => {
  const row = event.target.closest(".file-row");
  if (!row) return;
  if (row.dataset.dir === "true") {
    forcedState = "loading";
    render();
    setTimeout(() => { path.push(row.dataset.name); forcedState = ""; render(); }, 180);
  } else {
    selected = row.dataset.name;
    document.querySelector("#current-path").textContent = `docs/${section}/${path.map(item => item + "/").join("")}${selected}`;
    render();
  }
});

parent.addEventListener("click", () => { path.pop(); forcedState = ""; extraPage = false; render(); });
more.addEventListener("click", () => {
  forcedState = "loading";
  render();
  setTimeout(() => { forcedState = ""; extraPage = true; render(); }, 220);
});
list.addEventListener("scroll", () => {
  if (!more.hidden && forcedState !== "loading" && list.scrollHeight - list.scrollTop - list.clientHeight < 48) more.click();
});
document.querySelector("#refresh").addEventListener("click", () => {
  forcedState = "loading";
  render();
  setTimeout(() => { forcedState = ""; render(); }, 220);
});
document.querySelectorAll(".rail").forEach(button => button.addEventListener("click", () => {
  document.querySelector(".rail.active")?.classList.remove("active");
  button.classList.add("active");
  section = button.dataset.section;
  path = [];
  extraPage = false;
  forcedState = "";
  selected = sections[section].files[0] || "";
  document.querySelector("#document-title").textContent = selected || `暂无 ${section} 资料`;
  document.querySelector("#current-path").textContent = selected ? `docs/${section}/${selected}` : `docs/${section}/`;
  render();
}));
document.querySelector("#toggle-files").addEventListener("click", event => {
  const pane = document.querySelector("#side-pane");
  pane.classList.toggle("hidden");
  event.currentTarget.setAttribute("aria-pressed", String(!pane.classList.contains("hidden")));
});
document.querySelector("#close-files").addEventListener("click", () => {
  document.querySelector("#side-pane").classList.add("hidden");
  document.querySelector("#toggle-files").setAttribute("aria-pressed", "false");
});
document.querySelector("#edit-doc").addEventListener("click", event => {
  const editing = !document.querySelector("#editor-pane").hidden;
  document.querySelector("#editor-pane").hidden = editing;
  document.querySelector("#large-window").hidden = true;
  document.querySelector("#document").hidden = !editing;
  event.currentTarget.textContent = editing ? "编辑" : "预览";
});
document.querySelectorAll("[data-state]").forEach(button => button.addEventListener("click", () => {
  forcedState = button.dataset.state;
  if (forcedState === "normal") { forcedState = ""; extraPage = false; }
  if (forcedState === "large") {
    largeIndex = 0;
    path = [];
    selected = "PRD-large.md";
    document.querySelector("#current-path").textContent = `docs/${section}/PRD-large.md`;
  }
  render();
}));
largePrevious.addEventListener("click", () => {
  if (largeIndex === 0) return;
  largeIndex--;
  renderLargeWindow();
});
largeNext.addEventListener("click", () => {
  if (largeIndex >= largePages.length - 1) return;
  largeIndex++;
  renderLargeWindow();
});
document.querySelector("[data-theme-toggle]").addEventListener("click", () => {
  root.dataset.theme = root.dataset.theme === "dark" ? "light" : "dark";
});
document.querySelectorAll(".scroll-region").forEach(region => region.addEventListener("scroll", () => {
  const pending = scrollTimers.get(region);
  if (pending) clearTimeout(pending);
  region.classList.add("scrollbar-active");
  scrollTimers.set(region, setTimeout(() => {
    region.classList.remove("scrollbar-active");
    scrollTimers.delete(region);
  }, 700));
}));

render();
