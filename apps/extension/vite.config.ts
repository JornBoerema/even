import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig, type Plugin } from "vite"
import { manifest } from "./manifest.ts"

/** A production build talks to the live Even; `--mode development` to the one on this computer. */
const TARGETS = {
  production: { VITE_API_URL: "https://api.jornboerema.nl", VITE_APP_URL: "https://app.jornboerema.nl" },
  development: { VITE_API_URL: "http://localhost:4000", VITE_APP_URL: "http://localhost:3007" },
}

const { version } = JSON.parse(readFileSync(resolve(import.meta.dirname, "package.json"), "utf8")) as { version: string }

function writeManifest(apiUrl: string): Plugin {
  return {
    name: "even-extension-manifest",
    generateBundle() {
      this.emitFile({
        type: "asset",
        fileName: "manifest.json",
        // EXTENSION_STORE=1 leaves the pinned key out: the Chrome Web Store signs with its own.
        source: JSON.stringify(manifest({ version, apiUrl, store: process.env.EXTENSION_STORE === "1" }), null, 2),
      })
    },
  }
}

export default defineConfig(({ mode }) => {
  const env = mode === "development" ? TARGETS.development : TARGETS.production
  return {
    plugins: [react(), tailwindcss(), writeManifest(env.VITE_API_URL)],
    define: Object.fromEntries(
      Object.entries({ ...env, VITE_EXTENSION_VERSION: version }).map(([key, value]) => [`import.meta.env.${key}`, JSON.stringify(value)])
    ),
    resolve: { alias: { "@": resolve(import.meta.dirname, "src") } },
    build: {
      target: "chrome120",
      outDir: mode === "development" ? "dist-dev" : "dist",
      emptyOutDir: true,
      // Readable code in the package: the store's reviewers, and anyone curious, can check what it does.
      minify: false,
      modulePreload: false,
      rollupOptions: {
        input: {
          popup: resolve(import.meta.dirname, "popup.html"),
          offscreen: resolve(import.meta.dirname, "offscreen.html"),
          pill: resolve(import.meta.dirname, "pill.html"),
          // Runs in web pages as a plain script: it must stay one file, importing only fill.ts.
          content: resolve(import.meta.dirname, "src/content.ts"),
          background: resolve(import.meta.dirname, "src/background.ts"),
        },
        output: {
          entryFileNames: (chunk) => (chunk.name === "background" || chunk.name === "content" ? `${chunk.name}.js` : "assets/[name]-[hash].js"),
        },
      },
    },
  }
})
