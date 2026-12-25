/**
 * 栖造「数据库管理」嵌入式挂载入口：直接复用参考项目 NavKit 的完整工作台前端。
 * 样式已在 CSS 文件内统一加 `.dbkit-root` 作用域前缀，浮层由 overlayHost() 挂到同一作用域根。
 */
import "./styles/base.css";
import "./styles/connection-dialog.css";
import "./ui/searchable-select.css";
import "./embedded.css";
import { installSearchableSelects } from "./ui/SearchableSelect";
import { installSearchableInputs } from "./ui/SearchableInput";
import { App, type AppMountOptions } from "./core/App";

export interface DbkitHandle {
  dispose: () => void;
}

export async function mountDbkit(container: HTMLElement, options: AppMountOptions = {}): Promise<DbkitHandle> {
  (window as unknown as { __DBKIT_EMBEDDED__?: boolean }).__DBKIT_EMBEDDED__ = true;
  const scope = container.closest<HTMLElement>(".dbkit-root") ?? container;
  const disposeSelects = installSearchableSelects(scope);
  const disposeInputs = installSearchableInputs(scope);
  const app = new App(container, options);
  try {
    await app.init();
  } catch (error) {
    disposeSelects();
    disposeInputs();
    throw error;
  }
  // 嵌入栖造后由宿主窗口负责拖动/关闭，移除 NavKit 标题栏的原生拖动区域标记。
  container.querySelectorAll("[data-tauri-drag-region]").forEach(el => el.removeAttribute("data-tauri-drag-region"));
  let disposed = false;
  return {
    dispose: () => {
      if (disposed) return;
      disposed = true;
      disposeSelects();
      disposeInputs();
      container.innerHTML = "";
      document.querySelectorAll(".dbkit-root .dialog-backdrop, .dbkit-root .toast-host").forEach(el => el.remove());
    },
  };
}
