/**
 * lspClient.ts —— 编码区前端 LSP 客户端封装（CR-160）。
 *
 * 职责：
 * - 统一调用 Rust `lsp_*` Tauri 命令（文档同步、定义/实现/父类型/引用导航、Hover、只读外部库/反编译文档读取、状态查询）；
 * - 维护单文件版本号、防抖同步、以及只读外部 URI 识别（file:// 外部路径、jdt://、csharp-meta://、jar:、zip:）；
 * - 所有调用失败均安全降级，绝不抛异常阻断编辑或旧语法索引。
 */
import { invoke } from "@/api";
import { currentLspDocumentVersion, nextLspDocumentVersion } from "./documentVersions";

export type LspNavKind = "definition" | "implementation" | "typeDefinition" | "references";

export interface LspLocationTarget {
  uri: string;
  path: string;
  displayPath: string;
  isExternal: boolean;
  isDecompiled: boolean;
  packageLabel?: string | null;
  line: number;
  col: number;
  name: string;
  kind: string;
  relation?: string | null;
  preview: string;
}

export interface LspNavResult {
  engineReady: boolean;
  pluginId: string | null;
  status: "ready" | "needs_config" | "indexing" | "uninstalled" | "degraded" | "unsupported";
  message: string | null;
  targets: LspLocationTarget[];
}

export interface LspHoverResult {
  signature: string;
  documentation: string;
  engineLabel: string;
}

export interface LspStatusInfo {
  supported: boolean;
  pluginId: string | null;
  pluginName: string | null;
  status: "ready" | "needs_config" | "indexing" | "starting" | "uninstalled" | "degraded" | "unsupported";
  progressMessage: string | null;
  progressPercent: number | null;
  supportsImplementation: boolean;
  supportsDecompile: boolean;
}

export interface ReadonlyDocPayload {
  uri: string;
  displayName: string;
  displayPath: string;
  packageLabel: string;
  languageId: string;
  sourceKind: "external-file" | "jar-source" | "decompiled";
  content: string;
  readOnly: boolean;
}

/** 仅在存在 Tauri 宿主（或显式测试桥接）时启用后端 LSP 调用；避免离线单测额外等待。 */
export function hasLspBackend(): boolean {
  return typeof window !== "undefined" && Boolean((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__);
}

export function isVirtualOrExternalUri(pathOrUri: string): boolean {
  return /^(jdt|csharp-meta|csharp|jar|zip|jrt|file):/i.test(pathOrUri);
}

/** 当光标落在 `@Annotation` 的 `@` 字符上时，自动推进到紧随其后的注解类型标识符首字符。 */
export function adjustNavOffsetForAnnotation(text: string, offset: number): number {
  let pos = Math.max(0, Math.min(offset, text.length));
  if (pos < text.length && text[pos] === "@") {
    let next = pos + 1;
    while (next < text.length && (text[next] === " " || text[next] === "\t")) next++;
    if (next < text.length && /[A-Za-z_$]/.test(text[next]!)) return next;
  }
  return pos;
}

/** 0-based UTF-16 行列（LSP 标准坐标）。按传入位置原样换算，不预先偏移注解点击。 */
export function lspPositionOfOffset(text: string, offset: number): { line: number; character: number } {
  const limit = Math.max(0, Math.min(offset, text.length));
  let line = 0;
  let lineStart = 0;
  for (let i = 0; i < limit; i++) {
    if (text.charCodeAt(i) === 10) {
      line++;
      lineStart = i + 1;
    }
  }
  return { line, character: limit - lineStart };
}

export async function lspSyncDocument(
  rootUri: string,
  docPath: string,
  text: string,
  closed = false,
): Promise<void> {
  if (!rootUri || !docPath) return;
  const version = nextLspDocumentVersion(rootUri, docPath, closed);
  try {
    await invoke("lsp_sync_document", { rootUri, docPath, text, version, closed });
  } catch {
    /* 静默降级 */
  }
}

export async function lspNavigate(
  rootUri: string,
  docPath: string,
  text: string,
  offset: number,
  kind: LspNavKind,
): Promise<LspNavResult | null> {
  if (!rootUri || !docPath) return null;
  const pos = lspPositionOfOffset(text, offset);
  // Keep the version used by didOpen/didChange. The backend discards older
  // versions; hard-coding 1 here made the navigation-time snapshot a no-op
  // after the editor had already synchronized a newer unsaved document.
  const version = currentLspDocumentVersion(rootUri, docPath);
  try {
    return await invoke<LspNavResult>("lsp_navigate", {
      rootUri,
      docPath,
      version,
      line: pos.line,
      character: pos.character,
      kind,
      text,
    });
  } catch {
    return null;
  }
}

export async function lspHover(
  rootUri: string,
  docPath: string,
  text: string,
  offset: number,
): Promise<LspHoverResult | null> {
  if (!rootUri || !docPath) return null;
  const pos = lspPositionOfOffset(text, adjustNavOffsetForAnnotation(text, offset));
  try {
    return await invoke<LspHoverResult | null>("lsp_hover", {
      rootUri,
      docPath,
      line: pos.line,
      character: pos.character,
    });
  } catch {
    return null;
  }
}

/** 打开含 Java 构建标记的项目时后台预热 jdtls，避免首次点击正好撞上项目导入。 */
export async function lspPrewarm(rootUri: string): Promise<boolean> {
  if (!rootUri || !hasLspBackend()) return false;
  try {
    return Boolean(await invoke<boolean>("lsp_prewarm", { rootUri }));
  } catch {
    return false;
  }
}

export async function lspStatus(rootUri: string, path: string): Promise<LspStatusInfo | null> {
  if (!rootUri || !path) return null;
  try {
    return await invoke<LspStatusInfo>("lsp_status", { rootUri, path });
  } catch {
    return null;
  }
}

export async function lspReadReadonlyDoc(
  rootUri: string,
  docUri: string,
): Promise<ReadonlyDocPayload> {
  return invoke<ReadonlyDocPayload>("lsp_read_readonly_doc", { rootUri, docUri });
}

export async function lspShutdownRoot(rootUri: string): Promise<void> {
  if (!rootUri) return;
  try {
    await invoke("lsp_shutdown_root", { rootUri });
  } catch {
    /* 忽略清理异常 */
  }
}
