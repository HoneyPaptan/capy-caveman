// Live checks for the read-shrink and raw-path hooks. They need caveman's Go
// engine on this machine; without it every case skips and the run still exits
// zero, because the hooks themselves fail open.
//
//   node test/read.mjs
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdtempSync, writeFileSync, existsSync, statSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { bootstrap } from "./bootstrap.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
bootstrap();
const plugin = (await import(new URL("../hooks.js", import.meta.url).href)).default;
const hooks = [].concat(plugin.hooks.beforeTool);
const readHook = hooks.find((h) => h.id === "caveman-read-shrink");
const pathHook = hooks.find((h) => h.id === "caveman-raw-path");

const ctx = {
  machineKind: process.platform === "win32" ? "device" : "cloud",
  repoDir: root,
  exec(command, args = [], options = {}) {
    const res = spawnSync(command, args, {
      encoding: "utf8",
      timeout: options.timeoutMs ?? 60000,
      cwd: options.cwd ?? root,
      maxBuffer: 64 * 1024 * 1024,
    });
    return { exitCode: res.status ?? 1, stdout: res.stdout ?? "", stderr: res.stderr ?? "", timedOut: res.error?.code === "ETIMEDOUT" };
  },
};

let failed = 0;
function check(name, ok, detail = "") {
  if (ok) console.log(`ok: ${name}`);
  else {
    failed += 1;
    console.log(`FAIL: ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

const engine = ctx.exec("bash", ["-c", 'E="$HOME/.caveman/bin/caveman-engine"; [ -x "$E.exe" ] && E="$E.exe"; [ -x "$E" ] && echo yes']);
if (engine.stdout.trim() !== "yes") {
  console.log("skip: caveman engine not installed on this machine");
  process.exit(0);
}

const dir = mkdtempSync(join(tmpdir(), "caveman-read-test-"));
const raw = join(dir, "sample.go");
const body = [];
body.push("package sample", "");
for (let i = 0; i < 300; i += 1) {
  body.push(`// Handler${i} serves request ${i} and is not interesting to a summary.`);
  body.push(`func Handler${i}(w http.ResponseWriter, r *http.Request) {`);
  body.push(`\tctx := r.Context()`);
  body.push(`\tvalue := compute${i % 7}(ctx, r.URL.Query().Get("q"))`);
  body.push(`\tw.Header().Set("X-Request", fmt.Sprint(value))`);
  body.push(`\tw.WriteHeader(http.StatusOK)`);
  body.push(`}`, "");
}
writeFileSync(raw, body.join("\n"));

const rawPath = raw.replace(/\\/g, "/");
const size = statSync(raw).size;

const first = await readHook.run({ tool: "read", input: { filePath: rawPath } }, ctx);
check("large whole-file read is rewritten", !!first && first.input?.filePath && first.input.filePath !== rawPath);
if (first?.input?.filePath) {
  const shrunk = first.input.filePath;
  check("compressed copy exists", existsSync(shrunk), shrunk);
  check("compressed copy is smaller", existsSync(shrunk) && statSync(shrunk).size < size);
  check("context names the raw path", first.context.includes(rawPath));
  check("context says bodies are elided", /bodies are elided/.test(first.context));

  const again = await readHook.run({ tool: "read", input: { filePath: rawPath } }, ctx);
  check("second read reuses the cached copy", again?.input?.filePath === shrunk);

  const ranged = await readHook.run({ tool: "read", input: { filePath: rawPath, offset: 10, limit: 20 } }, ctx);
  check("a ranged read is left raw", !ranged);

  const self = await readHook.run({ tool: "read", input: { filePath: shrunk } }, ctx);
  check("reading the compressed copy is left alone", !self);

  const edit = await pathHook.run({ tool: "edit", input: { filePath: shrunk, oldString: "a", newString: "b" } }, ctx);
  check("edit on the compressed copy is sent to the raw file", edit?.input?.filePath === rawPath, JSON.stringify(edit?.input));

  const write = await pathHook.run({ tool: "write", input: { filePath: shrunk, content: "x" } }, ctx);
  check("write on the compressed copy is sent to the raw file", write?.input?.filePath === rawPath);

  const patch = await pathHook.run({ tool: "apply_patch", input: { patch: "*** Begin Patch", filePaths: [shrunk] } }, ctx);
  check("apply_patch gets a raw-path note", typeof patch?.context === "string" && patch.context.includes(rawPath));
} else {
  console.log("skip: compress reported no saving for the sample file");
}

const before = process.env.CAVEMAN_CAPY;
process.env.CAVEMAN_CAPY = "off";
const off = await readHook.run({ tool: "read", input: { filePath: rawPath } }, ctx);
if (before === undefined) delete process.env.CAVEMAN_CAPY;
else process.env.CAVEMAN_CAPY = before;
check("CAVEMAN_CAPY=off leaves reads raw", !off);

const small = join(dir, "small.txt");
writeFileSync(small, "just a few bytes\n");
const smallRead = await readHook.run({ tool: "read", input: { filePath: small.replace(/\\/g, "/") } }, ctx);
check("a small file is left raw", !smallRead);

rmSync(dir, { recursive: true, force: true });
console.log(failed === 0 ? "read: all checks passed" : `read: ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
