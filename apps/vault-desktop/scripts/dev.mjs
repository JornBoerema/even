// Starts the development build together with what it talks to: the API
// (localhost:4000) and the web app (localhost:3007, for the one sign-in to
// Even) on this machine, against the dev database of the repo's .env. What is
// running already is left alone; what this starts, it stops again.
//   node apps/vault-desktop/scripts/dev.mjs [arguments for the app]
// With EVEN_API_URL set the app talks there and nothing is started.
import { spawn } from "node:child_process"
import net from "node:net"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../../../", import.meta.url))
const app = fileURLToPath(new URL("../", import.meta.url))

const listens = (port, host) =>
  new Promise((resolve) => {
    const socket = net.connect({ port, host })
    socket.setTimeout(500, () => socket.destroy())
    socket.once("connect", () => (socket.destroy(), resolve(true)))
    socket.once("close", () => resolve(false))
    socket.once("error", () => resolve(false))
  })
const up = async (port) => (await listens(port, "127.0.0.1")) || (await listens(port, "::1"))

const started = []
function stop() {
  // Each was started as the head of a group of its own: the whole group goes.
  for (const child of started.splice(0)) {
    try {
      process.kill(-child.pid, "SIGTERM")
    } catch {}
  }
}

async function start(name, filter, port) {
  if (await up(port)) return console.log(`${name}: already on localhost:${port}`)
  console.log(`${name}: starting on localhost:${port}`)
  const child = spawn("pnpm", ["--filter", filter, "dev"], { cwd: root, stdio: "ignore", detached: true })
  started.push(child)
  let gone = false
  child.once("exit", () => (gone = true))
  for (let tries = 0; tries < 240; tries++) {
    if (await up(port)) return
    if (gone) throw new Error(`${name} stopped before it listened. Try: pnpm --filter ${filter} dev`)
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error(`${name} did not come up on localhost:${port}`)
}

let code = 1
try {
  if (!process.env.EVEN_API_URL) {
    await start("API", "@even/api", 4000)
    await start("Web app", "@even/app-web", 3007)
  }
  const run = spawn("cargo", ["run", "--", ...process.argv.slice(2)], { cwd: app, stdio: "inherit" })
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => run.kill(signal))
  code = await new Promise((resolve) => run.once("exit", (status) => resolve(status ?? 1)))
} catch (error) {
  console.error(error.message)
} finally {
  stop()
}
process.exit(code)
