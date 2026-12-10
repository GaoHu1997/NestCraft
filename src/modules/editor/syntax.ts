import type { Extension } from "@codemirror/state";
import { StreamLanguage } from "@codemirror/language";
import type { StreamParser } from "@codemirror/language";
import { java, csharp, c, cpp, kotlin, scala } from "@codemirror/legacy-modes/mode/clike";
import { go } from "@codemirror/legacy-modes/mode/go";
import { yaml } from "@codemirror/legacy-modes/mode/yaml";
import { xml, html } from "@codemirror/legacy-modes/mode/xml";
import { css, sCSS, less } from "@codemirror/legacy-modes/mode/css";
import { rust } from "@codemirror/legacy-modes/mode/rust";
import { standardSQL } from "@codemirror/legacy-modes/mode/sql";
import { shell } from "@codemirror/legacy-modes/mode/shell";
import { powerShell } from "@codemirror/legacy-modes/mode/powershell";
import { toml } from "@codemirror/legacy-modes/mode/toml";
import { properties } from "@codemirror/legacy-modes/mode/properties";
import { dockerFile } from "@codemirror/legacy-modes/mode/dockerfile";
import { markdown } from "@codemirror/lang-markdown";
import { javascript } from "@codemirror/lang-javascript";
import { python } from "@codemirror/lang-python";
import { json } from "@codemirror/lang-json";

interface SyntaxMode {
  id: string;
  extension: Extension;
}

const modes = new Map<string, SyntaxMode>();

function register(id: string, suffixes: string, extension: Extension): void {
  const mode = { id, extension };
  for (const suffix of suffixes.split(" ")) modes.set(suffix, mode);
}

function registerStream(id: string, suffixes: string, parser: StreamParser<unknown>): void {
  register(id, suffixes, StreamLanguage.define(parser));
}

register("markdown", "md markdown", markdown());
register("javascript", "js mjs cjs jsx", javascript({ jsx: true }));
register("typescript", "ts mts cts tsx", javascript({ jsx: true, typescript: true }));
register("python", "py pyi pyw", python());
register("json", "json jsonc json5", json());
registerStream("java", "java", java);
registerStream("csharp", "cs csx", csharp);
registerStream("c", "c h", c);
registerStream("cpp", "cpp cc cxx hpp hh hxx", cpp);
registerStream("kotlin", "kt kts", kotlin);
registerStream("scala", "scala sc", scala);
registerStream("go", "go", go);
registerStream("yaml", "yaml yml", yaml);
registerStream("xml", "xml xsl xslt xsd svg pom csproj fsproj vbproj props targets resx", xml);
registerStream("html", "html htm xhtml vue", html);
registerStream("css", "css", css);
registerStream("scss", "scss", sCSS);
registerStream("less", "less", less);
registerStream("rust", "rs", rust);
registerStream("sql", "sql", standardSQL);
registerStream("shell", "sh bash zsh", shell);
registerStream("powershell", "ps1 psm1 psd1", powerShell);
registerStream("toml", "toml", toml);
registerStream("properties", "properties ini cfg conf env", {
  ...properties,
  token(stream, state) {
    const token = properties.token(stream, state);
    return token === "def" ? "property" : token === "quote" ? "string" : token;
  },
});
registerStream("dockerfile", "dockerfile", dockerFile);

const plain: SyntaxMode = { id: "plain", extension: [] };

function syntaxFor(path: string): SyntaxMode {
  const name = path.replace(/\\/g, "/").split("/").pop()?.toLowerCase() ?? "";
  if (name === "dockerfile" || name.startsWith("dockerfile.")) return modes.get("dockerfile")!;
  if (name === ".env" || name.startsWith(".env.")) return modes.get("env")!;
  if ([".bashrc", ".bash_profile", ".zshrc", ".profile"].includes(name)) return modes.get("sh")!;
  const dot = name.lastIndexOf(".");
  return dot > 0 ? modes.get(name.slice(dot + 1)) ?? plain : plain;
}

export function syntaxIdFor(path: string): string {
  return syntaxFor(path).id;
}

export function languageFor(path: string): Extension {
  return syntaxFor(path).extension;
}
