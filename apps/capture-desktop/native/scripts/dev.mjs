import { spawnSync } from "node:child_process"

const args = process.argv.slice(2)
// Let Launch Services start the same signed bundle as Finder. Keep the CLI
// for demos and tests, where stdout and the process exit code matter.
const command =
  process.platform === "darwin" && args.length === 0
    ? ["sh", "scripts/bundle.sh", "--open"]
    : ["cargo", "run", "--release", "--locked", "--", ...args]
const result = spawnSync(command[0], command.slice(1), {
  cwd: new URL("../", import.meta.url),
  stdio: "inherit",
})
if (result.error) throw result.error
process.exitCode = result.status ?? 1
