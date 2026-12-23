/* UI-CR178-v1 设计原型交互：场景、主题、记忆开关、图片大图。
   仅操作本页合成夹具，不调用真实 CLI、模型、数据库或网络。 */
(() => {
  "use strict";

  const params = new URLSearchParams(location.search);
  const scenes = Array.from(document.querySelectorAll("[data-scene]"));
  const tabs = Array.from(document.querySelectorAll("[data-scene-tab]"));
  const themeToggle = document.getElementById("theme-toggle");

  function setScene(name, updateUrl) {
    const target = scenes.find(node => node.dataset.scene === name) ? name : "settings";
    scenes.forEach(node => { node.hidden = node.dataset.scene !== target; });
    tabs.forEach(tab => { tab.setAttribute("aria-selected", String(tab.dataset.sceneTab === target)); });
    if (updateUrl) {
      const next = new URL(location.href);
      next.searchParams.set("scene", target);
      history.replaceState(null, "", next);
    }
  }

  function setTheme(theme) {
    document.documentElement.dataset.theme = theme === "dark" ? "dark" : "light";
    if (themeToggle) themeToggle.checked = theme === "dark";
  }

  tabs.forEach(tab => tab.addEventListener("click", () => setScene(tab.dataset.sceneTab, true)));
  if (themeToggle) themeToggle.addEventListener("change", () => setTheme(themeToggle.checked ? "dark" : "light"));
  setScene(params.get("scene") || "settings", false);
  setTheme(params.get("theme") || "light");

  /* 记忆功能开关：右侧显示唯一状态；关闭表示停止AI读取、保存与自动提炼。 */
  const memorySwitch = document.getElementById("memory-inject-switch");
  const memoryState = document.getElementById("memory-inject-state");
  const hintOn = document.getElementById("memory-inject-hint");
  const hintOff = document.getElementById("memory-inject-hint-off");
  function paintMemorySwitch(on) {
    if (memorySwitch) memorySwitch.setAttribute("aria-checked", String(on));
    if (memoryState) memoryState.textContent = on ? "开启" : "关闭";
    if (hintOn) hintOn.hidden = !on;
    if (hintOff) hintOff.hidden = on;
  }
  if (memorySwitch) {
    paintMemorySwitch(memorySwitch.getAttribute("aria-checked") !== "false");
    memorySwitch.addEventListener("click", () => {
      paintMemorySwitch(memorySwitch.getAttribute("aria-checked") !== "true");
    });
  }

  /* 记忆浮层：点击按钮切换；点击浮层外或 Esc 关闭。 */
  function bindMemoryMenu(buttonId, menuId) {
    const button = document.getElementById(buttonId);
    const menu = document.getElementById(menuId);
    if (!button || !menu) return;
    button.addEventListener("click", event => {
      event.stopPropagation();
      menu.hidden = !menu.hidden;
    });
    menu.addEventListener("click", event => event.stopPropagation());
    document.addEventListener("click", () => { menu.hidden = true; });
    document.addEventListener("keydown", event => { if (event.key === "Escape") menu.hidden = true; });
  }
  bindMemoryMenu("open-memory-menu", "memory-menu");
  bindMemoryMenu("open-memory-menu-off", "memory-menu-off");

  /* 图片大图：同组图片切换；关闭后回到原按钮焦点。 */
  const lightbox = document.getElementById("lightbox");
  const lightboxImage = document.getElementById("lightbox-img");
  const lightboxCap = document.getElementById("lightbox-cap");
  const lightboxPos = document.getElementById("lightbox-pos");
  const closeButton = document.getElementById("lightbox-close");
  const prevButton = document.getElementById("lightbox-prev");
  const nextButton = document.getElementById("lightbox-next");
  let gallery = [];
  let index = 0;
  let returnFocus = null;

  function openGallery(buttons, start) {
    gallery = buttons;
    index = Math.max(0, Math.min(start, buttons.length - 1));
    returnFocus = buttons[index] || null;
    paintGallery();
    if (lightbox && !lightbox.open) lightbox.showModal();
  }
  function paintGallery() {
    const current = gallery[index];
    if (!current) return;
    const label = current.getAttribute("aria-label") || "图片";
    if (lightboxCap) lightboxCap.textContent = label;
    if (lightboxPos) lightboxPos.textContent = `${index + 1} / ${gallery.length}`;
    if (prevButton) prevButton.disabled = gallery.length < 2;
    if (nextButton) nextButton.disabled = gallery.length < 2;
  }
  document.querySelectorAll("[data-gallery]").forEach(button => {
    button.addEventListener("click", () => {
      const group = button.dataset.gallery;
      const buttons = Array.from(document.querySelectorAll(`[data-gallery="${group}"]`)).filter(node => node.offsetParent !== null);
      openGallery(buttons, buttons.indexOf(button));
    });
  });
  if (prevButton) prevButton.addEventListener("click", () => { index = (index - 1 + gallery.length) % gallery.length; paintGallery(); });
  if (nextButton) nextButton.addEventListener("click", () => { index = (index + 1) % gallery.length; paintGallery(); });
  if (closeButton) closeButton.addEventListener("click", () => lightbox && lightbox.close());
  if (lightbox) lightbox.addEventListener("close", () => { if (returnFocus && returnFocus.isConnected) returnFocus.focus(); });

  /* 供验证脚本读取的最小状态。 */
  window.__cr178 = {
    scene: () => scenes.find(node => !node.hidden)?.dataset.scene,
    memoryOn: () => memorySwitch?.getAttribute("aria-checked") !== "false",
    galleryOpen: () => Boolean(lightbox?.open),
    galleryPosition: () => lightboxPos?.textContent || "",
  };
})();
