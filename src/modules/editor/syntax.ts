import type { Extension } from "@codemirror/state";
import { StreamLanguage } from "@codemirror/language";
import type { StreamParser } from "@codemirror/language";

const suffixToId = new Map<string, string>();

function registerSuffixes(id: string, suffixes: string): void {
  for (const suffix of suffixes.split(" ")) suffixToId.set(suffix, id);
}

registerSuffixes("markdown", "md markdown");
registerSuffixes("javascript", "js mjs cjs jsx");
registerSuffixes("typescript", "ts mts cts tsx");
registerSuffixes("python", "py pyi pyw");
registerSuffixes("json", "json jsonc json5");
registerSuffixes("java", "java");
registerSuffixes("csharp", "cs csx");
registerSuffixes("c", "c h");
registerSuffixes("cpp", "cpp cc cxx hpp hh hxx");
registerSuffixes("kotlin", "kt kts");
registerSuffixes("scala", "scala sc");
registerSuffixes("go", "go");
registerSuffixes("yaml", "yaml yml");
registerSuffixes("xml", "xml xsl xslt xsd svg pom csproj fsproj vbproj props targets resx");
registerSuffixes("html", "html htm xhtml vue");
registerSuffixes("css", "css");
registerSuffixes("scss", "scss");
registerSuffixes("less", "less");
registerSuffixes("rust", "rs");
registerSuffixes("sql", "sql");
registerSuffixes("shell", "sh bash zsh");
registerSuffixes("powershell", "ps1 psm1 psd1");
registerSuffixes("toml", "toml");
registerSuffixes("properties", "properties ini cfg conf env");
registerSuffixes("dockerfile", "dockerfile");
registerSuffixes("ruby", "rb rake gemspec ru");
registerSuffixes("lua", "lua luau");
registerSuffixes("perl", "pl pm pod");
registerSuffixes("r", "r");
registerSuffixes("julia", "jl");
registerSuffixes("haskell", "hs lhs");
registerSuffixes("clojure", "clj cljs cljc edn");
registerSuffixes("dart", "dart");
registerSuffixes("objectivec", "m");
registerSuffixes("objectivecpp", "mm");
registerSuffixes("fsharp", "fs fsi fsx");
registerSuffixes("ocaml", "ml mli");
registerSuffixes("groovy", "groovy gvy gy gsh");
registerSuffixes("protobuf", "proto");
registerSuffixes("diff", "diff patch");
registerSuffixes("http", "http rest");
registerSuffixes("vb", "vb");
registerSuffixes("swift", "swift");
registerSuffixes("erlang", "erl hrl");
registerSuffixes("sass", "sass");
registerSuffixes("stylus", "styl");
registerSuffixes("cmake", "cmake");

const EMPTY_EXTENSION: Extension = [];
const loadedModes = new Map<string, Extension>([["plain", EMPTY_EXTENSION]]);
const inflightModes = new Map<string, Promise<Extension>>();

function streamExt<S>(parser: StreamParser<S>): Extension {
  return StreamLanguage.define(parser);
}

const modeLoaders: Readonly<Record<string, () => Promise<Extension>>> = {
  markdown: () => import("@codemirror/lang-markdown").then(m => m.markdown()),
  javascript: () => import("@codemirror/lang-javascript").then(m => m.javascript({ jsx: true })),
  typescript: () => import("@codemirror/lang-javascript").then(m => m.javascript({ jsx: true, typescript: true })),
  python: () => import("@codemirror/lang-python").then(m => m.python()),
  json: () => import("@codemirror/lang-json").then(m => m.json()),
  java: () => import("@codemirror/legacy-modes/mode/clike").then(m => streamExt(m.java)),
  csharp: () => import("@codemirror/legacy-modes/mode/clike").then(m => streamExt(m.csharp)),
  c: () => import("@codemirror/legacy-modes/mode/clike").then(m => streamExt(m.c)),
  cpp: () => import("@codemirror/legacy-modes/mode/clike").then(m => streamExt(m.cpp)),
  kotlin: () => import("@codemirror/legacy-modes/mode/clike").then(m => streamExt(m.kotlin)),
  scala: () => import("@codemirror/legacy-modes/mode/clike").then(m => streamExt(m.scala)),
  go: () => import("@codemirror/legacy-modes/mode/go").then(m => streamExt(m.go)),
  yaml: () => import("@codemirror/legacy-modes/mode/yaml").then(m => streamExt(m.yaml)),
  xml: () => import("@codemirror/legacy-modes/mode/xml").then(m => streamExt(m.xml)),
  html: () => import("@codemirror/lang-html").then(m => m.html({ autoCloseTags: true })),
  css: () => import("@codemirror/lang-css").then(m => m.css()),
  scss: () => import("@codemirror/legacy-modes/mode/css").then(m => streamExt(m.sCSS)),
  less: () => import("@codemirror/legacy-modes/mode/css").then(m => streamExt(m.less)),
  rust: () => import("@codemirror/legacy-modes/mode/rust").then(m => streamExt(m.rust)),
  sql: () => import("@codemirror/legacy-modes/mode/sql").then(m => streamExt(m.standardSQL)),
  shell: () => import("@codemirror/legacy-modes/mode/shell").then(m => streamExt(m.shell)),
  powershell: () => import("@codemirror/legacy-modes/mode/powershell").then(m => streamExt(m.powerShell)),
  toml: () => import("@codemirror/legacy-modes/mode/toml").then(m => streamExt(m.toml)),
  ruby: () => import("@codemirror/legacy-modes/mode/ruby").then(m => streamExt(m.ruby)),
  lua: () => import("@codemirror/legacy-modes/mode/lua").then(m => streamExt(m.lua)),
  perl: () => import("@codemirror/legacy-modes/mode/perl").then(m => streamExt(m.perl)),
  r: () => import("@codemirror/legacy-modes/mode/r").then(m => streamExt(m.r)),
  julia: () => import("@codemirror/legacy-modes/mode/julia").then(m => streamExt(m.julia)),
  haskell: () => import("@codemirror/legacy-modes/mode/haskell").then(m => streamExt(m.haskell)),
  clojure: () => import("@codemirror/legacy-modes/mode/clojure").then(m => streamExt(m.clojure)),
  dart: () => import("@codemirror/legacy-modes/mode/clike").then(m => streamExt(m.dart)),
  objectivec: () => import("@codemirror/legacy-modes/mode/clike").then(m => streamExt(m.objectiveC)),
  objectivecpp: () => import("@codemirror/legacy-modes/mode/clike").then(m => streamExt(m.objectiveCpp)),
  fsharp: () => import("@codemirror/legacy-modes/mode/mllike").then(m => streamExt(m.fSharp)),
  ocaml: () => import("@codemirror/legacy-modes/mode/mllike").then(m => streamExt(m.oCaml)),
  groovy: () => import("@codemirror/legacy-modes/mode/groovy").then(m => streamExt(m.groovy)),
  protobuf: () => import("@codemirror/legacy-modes/mode/protobuf").then(m => streamExt(m.protobuf)),
  diff: () => import("@codemirror/legacy-modes/mode/diff").then(m => streamExt(m.diff)),
  http: () => import("@codemirror/legacy-modes/mode/http").then(m => streamExt(m.http)),
  vb: () => import("@codemirror/legacy-modes/mode/vb").then(m => streamExt(m.vb)),
  swift: () => import("@codemirror/legacy-modes/mode/swift").then(m => streamExt(m.swift)),
  erlang: () => import("@codemirror/legacy-modes/mode/erlang").then(m => streamExt(m.erlang)),
  sass: () => import("@codemirror/legacy-modes/mode/sass").then(m => streamExt(m.sass)),
  stylus: () => import("@codemirror/legacy-modes/mode/stylus").then(m => streamExt(m.stylus)),
  cmake: () => import("@codemirror/legacy-modes/mode/cmake").then(m => streamExt(m.cmake)),
  properties: () =>
    import("@codemirror/legacy-modes/mode/properties").then(m =>
      streamExt({
        ...m.properties,
        token(stream, state) {
          const token = m.properties.token(stream, state);
          return token === "def" ? "property" : token === "quote" ? "string" : token;
        },
      })
    ),
  dockerfile: () => import("@codemirror/legacy-modes/mode/dockerfile").then(m => streamExt(m.dockerFile)),
};

/** 纯字符串表映射，0 外部库依赖，同步立即返回语言 ID。 */
export function syntaxIdFor(path: string): string {
  const name = path.replace(/\\/g, "/").split("/").pop()?.toLowerCase() ?? "";
  if (name === "dockerfile" || name.startsWith("dockerfile.")) return "dockerfile";
  if (name === ".env" || name.startsWith(".env.")) return "properties";
  if ([".bashrc", ".bash_profile", ".zshrc", ".profile"].includes(name)) return "shell";
  const dot = name.lastIndexOf(".");
  return dot > 0 ? suffixToId.get(name.slice(dot + 1)) ?? "plain" : "plain";
}

function loadModeById(id: string): Promise<Extension> {
  const cached = loadedModes.get(id);
  if (cached) return Promise.resolve(cached);
  const inflight = inflightModes.get(id);
  if (inflight) return inflight;
  const loader = modeLoaders[id];
  if (!loader) {
    loadedModes.set(id, EMPTY_EXTENSION);
    return Promise.resolve(EMPTY_EXTENSION);
  }
  const pending = loader()
    .then(ext => {
      loadedModes.set(id, ext);
      inflightModes.delete(id);
      return ext;
    })
    .catch(() => {
      inflightModes.delete(id);
      return EMPTY_EXTENSION;
    });
  inflightModes.set(id, pending);
  return pending;
}

/** 按需异步加载语言语法高亮扩展并写入内存缓存（并发请求同一语言共享同一个 in-flight Promise）。 */
export function loadLanguageFor(path: string): Promise<Extension> {
  return loadModeById(syntaxIdFor(path));
}

/** 同步获取语法高亮扩展：若已缓存则直接返回，否则先返回空扩展 `[]` 并触发后台按需加载。 */
export function languageFor(path: string): Extension {
  const id = syntaxIdFor(path);
  const cached = loadedModes.get(id);
  if (cached) return cached;
  void loadModeById(id);
  return EMPTY_EXTENSION;
}
