/* UI-BUG055-v1：完全合成的导航夹具；不调用 IPC、网络、文件系统或 shell。 */
(() => {
  "use strict";

  const byId = id => document.getElementById(id);
  const shell = byId("reader-shell");
  const article = byId("reader-article");
  const readerScroll = byId("reader-scroll");
  const fileList = byId("file-list");
  const docById = new Map();

  const docs = [
    { id: "entry", name: "入口说明.md", path: "项目/指南/入口说明.md", title: "从引用打开目标文档", kind: "entry" },
    { id: "release", name: "发布流程.md", path: "项目/指南/发布流程.md", title: "发布流程", sections: [
      ["preflight", "发布前检查", "先确认目标版本、变更清单和可恢复位置。以下内容是导航定位的合成章节。"],
      ["rollback", "回滚步骤", "当发布后的检查未通过，先停止后续变更，再按记录顺序恢复到上一个可用版本。每一步都保留对应的核对点。"],
      ["verify", "恢复后复核", "恢复完成后检查版本标识、索引状态和用户可见内容；结论记录在同一份合成维护记录中。"]
    ] },
    { id: "project-index", name: "索引说明.md", path: "项目/索引说明.md", title: "索引说明", sections: [
      ["build-state", "构建状态", "索引状态说明当前演示数据是否可用于查找。这里的描述是固定夹具，不代表真实索引或后台运行。"],
      ["source-scope", "来源范围", "记录资料库内的相对位置和当前文档版本；目标身份以文件路径为准。"],
      ["refresh-notes", "更新记录", "示例条目用于检查右侧目录是否与正文标题一致。"]
    ] },
    { id: "api", name: "接口 约定.md", path: "项目/接口 约定.md", title: "接口约定", sections: [
      ["field-boundary", "字段边界", "路径和片段分别处理；目标文档先确认可用，再定位标题。原始引用文字不因导航而改写。"],
      ["encoding", "编码示例", "空格和中文文件名属于合成路径示例，用于展示相对路径和百分号编码。"]
    ] },
    { id: "project-config", name: "配置规范.md", path: "项目/配置规范.md", title: "配置规范", sections: [["source-scope", "来源范围", "项目目录内的配置约定示例。"]] },
    { id: "archive-index", name: "索引说明.md", path: "归档/索引说明.md", title: "归档索引说明", sections: [
      ["archive-state", "归档状态", "此处是另一个同名文件，路径不同。选择它后文件树、标题和目录都会指向本页。"],
      ["archive-reason", "归档说明", "合成历史记录保留原路径，不会覆盖项目目录中的同名文件。"]
    ] },
    { id: "archive-config", name: "配置规范.md", path: "归档/配置规范.md", title: "归档配置规范", sections: [["archive-state", "归档状态", "第二份同名配置文件的合成内容。"]] },
    { id: "archive-history", name: "维护记录.md", path: "归档/维护记录.md", title: "维护记录", sections: [["history", "变更摘要", "供左侧文件选择与目录联动演示。"]] },
    { id: "glossary", name: "术语表.md", path: "参考/术语表.md", title: "术语表", sections: [["terms", "常用术语", "这里是只用于设计检查的合成词条。"]] },
    { id: "decisions", name: "决策记录.md", path: "参考/决策记录.md", title: "决策记录", sections: [["decision", "当前决定", "没有真实项目决定或用户数据。"]] },
    { id: "checklist", name: "检查清单.md", path: "参考/检查清单.md", title: "检查清单", sections: [["check", "检查项", "树中其他文件均为固定合成样例。"]] }
  ];
  docs.forEach(doc => docById.set(doc.id, doc));

  const routes = {
    "md-release": { docId: "release", anchor: "rollback" },
    "md-index": { docId: "project-index", anchor: "build-state" },
    "md-encoded": { docId: "api", anchor: "field-boundary" },
    "wiki-release": { docId: "release", anchor: "rollback" },
    "wiki-index": { candidates: [
      { docId: "project-index", anchor: "build-state", heading: "构建状态" },
      { docId: "archive-index", anchor: "archive-state", heading: "归档状态" }
    ] },
    "missing-file": { error: "missing-file" },
    "missing-heading": { docId: "release", anchor: "heading-not-present", requestedHeading: "未收录标题" },
    "blocked-parent": { error: "outside-library" },
    "blocked-http": { error: "external-url" },
    "blocked-script": { error: "script-url" }
  };

  let currentDocId = "entry";
  let candidateReturnFocus = null;
  let candidateRouteId = null;
  let tocVisible = window.matchMedia("(min-width: 1001px)").matches;
  let wasMobile = window.matchMedia("(max-width: 640px)").matches;

  function linkMarkup(id, label, state, source) {
    return `<a class="cr055-link" href="#design-link" role="link" data-nav-id="${id}" data-link-state="${state}">${label}</a><code>${source}</code>`;
  }

  function entryBody() {
    return `
      <p>这份合成指南说明文档之间的引用方式。普通 Markdown 链接可以指向同目录文件 ${linkMarkup("md-release", "发布流程", "resolved", "[发布流程](./发布流程.md#回滚步骤)")}，也可以从库内子目录引用上级目录 ${linkMarkup("md-index", "索引说明", "resolved", "[索引说明](../索引说明.md#构建状态)")}。含空格的目标路径可写作 ${linkMarkup("md-encoded", "接口约定", "resolved", "[接口约定](../接口%20约定.md#字段边界)")}。</p>
      <p>Wiki 链接 ${linkMarkup("wiki-release", "发布流程 · 回滚步骤", "resolved", "[[发布流程#回滚步骤]]")} 也应切换到目标文件并定位标题。遇到两个同名目标时，${linkMarkup("wiki-index", "索引说明", "ambiguous", "[[索引说明]]")} 会先列出完整路径，必须由用户选择。</p>
      <p>普通链接指向不存在的文件时，${linkMarkup("missing-file", "旧版清单", "missing", "[旧版清单](./旧版清单.md#版本)")} 只显示 Reader 消息，不创建文件。若文件已打开但章节缺失，${linkMarkup("missing-heading", "这个章节", "missing", "[这个章节](./发布流程.md#未收录标题)")} 会打开目标并提示未找到章节。</p>
      <p>库内解析会拒绝越出根目录的 ${linkMarkup("blocked-parent", "相对路径", "blocked", "[相对路径](../../../库外/记录.md)")}、HTTP 地址 ${linkMarkup("blocked-http", "外部资料", "blocked", "[外部资料](https://example.invalid/guide)")} 与脚本协议 ${linkMarkup("blocked-script", "脚本地址", "blocked", "[脚本地址](javascript:alert(1))")}；这些链接只展示拒绝状态，不触发网络或脚本。</p>
      <section><h2 id="link-forms" data-heading-id="link-forms">相对路径与标题</h2>
        <p>路径以当前文档所在目录为起点，规范化后仍须位于资料库根目录内。空格和中文路径可按一次百分号解码处理；精确相对路径不回退到其他目录的同名文件。</p>
      </section>
      <section><h2 id="wiki-forms" data-heading-id="wiki-forms">同名链接选择</h2>
        <p>候选显示文件名、完整库内相对路径和目标章节。候选按钮直接打开对应文件；取消或关闭候选不改变本页内容、文件树选中和滚动位置。</p>
      </section>
      <section><h2 id="missing-and-blocked" data-heading-id="missing-and-blocked">不可用目标</h2>
        <p>缺失、读取失败或安全拒绝沿用 Reader 顶部消息条，不重置当前正文滚动。普通链接缺失只提示，不创建文件。</p>
      </section>
      <section><h2 id="same-document" data-heading-id="same-document">本页定位</h2>
        <p>本页标题和脚注定位沿用现行 Reader。跨文档定位只在目标正文读取完成后执行；目标文件打开但未找到章节时，消息为“已打开目标文件，但未找到章节：未收录标题”。</p>
      </section>
      <section><h2 id="long-reading" data-heading-id="long-reading">连续阅读示例</h2>
        ${Array.from({ length: 7 }, (_, i) => `<p>合成阅读段落 ${i + 1}：文件树、正文和标题目录保留各自原生滚动；成功导航落在目标章节，缺失或拒绝时来源文档和滚动位置不变。</p>`).join("")}
      </section>`;
  }

  function documentBody(doc) {
    if (doc.kind === "entry") return entryBody();
    const sections = doc.sections || [];
    return sections.map(([id, heading, text], sectionIndex) => `
      <section><h2 id="${id}" data-heading-id="${id}">${heading}</h2>
        <p>${text}</p>
        <p>此段是「${doc.path}」的合成正文，用于检查跨文件标题定位后，正文与右侧目录保持同一文档状态。</p>
      </section>`).join("") + `<section><h2 id="review-notes" data-heading-id="review-notes">阅读说明</h2>${Array.from({ length: 5 }, (_, i) => `<p>合成阅读内容 ${i + 1}：切换文件后，目标正文按已选目标显示。链接选择只用于本地演示，不读取或写入磁盘。</p>`).join("")}</section>`;
  }

  function renderDocument(docId, anchor = null) {
    const doc = docById.get(docId);
    if (!doc) return false;
    const headings = doc.kind === "entry" ? ["link-forms", "wiki-forms", "missing-and-blocked", "same-document", "long-reading"] : (doc.sections || []).map(section => section[0]).concat("review-notes");
    if (anchor && !headings.includes(anchor)) return false;

    currentDocId = doc.id;
    article.innerHTML = `<h1 id="document-title" tabindex="-1">${doc.title}</h1>${documentBody(doc)}`;
    byId("filename").textContent = doc.name;
    fileList.querySelectorAll("[data-doc-id]").forEach(button => {
      const selected = button.dataset.docId === doc.id;
      button.classList.toggle("selected", selected);
      if (selected) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    });
    buildToc();
    readerScroll.scrollTop = 0;
    if (anchor) {
      const target = [...article.querySelectorAll("[data-heading-id]")].find(node => node.dataset.headingId === anchor);
      if (!target) return false;
      const top = target.getBoundingClientRect().top - readerScroll.getBoundingClientRect().top + readerScroll.scrollTop - 14;
      readerScroll.scrollTo({ top: Math.max(0, top), behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
      setCurrentToc(anchor);
      byId("reader-status").textContent = `已打开 · 已定位「${target.textContent}」`;
      target.setAttribute("tabindex", "-1");
      window.setTimeout(() => target.focus({ preventScroll: true }), 0);
      setHash(anchor);
    } else {
      byId("reader-status").textContent = "阅读 · 合成样例";
      setHash(null);
    }
    closeFeedback();
    closeFilePanelAfterNavigation();
    return true;
  }

  function setHash(anchor) {
    const next = `${window.location.pathname}${window.location.search}${anchor ? `#${encodeURIComponent(anchor)}` : ""}`;
    try { window.history.replaceState(null, "", next); } catch { /* file:// 下的演示仍以可见界面状态为准。 */ }
  }

  function buildToc() {
    const headings = [...article.querySelectorAll("h2[data-heading-id]")];
    const list = byId("toc-list");
    list.replaceChildren();
    headings.forEach((heading, index) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "toc-link";
      button.dataset.heading = heading.dataset.headingId;
      button.textContent = heading.textContent;
      button.setAttribute("aria-current", index === 0 ? "location" : "false");
      list.append(button);
    });
  }

  function setCurrentToc(id) {
    byId("toc-list").querySelectorAll("[data-heading]").forEach(button => {
      button.setAttribute("aria-current", button.dataset.heading === id ? "location" : "false");
    });
  }

  function syncTocToScroll() {
    const top = readerScroll.getBoundingClientRect().top + 56;
    let active = null;
    article.querySelectorAll("h2[data-heading-id]").forEach(heading => {
      if (heading.getBoundingClientRect().top <= top) active = heading.dataset.headingId;
    });
    if (active) setCurrentToc(active);
  }

  function showFeedback(message) {
    byId("feedback-message").textContent = message;
    byId("link-feedback").hidden = false;
  }

  function closeFeedback() {
    byId("link-feedback").hidden = true;
  }

  function errorMessage(kind) {
    const messages = {
      "missing-file": "目标文件不存在。当前仍停留在来源文档；普通 Markdown 缺失链接不会自动新建文件。",
      "outside-library": "已拒绝：解析后的路径位于资料库根目录之外。来源文档与滚动位置保持不变。",
      "external-url": "已拒绝：HTTP 地址不会自动打开或发送网络请求。来源文档与滚动位置保持不变。",
      "script-url": "已拒绝：脚本协议不执行。来源文档与滚动位置保持不变。"
    };
    return messages[kind] || "链接无法安全解析。来源文档与滚动位置保持不变。";
  }

  function openCandidateChooser(routeId, candidates) {
    candidateRouteId = routeId;
    candidateReturnFocus = document.activeElement;
    const options = byId("candidate-options");
    options.replaceChildren();
    candidates.forEach((candidate, index) => {
      const doc = docById.get(candidate.docId);
      const button = document.createElement("button");
      button.type = "button";
      button.className = "candidate-option";
      button.setAttribute("aria-label", `${doc.name}，${doc.path}，定位标题：${candidate.heading}`);
      button.innerHTML = `<strong>${doc.name}</strong><code>${doc.path}</code><small>定位标题：${candidate.heading}</small>`;
      button.addEventListener("click", () => {
        const route = routes[candidateRouteId];
        const choice = route?.candidates?.[index];
        closeCandidateChooser(false);
        if (choice) navigateTo(choice, true);
      });
      options.append(button);
    });
    byId("candidate-backdrop").hidden = false;
    options.querySelector("button")?.focus();
  }

  function closeCandidateChooser(restoreFocus = true) {
    byId("candidate-backdrop").hidden = true;
    candidateRouteId = null;
    if (restoreFocus && candidateReturnFocus instanceof HTMLElement && candidateReturnFocus.isConnected) candidateReturnFocus.focus({ preventScroll: true });
    candidateReturnFocus = null;
  }

  function navigateTo(route, sourceLink = true) {
    if (byId("demo-mode").value === "read-error") {
      showFeedback("目标文档读取失败（合成错误）。当前正文、文件树选中和滚动位置均保留。可切回正常解析后重试。");
      return false;
    }
    const targetDoc = route && docById.get(route.docId);
    if (!targetDoc) {
      showFeedback(errorMessage("missing-file"));
      return false;
    }
    if (route.anchor) {
      const targetHeadings = targetDoc.kind === "entry" ? ["link-forms", "wiki-forms", "missing-and-blocked", "same-document", "long-reading"] : (targetDoc.sections || []).map(section => section[0]).concat("review-notes");
      if (!targetHeadings.includes(route.anchor)) {
        const opened = renderDocument(targetDoc.id, null);
        if (opened) {
          byId("reader-status").textContent = "已打开目标 · 标题未找到";
          showFeedback(`已打开目标文件，但未找到章节：${route.requestedHeading || route.anchor}。`);
        }
        return opened;
      }
    }
    const opened = renderDocument(targetDoc.id, route.anchor || null);
    if (!opened && sourceLink) showFeedback("目标内容尚不可定位。来源文档与滚动位置保持不变。");
    return opened;
  }

  function activateLink(linkId) {
    const route = routes[linkId];
    if (!route) {
      showFeedback("链接未能解析。来源正文与滚动位置保持不变。");
      return;
    }
    if (route.error) {
      showFeedback(errorMessage(route.error));
      return;
    }
    if (route.candidates) {
      openCandidateChooser(linkId, route.candidates);
      return;
    }
    navigateTo(route, true);
  }

  function applyTocVisibility() {
    const narrow = window.matchMedia("(max-width: 1000px)").matches;
    // 继承原 Reader 的 show-toc 方向：宽屏时该类收起，中窄屏时打开抽屉。
    shell.classList.toggle("show-toc", narrow ? tocVisible : !tocVisible);
    byId("toc-toggle").setAttribute("aria-expanded", String(tocVisible));
  }

  function toggleFilePanel() {
    const mobile = window.matchMedia("(max-width: 640px)").matches;
    if (mobile) shell.classList.toggle("panel-open");
    else shell.classList.toggle("tree-collapsed");
    const open = mobile ? shell.classList.contains("panel-open") : !shell.classList.contains("tree-collapsed");
    byId("panel-toggle").setAttribute("aria-expanded", String(open));
  }

  function closeFilePanelAfterNavigation() {
    if (window.matchMedia("(max-width: 640px)").matches) {
      shell.classList.remove("panel-open");
      byId("panel-toggle").setAttribute("aria-expanded", "false");
    }
  }

  function handleResponsiveResize() {
    const mobile = window.matchMedia("(max-width: 640px)").matches;
    if (mobile && !wasMobile) {
      // Entering the narrow layout always starts with both side overlays closed.
      shell.classList.remove("panel-open");
      tocVisible = false;
      byId("panel-toggle").setAttribute("aria-expanded", "false");
    }
    wasMobile = mobile;
    applyTocVisibility();
  }

  function init() {
    renderDocument("entry");
    fileList.addEventListener("click", event => {
      const button = event.target.closest("[data-doc-id]");
      if (!button) return;
      renderDocument(button.dataset.docId, null);
    });
    article.addEventListener("click", event => {
      const link = event.target.closest("[data-nav-id]");
      if (!link) return;
      event.preventDefault();
      activateLink(link.dataset.navId);
    });
    byId("toc-list").addEventListener("click", event => {
      const button = event.target.closest("[data-heading]");
      if (!button) return;
      const target = [...article.querySelectorAll("[data-heading-id]")].find(node => node.dataset.headingId === button.dataset.heading);
      if (!target) return;
      const top = target.getBoundingClientRect().top - readerScroll.getBoundingClientRect().top + readerScroll.scrollTop - 14;
      readerScroll.scrollTo({ top: Math.max(0, top), behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
      setCurrentToc(button.dataset.heading);
      setHash(button.dataset.heading);
    });
    readerScroll.addEventListener("scroll", syncTocToScroll, { passive: true });
    byId("candidate-cancel").addEventListener("click", () => closeCandidateChooser(true));
    byId("candidate-close").addEventListener("click", () => closeCandidateChooser(true));
    byId("candidate-backdrop").addEventListener("click", event => {
      if (event.target === byId("candidate-backdrop")) closeCandidateChooser(true);
    });
    document.addEventListener("keydown", event => {
      if (event.key === "Escape" && !byId("candidate-backdrop").hidden) {
        event.preventDefault();
        closeCandidateChooser(true);
      }
    });
    byId("panel-toggle").addEventListener("click", toggleFilePanel);
    byId("panel-close").addEventListener("click", () => {
      if (window.matchMedia("(max-width: 640px)").matches) shell.classList.remove("panel-open");
      else shell.classList.add("tree-collapsed");
      byId("panel-toggle").setAttribute("aria-expanded", "false");
    });
    byId("toc-toggle").addEventListener("click", () => { tocVisible = !tocVisible; applyTocVisibility(); });
    byId("theme-toggle").addEventListener("click", event => {
      const dark = document.documentElement.dataset.theme !== "dark";
      document.documentElement.dataset.theme = dark ? "dark" : "light";
      event.currentTarget.setAttribute("aria-pressed", String(dark));
      event.currentTarget.textContent = dark ? "切换浅色" : "切换深色";
    });
    byId("feedback-close").addEventListener("click", closeFeedback);
    window.addEventListener("resize", handleResponsiveResize, { passive: true });
    if (wasMobile) {
      shell.classList.remove("panel-open", "show-toc");
      tocVisible = false;
      byId("panel-toggle").setAttribute("aria-expanded", "false");
    }
    applyTocVisibility();
  }

  init();
})();
