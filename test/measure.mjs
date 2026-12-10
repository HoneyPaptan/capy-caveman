// Measure what the beforeTool rewrite saves: the same command run raw and run
// through the rewritten command, both counted with an independent o200k_base
// tokenizer. caveman's own stderr report is suppressed exactly as the hook
// suppresses it, so the numbers describe what the model actually reads.
//
// Dollars use Capy credit list prices for deepseek/deepseek-v4.1-flash-1017:
// input $0.30/M uncached, $0.006/M cached, output $1.20/M.
//
//   node test/measure.mjs --dir ~/.capy/work/caveman-src
//   node test/measure.mjs --dir <repo> --cases 'cmd one||cmd two'
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { bootstrap } from "./bootstrap.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
bootstrap();
const { rewrite } = await import(pathToFileURL(join(root, "hooks.js")).href);

const PRICE = { uncached: 0.3, cached: 0.006, output: 1.2 };
const CACHED_TURNS = 10;

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? fallback : process.argv[i + 1];
}

function toNativePath(value) {
  const m = /^\/([a-zA-Z])\/(.*)$/.exec(value);
  if (!m) return value;
  return `${m[1].toUpperCase()}:\\${m[2].split("/").join("\\")}`;
}

const dir = toNativePath(arg("dir", process.cwd()));
const tokenizerPath = toNativePath(
  arg(
    "tokenizer",
    join(process.env.HOME ?? process.env.USERPROFILE ?? "", ".capy", "work", "tok", "node_modules", "gpt-tokenizer"),
  ),
);
const { encode } = await import(pathToFileURL(join(tokenizerPath, "esm", "main.js")).href);

const cases = arg("cases", "")
  ? arg("cases").split("||")
  : [
      "go test ./engine/trim2/ -count=1 -v",
      "git log --stat -n 60",
      "git log -p -n 3",
      "cat pnpm-lock.yaml",
    ];

function sh(command) {
  return spawnSync("bash", ["-c", command], {
    cwd: dir,
    encoding: "utf8",
    maxBuffer: 128 * 1024 * 1024,
  });
}

const money = (usd) => `$${usd.toFixed(6)}`;

const rows = [];
for (const command of cases) {
  const raw = sh(`${command} 2>&1`);
  if (typeof raw.stdout !== "string") {
    console.error(`could not run in ${dir}: ${raw.error?.message ?? "no output"}`);
    process.exit(1);
  }
  const rewritten = rewrite(command);
  const out = rewritten ? sh(rewritten) : raw;
  const rawTokens = encode(raw.stdout).length;
  const shrunkTokens = encode(out.stdout).length;
  const wrapperTokens = rewritten ? encode(rewritten).length - encode(command).length : 0;
  const saved = rawTokens - shrunkTokens;
  const uncached = (saved * PRICE.uncached) / 1e6;
  const cached = (saved * PRICE.cached * CACHED_TURNS) / 1e6;
  const handle = (out.stdout.match(/ccr_[0-9a-f]{32}/) ?? [])[0] ?? "";
  rows.push({
    command,
    wrapped: Boolean(rewritten),
    exit: `${raw.status}/${out.status}`,
    rawTokens,
    shrunkTokens,
    wrapperTokens,
    saved,
    uncached,
    cached,
    handle,
  });
}

console.log(`directory: ${dir}`);
console.log("");
console.log(
  "| command | exit raw/shrunk | raw tokens | model tokens | saved tokens | wrapper tokens | saved $ first read | saved $ 10 cached turns |",
);
console.log("| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |");
for (const row of rows) {
  console.log(
    `| \`${row.command}\` | ${row.exit} | ${row.rawTokens} | ${row.shrunkTokens} | ${row.saved} | ${row.wrapperTokens} | ${money(row.uncached)} | ${money(row.cached)} |`,
  );
}
const total = rows.reduce(
  (sum, row) => ({
    raw: sum.raw + row.rawTokens,
    shrunk: sum.shrunk + row.shrunkTokens,
    wrapper: sum.wrapper + row.wrapperTokens,
    uncached: sum.uncached + row.uncached,
    cached: sum.cached + row.cached,
  }),
  { raw: 0, shrunk: 0, wrapper: 0, uncached: 0, cached: 0 },
);
console.log("");
console.log(
  `total: ${total.raw} -> ${total.shrunk} tokens (${(((total.raw - total.shrunk) / total.raw) * 100).toFixed(2)}% saved), wrapper text +${total.wrapper} tokens, ${money(total.uncached)} at the first uncached read, ${money(total.cached)} over ${CACHED_TURNS} cached turns`,
);
console.log("");
for (const row of rows) {
  console.log(`${row.handle ? "handle " : "no handle "}${row.handle}  ${row.command}`);
}
