import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig, type Plugin } from "vite"
import { manifest } from "./manifest.ts"

const { version } = JSON.parse(readFileSync(resolve(import.meta.dirname, "package.json"), "utf8")) as { version: string }

function writeManifest(): Plugin {
  return {
    name: "even-extension-manifest",
    generateBundle() {
      this.emitFile({
        type: "asset",
        fileName: "manifest.json",
        // EXTENSION_STORE=1 leaves the pinned key out: the Chrome Web Store signs with its own.
        source: JSON.stringify(manifest({ version, store: process.env.EXTENSION_STORE === "1" }), null, 2),
      })
    },
  }
}

// The extension talks to no server: both builds are the same, and ask whichever
// Even inloggen app last ran on this computer. `--mode development` only builds
// into a folder of its own.
export default defineConfig(({ mode }) => {
  return {
    plugins: [react(), tailwindcss(), writeManifest()],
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
          // The same, in the page's own world: it imports nothing.
          passkeys: resolve(import.meta.dirname, "src/passkeys.ts"),
          background: resolve(import.meta.dirname, "src/background.ts"),
        },
        output: {
          entryFileNames: (chunk) => (["background", "content", "passkeys"].includes(chunk.name) ? `${chunk.name}.js` : "assets/[name]-[hash].js"),
        },
      },
    },
  }
})
