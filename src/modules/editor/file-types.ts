export interface FileType {
  id: string;
  label: string;
  glyph: string;
  color: string;
}

const types: ReadonlyArray<[string, string, string, string, string]> = [
  ["java", "Java", "J", "#c46a16", "java class"],
  ["typescript", "TypeScript", "TS", "#3178c6", "ts tsx mts cts"],
  ["javascript", "JavaScript", "JS", "#a57b00", "js jsx mjs cjs"],
  ["python", "Python", "Py", "#3776ab", "py pyi pyw"],
  ["csharp", "C#", "C#", "#8a48ba", "cs csx"],
  ["rust", "Rust", "Rs", "#b85c33", "rs"],
  ["go", "Go", "Go", "#008fa8", "go"],
  ["c", "C", "C", "#477bc6", "c h"],
  ["cpp", "C++", "C+", "#477bc6", "cpp cc cxx hpp hh hxx"],
  ["kotlin", "Kotlin", "Kt", "#8863c7", "kt kts"],
  ["vue", "Vue", "V", "#27835d", "vue"],
  ["json", "JSON", "{}", "#8a6b32", "json jsonc json5"],
  ["yaml", "YAML", "Y", "#8a6b32", "yaml yml"],
  ["xml", "XML", "<>", "#8a6b32", "xml xsl xslt pom csproj"],
  ["markdown", "Markdown", "M↓", "#8a6b32", "md markdown mdx"],
  ["sql", "SQL", "DB", "#8a6b32", "sql"],
  ["shell", "Shell", ">_", "#27835d", "sh bash zsh ps1 bat cmd"],
  ["docker", "Docker", "D", "#008fa8", "dockerfile"],
  ["config", "配置文件", "≡", "#8994a6", "toml ini cfg conf properties env gitignore"],
];

const byExtension = new Map<string, FileType>();
const byId = new Map<string, FileType>();
for (const [id, label, glyph, color, extensions] of types) {
  const type = { id, label, glyph, color };
  byId.set(id, type);
  for (const extension of extensions.split(" ")) byExtension.set(extension, type);
}
const unknown: FileType = { id: "unknown", label: "文件", glyph: "?", color: "#8994a6" };

export function fileTypeFor(path: string): FileType {
  const name = path.replace(/\\/g, "/").split("/").pop()?.toLowerCase() ?? "";
  if (name === "dockerfile" || name.startsWith("dockerfile.")) return byId.get("docker")!;
  if (name === "pom.xml") return byId.get("xml")!;
  if (name === ".env" || name.startsWith(".env.") || name === ".gitignore") return byId.get("config")!;
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return unknown;
  const extension = name.slice(dot + 1);
  return byExtension.get(extension) ?? unknown;
}
