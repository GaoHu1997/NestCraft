/** 嵌入宿主时的浮层挂载点：对话框/菜单/提示统一挂到当前可见的作用域根 .dbkit-root 内，保证带前缀的样式生效。 */
export function overlayHost(): HTMLElement {
  const roots = Array.from(document.querySelectorAll<HTMLElement>(".dbkit-root"));
  return roots.find(el => el.offsetParent !== null) ?? roots[0] ?? document.body;
}
