/* UI-CR140-013-v1：仅演示场景定位，不联网、不保存真实配置。 */
(() => {
  const query = new URLSearchParams(location.search);
  if (query.get("theme") === "dark") document.documentElement.dataset.theme = "dark";
  const scenario = query.get("scene");
  setTimeout(() => {
    const scroll = document.querySelector(".settings-dialog .set-scroll");
    if (scroll && scenario === "scrolled") scroll.scrollTop = 520;
    if (scroll && scenario === "storage") document.getElementById("c91-g-storage")?.scrollIntoView({ block: "start" });
  }, 600);
})();
