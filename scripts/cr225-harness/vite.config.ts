import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";

const projectRoot = path.resolve(__dirname, "../..");

export default defineConfig({
  root: __dirname,
  base: "./",
  plugins: [react()],
  resolve: {
    alias: [
      { find: /^@tauri-apps\/api\/core$/, replacement: path.join(__dirname, "tauri-core.ts") },
      { find: /^@tauri-apps\/api\/event$/, replacement: path.join(__dirname, "tauri-event.ts") },
      { find: "@", replacement: path.join(projectRoot, "src") },
    ],
  },
  build: {
    outDir: path.join(projectRoot, "docs/tmp/cr225-harness-dist"),
    emptyOutDir: true,
    target: "chrome105",
    minify: false,
  },
});
