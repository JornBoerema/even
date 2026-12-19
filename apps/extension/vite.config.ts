import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { build, defineConfig, type Plugin } from "vite"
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

/**
 * The script that runs in web pages. A page loads it as a plain script, which can't
 * import: it is built by itself, so what it shares with the background goes into it
 * instead of into a file beside it.
 */
function contentScript(): Plugin {
  const src = resolve(import.meta.dirname, "src")
  return {
    name: "even-extension-content",
    async generateBundle() {
      const result = await build({
        configFile: false,
        logLevel: "warn",
        resolve: { alias: { "@": src } },
        build: {
          target: "chrome120",
          write: false,
          minify: false,
          modulePreload: false,
          rollupOptions: { input: resolve(src, "content.ts"), output: { format: "iife" } },
        },
      })
      const [output] = Array.isArray(result) ? result : [result]
      if (!output || !("output" in output) || output.output.length !== 1) this.error("content.js must be one file")
      const script = output.output[0]
      for (const id of script.moduleIds) if (id.startsWith("/")) this.addWatchFile(id)
      this.emitFile({ type: "asset", fileName: "content.js", source: script.code })
    },
  }
}

// The extension talks to no server: both builds are the same, and ask whichever
// Even inloggen app last ran on this computer. `--mode development` only builds
// into a folder of its own.
export default defineConfig(({ mode }) => {
  return {
    plugins: [react(), tailwindcss(), contentScript(), writeManifest()],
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
          // Runs in web pages too, in the page's own world: it imports nothing.
          passkeys: resolve(import.meta.dirname, "src/passkeys.ts"),
          background: resolve(import.meta.dirname, "src/background.ts"),
        },
        output: {
          entryFileNames: (chunk) => (["background", "passkeys"].includes(chunk.name) ? `${chunk.name}.js` : "assets/[name]-[hash].js"),
        },
      },
    },
  }
})
