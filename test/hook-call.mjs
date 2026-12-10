// Dispatch one tool event through the real hooks and print what they return.
// Useful where Capy's plugin host is not available, such as a measurement run
// on a plain cloud machine.
//
//   node test/hook-call.mjs bash 'npm test'
//   node test/hook-call.mjs read /path/to/file.go
//   node test/hook-call.mjs edit /path/to/file.go
import { spawnSync } from "node:child_process";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { bootstrap } from "./bootstrap.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
bootstrap();
const plugin = (await import(new URL("../hooks.js", import.meta.url).href)).default;
const handlers = [].concat(plugin.hooks.beforeTool);

const ctx = {
  machineKind: process.platform === "win32" ? "device" : "cloud",
  repoDir: process.cwd(),
  exec(command, args = [], options = {}) {
    const res = spawnSync(command, args, {
      encoding: "utf8",
      timeout: options.timeoutMs ?? 60000,
      cwd: options.cwd ?? process.cwd(),
      maxBuffer: 64 * 1024 * 1024,
    });
    return { exitCode: res.status ?? 1, stdout: res.stdout ?? "", stderr: res.stderr ?? "" };
  },
};

const [tool, value] = process.argv.slice(2);
if (!tool || value === undefined) {
  console.error("usage: node test/hook-call.mjs <bash|read|edit|write> <command|path>");
  process.exit(2);
}

const input =
  tool === "bash"
    ? { command: value }
    : tool === "apply_patch"
      ? { patch: value, filePaths: value.split(",") }
      : tool === "edit"
        ? { filePath: value, oldString: "x", newString: "y" }
        : tool === "write"
          ? { filePath: value, content: "" }
          : { filePath: value };

let merged = { ...input };
const notes = [];
for (const handler of handlers) {
  const matched = !handler.match || [].concat(handler.match).includes(tool);
  if (!matched) continue;
  const result = await handler.run({ tool, input: merged }, ctx);
  if (!result) continue;
  if (result.block) console.error(`${handler.id}: blocked: ${result.block}`);
  if (result.input) merged = { ...merged, ...result.input };
  if (result.context) notes.push(result.context);
}

process.stdout.write(`${JSON.stringify({ tool, input: merged, context: notes.join("\n") })}\n`);
