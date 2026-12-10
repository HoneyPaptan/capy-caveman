// Local stand-in for `capy-plugin dry-run`, which ships inside @capy/plugin-sdk
// and is not installable outside Capy. It dispatches one event to the plugin's
// hooks with a ctx shaped like the documented one and prints the result as JSON.
//
//   node test/dry-run.mjs --event beforeTool --payload '{"tool":"bash","input":{"command":"git log --stat"}}'
//   node test/dry-run.mjs --event sessionStart --payload '{"source":"start"}' --machine-kind cloud
import { execFile } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { bootstrap } from "./bootstrap.mjs";

const run = promisify(execFile);
const root = dirname(dirname(fileURLToPath(import.meta.url)));

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? fallback : process.argv[i + 1];
}

bootstrap();
const plugin = (await import(pathToFileURL(join(root, "hooks.js")).href)).default;
const eventName = arg("event", "beforeTool");
const payload = JSON.parse(arg("payload", "{}"));
const machineKind = arg("machine-kind", "cloud");
const repoDir = arg("repo-dir", process.cwd());
const pluginDataDir = mkdtempSync(join(tmpdir(), "caveman-plugin-"));

const ctx = {
  repoDir,
  machineKind,
  threadCode: "DRYRUN-1",
  pluginDataDir,
  exec: (command, args = [], options = {}) =>
    run(command, args, {
      cwd: options.cwd ?? repoDir,
      env: { ...process.env, ...(options.env ?? {}) },
      timeout: options.timeoutMs ?? 30_000,
      shell: false,
      maxBuffer: 8 * 1024 * 1024,
    }).then(
      ({ stdout, stderr }) => ({ exitCode: 0, stdout, stderr, timedOut: false }),
      (error) => ({
        exitCode: typeof error.code === "number" ? error.code : 1,
        stdout: error.stdout ?? "",
        stderr: error.stderr ?? "",
        timedOut: Boolean(error.killed),
      }),
    ),
};

const handlers = [].concat(plugin.hooks?.[eventName] ?? []);
if (handlers.length === 0) {
  console.error(`no ${eventName} hooks in this plugin`);
  process.exit(2);
}

const results = [];
for (const spec of handlers) {
  const handler = typeof spec === "function" ? { run: spec } : spec;
  try {
    const value = await handler.run(payload, ctx);
    results.push({ id: handler.id ?? null, blocked: Boolean(value?.block), result: value ?? null });
  } catch (error) {
    results.push({ id: handler.id ?? null, error: String(error?.message ?? error) });
  }
}

console.log(JSON.stringify({ event: eventName, machineKind, results }, null, 2));
