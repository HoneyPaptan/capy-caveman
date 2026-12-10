import { definePlugin } from "@capy/plugin-sdk";

const OFF_VALUES = new Set(["off", "0", "false", "no", "disable", "disabled"]);

const CD_PREFIX = /^\s*cd\s+(?:"[^"]+"|'[^']+'|[^\s;&|]+)\s*(?:&&|;)\s*/;
const META = /[\n\r|;&<>`]|\$\(/;
const DENY = /(^|\s)(--?watch|--?interactive|-it|--tty|--follow|--serve|--inspect|--open|--repl)(\s|$)/;

const SCRIPT_OK =
  /^(test|tests|test:.*|.*:test|build|build:.*|.*:build|check|check:.*|typecheck|types|lint|lint:.*|compile|verify|ci|e2e|test:e2e)$/;

const PACKAGE_WORDS = new Set([
  "install",
  "i",
  "ci",
  "ls",
  "list",
  "outdated",
  "view",
  "info",
  "audit",
  "dedupe",
  "why",
  "explain",
  "fetch",
  "download",
  "tidy",
  "graph",
]);

// Families are kept to those where measured shrinking pays for the wrapper text.
// git log/diff/show, grep, find, ls -R and gh read commands measured at ~0% on
// caveman 5.1.0 and were dropped: see README, Measurements.
const DETECTORS = [
  {
    id: "test-build",
    test: (c) =>
      /^(pytest|tox|nox|rspec|ctest|make|ninja|tsc|jest|vitest|mvn|gradle|\.\/gradlew|dotnet|swift|flutter|xcodebuild|cargo|go|python3?|bundle|pip3?|uv|poetry|composer|java)\b/.test(
        c,
      ) && isBuildOrTest(c),
  },
  {
    id: "package-manager",
    test: (c) => /^(npm|pnpm|yarn|bun)\b/.test(c) && isPackageOrScript(c),
  },
  {
    id: "logs",
    test: (c) =>
      /^(docker\s+(compose\s+)?logs|kubectl\s+(logs|describe)|journalctl|dmesg|systemctl\s+status)\b/.test(c),
    guard: (c) => !/(^|\s)(-f|-F|--follow)(\s|$)/.test(c),
  },
  {
    id: "file-dump",
    test: (c) => /^cat\b/.test(c),
  },
];

function isBuildOrTest(c) {
  if (/^java\b/.test(c)) return /-jar\s+\S*gradle/.test(c);
  if (/^python3?\b/.test(c)) return /^\S+\s+-m\s+(pytest|unittest)\b/.test(c);
  if (/^go\b/.test(c)) return /^go\s+(test|build|vet|generate|mod\s+(download|tidy|graph))\b/.test(c);
  if (/^cargo\b/.test(c)) return /^cargo\s+(test|build|check|clippy|doc|bench|fetch)\b/.test(c);
  if (/^bundle\b/.test(c)) return /^bundle\s+exec\s+(rspec|rake)\b/.test(c);
  if (/^(gradle|\.\/gradlew)\b/.test(c)) {
    if (/(^|\s)(run|runDebug|serve|watch|installDebug)\b/.test(c)) return false;
    return /(^|\s):?[\w.-]*:?(test|check|lint|build|assemble|compile|dependencies|tasks|projects)(\s|$)/.test(c);
  }
  if (/^make\b/.test(c)) return !/(^|\s)(install|deploy|publish|clean)\s*$/.test(c);
  return true;
}

function isPackageOrScript(c) {
  const m = c.match(/^(npm|pnpm|yarn|bun)\s+(?:run(?:-script)?\s+)?(\S+)/);
  if (!m) return false;
  const [, pm, word] = m;
  if (/^(add|remove|uninstall|update|upgrade|init|create|publish|login|logout|link|exec|dlx|x|patch|pack|rebuild)\b/.test(word)) {
    return false;
  }
  if (pm === "yarn" && word === "install") return true;
  if (PACKAGE_WORDS.has(word)) return true;
  return SCRIPT_OK.test(word);
}

function detection(command) {
  for (const detector of DETECTORS) {
    if (!detector.test(command)) continue;
    if (DENY.test(command)) return null;
    if (detector.guard && !detector.guard(command)) return null;
    return detector.id;
  }
  return null;
}

function offFor(command, env) {
  const value = String(env ?? "").trim().toLowerCase();
  if (OFF_VALUES.has(value)) return true;
  return /^\s*CAVEMAN_CAPY\s*=\s*(off|0|false|no|disable|disabled)\b/i.test(command);
}

function splitCd(command) {
  const m = command.match(CD_PREFIX);
  if (!m) return { prefix: "", rest: command.trim() };
  const head = m[0].trim().replace(/;$/, "&&");
  return { prefix: `${head} `, rest: command.slice(m[0].length).trim() };
}

export function rewrite(command, env = process.env.CAVEMAN_CAPY) {
  if (typeof command !== "string") return null;
  const trimmed = command.trim();
  if (!trimmed) return null;
  if (offFor(trimmed, env)) return null;
  if (/caveman\s+tools\s+shrink/.test(trimmed)) return null;
  if (/^caveman\b/.test(trimmed)) return null;
  const { prefix, rest } = splitCd(trimmed);
  if (!rest) return null;
  if (META.test(rest)) return null;
  if (!detection(rest)) return null;
  return `${prefix}${wrap(rest)}`;
}

function wrap(rest) {
  const escaped = rest.replace(/'/g, "'\\''");
  return (
    'if [ -x "$HOME/.caveman/capy-shrink" ]; ' +
    `then "$HOME/.caveman/capy-shrink" bash -c '${escaped}'; ` +
    `else bash -c '${escaped}'; fi`
  );
}

// sessionStart writes the shim as soon as the CLI answers; the shim itself
// checks for the Go engine on every call, so a session can start before the
// engine download finishes.
const REMOVE_SHIM = 'rm -f "$HOME/.caveman/capy-shrink"';

const ENGINE_CHECK =
  'if [ -x "$HOME/.caveman/bin/caveman-engine" ] || [ -x "$HOME/.caveman/bin/caveman-engine.exe" ]; then echo yes; else echo no; fi';

const STATE_CHECK = [
  'bin="$(command -v caveman 2>/dev/null || true)"',
  'if [ -z "$bin" ] && [ -x "$HOME/.caveman/cli/node_modules/.bin/caveman" ]; then bin="$HOME/.caveman/cli/node_modules/.bin/caveman"; fi',
  'if [ -z "$bin" ]; then echo none; else echo "$bin"; fi',
].join("; ");

const INSTALL_ARGS = [
  "install",
  "--prefix",
  null,
  "@caveman-ai/cli@5.1.0",
  "--no-audit",
  "--no-fund",
  "--loglevel=error",
];

const CONTEXT_OK = [
  "caveman is installed on this machine. Bash output from test, build, package-manager and log commands may come back compressed: elided runs look like `… N lines …` and a footer names a `ccr_...` handle. A whole-file read of a file over 24 KB also comes back as a compressed copy with function bodies elided, and the note above it names the raw path.",
  "Compressed output is a summary, not the source of truth. If a line you need is missing, folded, or contradicts what you expected, fetch the original before acting: `caveman retrieve <handle>` for that block, or re-read the file or rerun the command with a narrower range.",
  "Voice: ultracave (skills/ultracave). Recovery rules: skills/read-less.",
].join("\n");

const CONTEXT_MISSING = [
  "caveman is not installed on this machine, so bash output is not being compressed here. Continue normally.",
  "Voice: ultracave (skills/ultracave).",
].join("\n");

const CONTEXT_NO_ENGINE = [
  "caveman's CLI is on this machine but its compression engine is not, so bash output is not being compressed here. `caveman setup --install` downloads it.",
  "Voice: ultracave (skills/ultracave).",
].join("\n");

const CONTEXT_DOWNLOADING = [
  "caveman is installed on this machine; its compression engine is downloading in the background and shrinking starts as soon as it lands.",
  "Compressed output is a summary, not the source of truth. If a line you need is missing, folded, or contradicts what you expected, fetch the original before acting: `caveman retrieve <handle>` for that block, or re-read the file or rerun the command with a narrower range.",
  "Voice: ultracave (skills/ultracave). Recovery rules: skills/read-less.",
].join("\n");

function quoteShell(value) {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function backgroundInstall(bin) {
  const inner = quoteShell(`${quoteShell(bin)} setup --install`);
  return (
    `if command -v setsid >/dev/null 2>&1; then setsid sh -c ${inner} >/dev/null 2>&1 & ` +
    `else nohup sh -c ${inner} >/dev/null 2>&1 & fi`
  );
}

function shimScript(bin) {
  const quoted = `'${bin.replace(/'/g, "'\\''")}'`;
  return [
    'mkdir -p "$HOME/.caveman"',
    'cat > "$HOME/.caveman/capy-shrink" <<\'CAPY_EOF\'',
    "#!/bin/sh",
    'E="$HOME/.caveman/bin/caveman-engine"',
    '[ -x "$E.exe" ] && E="$E.exe"',
    '[ -x "$E" ] || exec "$@"',
    'O=$(mktemp "${TMPDIR:-/tmp}/capyshrink.XXXXXX") || exit 1',
    'trap \'rm -f "$O" "$O.err"\' EXIT',
    `${quoted} tools shrink -- "$@" >"$O" 2>"$O.err"`,
    "rc=$?",
    'cat "$O"',
    'grep -Ev \'^\\{"[a-z_]+":\' "$O.err" >&2',
    "exit $rc",
    "CAPY_EOF",
    'chmod +x "$HOME/.caveman/capy-shrink"',
  ].join("\n");
}

const READ_MIN_BYTES = 24000;
const READ_MIN_SAVING = 20;
const SHRINK_ROOT = "$HOME/.capy/work/caveman";

// caveman-engine compress reads stdin and writes the compressed copy to stdout,
// keeping the original in its local store with a ccr_ handle. The same content
// is compressed once per (path, size, mtime, version) and cached.
const READ_SHRINK = [
  "set -u",
  'p="$1"; root="$2"; minsz="$3"; minsave="$4"',
  'root="${root/\\$HOME/$HOME}"',
  '[ -n "$p" ] || exit 0',
  'if command -v cygpath >/dev/null 2>&1; then case "$p" in [A-Za-z]:[\\\\/]*) p="$(cygpath -u "$p")";; esac; fi',
  'case "$p" in "$root"/*) exit 0;; esac',
  '[ -f "$p" ] || exit 0',
  'case "$p" in *.png|*.jpg|*.jpeg|*.gif|*.webp|*.pdf|*.zip|*.tar|*.gz|*.xz|*.bz2|*.7z|*.exe|*.dll|*.so|*.dylib|*.wasm|*.db|*.sqlite|*.woff|*.woff2|*.ttf|*.otf|*.mp4|*.mov|*.bin) exit 0;; esac',
  'sz=$(wc -c <"$p" 2>/dev/null | tr -d " ")',
  '[ -n "$sz" ] && [ "$sz" -ge "$minsz" ] || exit 0',
  'bin="$HOME/.caveman/bin/caveman-engine"',
  '[ -x "$bin.exe" ] && bin="$bin.exe"',
  '[ -x "$bin" ] || exit 0',
  'st=$(stat -c "%s-%Y" "$p" 2>/dev/null || stat -f "%z-%m" "$p" 2>/dev/null || printf "%s" "$sz")',
  'h=$(printf "%s\\n%s\\n5.1.0" "$p" "$st" | sha256sum | cut -c1-32)',
  'mkdir -p "$root/index"',
  'shrunk="$root/$h-$(basename "$p")"',
  'if [ ! -s "$shrunk" ]; then',
  '  tmp="$root/$h.tmp"',
  '  "$bin" compress <"$p" >"$tmp" 2>"$root/$h.err" || { rm -f "$tmp"; exit 0; }',
  '  after=$(wc -c <"$tmp" | tr -d " ")',
  '  [ "$after" -lt "$sz" ] || { rm -f "$tmp"; exit 0; }',
  '  saved=$(( (sz - after) * 100 / sz ))',
  '  [ "$saved" -ge "$minsave" ] || { rm -f "$tmp"; exit 0; }',
  '  grep -q "ccr_" "$root/$h.err" || { rm -f "$tmp"; exit 0; }',
  '  mv "$tmp" "$shrunk"',
  "fi",
  'handle=$(grep -o "ccr_[0-9a-f]*" "$root/$h.err" 2>/dev/null | head -1)',
  'nat() { if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf "%s" "$1"; fi; }',
  'raw="$(nat "$p")"',
  'out="$(nat "$shrunk")"',
  'printf "%s\\n" "$raw" >"$root/index/$h.raw"',
  'after=$(wc -c <"$shrunk" | tr -d " ")',
  'printf \'{"raw":"%s","shrunk":"%s","handle":"%s","bytes_before":%s,"bytes_after":%s}\\n\' "$raw" "$out" "$handle" "$sz" "$after"',
].join("\n");

// A tool call handed the compressed copy (by a model that echoed the path it
// read) is pointed back at the raw file, so edit and write keep raw bytes.
const PATH_MAP = [
  'p="$1"; root="$2"',
  'root="${root/\\$HOME/$HOME}"',
  '[ -n "$p" ] || exit 0',
  'if command -v cygpath >/dev/null 2>&1; then case "$p" in [A-Za-z]:[\\\\/]*) p="$(cygpath -u "$p")";; esac; fi',
  'case "$p" in "$root"/*) ;; *) exit 0;; esac',
  'b=$(basename "$p")',
  'f="$root/index/${b%%-*}.raw"',
  '[ -f "$f" ] || exit 0',
  'head -1 "$f"',
].join("\n");

async function resolve(ctx) {
  try {
    const state = await ctx.exec("bash", ["-c", STATE_CHECK], { timeoutMs: 8000 });
    const bin = (state.stdout || "").trim();
    if (state.exitCode !== 0 || !bin || bin === "none") return null;
    const version = await ctx.exec("bash", ["-c", `"${bin}" --version`], { timeoutMs: 8000 });
    if (version.exitCode !== 0) return null;
    const text = `${version.stdout || ""}${version.stderr || ""}`;
    const m = text.match(/"version"\s*:\s*"([^"]+)"/);
    return { bin, version: m ? m[1] : "unknown" };
  } catch {
    return null;
  }
}

function homeFor(ctx) {
  const env = process.env;
  if (ctx.machineKind === "device") return env.USERPROFILE || env.HOME || "";
  return env.HOME || "/root";
}

async function install(ctx) {
  const home = homeFor(ctx);
  if (!home) return null;
  const prefix = `${home}/.caveman/cli`;
  const args = INSTALL_ARGS.map((arg) => (arg === null ? prefix : arg));
  await ctx.exec("npm", args, { timeoutMs: 40000 });
  return resolve(ctx);
}

async function engineReady(ctx) {
  try {
    const res = await ctx.exec("bash", ["-c", ENGINE_CHECK], { timeoutMs: 8000 });
    return (res.stdout || "").trim() === "yes";
  } catch {
    return false;
  }
}

async function mapPath(ctx, filePath) {
  try {
    const res = await ctx.exec("bash", ["-c", PATH_MAP, "caveman-map", filePath, SHRINK_ROOT], { timeoutMs: 8000 });
    const raw = (res.stdout || "").trim();
    return res.exitCode === 0 && raw ? raw : null;
  } catch {
    return null;
  }
}

async function dropShim(ctx) {
  try {
    await ctx.exec("bash", ["-c", REMOVE_SHIM], { timeoutMs: 8000 });
  } catch {}
}

export default definePlugin({
  name: "caveman",
  hooks: {
    sessionStart: [
      {
        id: "caveman-ready",
        description:
          "Install the pinned caveman CLI and engine when missing, point the shrink shim at it, and inject the voice and recovery rules",
        timeoutSeconds: 55,
        async run(event, ctx) {
          try {
            let found = await resolve(ctx);
            if (!found) found = await install(ctx);
            if (!found) {
              await dropShim(ctx);
              return { context: CONTEXT_MISSING };
            }
            const engine = await engineReady(ctx);
            const shim = await ctx.exec("bash", ["-c", shimScript(found.bin)], { timeoutMs: 8000 });
            if (shim.exitCode !== 0) {
              await dropShim(ctx);
              return { context: engine ? CONTEXT_NO_ENGINE : CONTEXT_MISSING };
            }
            if (!engine) {
              await ctx.exec("bash", ["-c", backgroundInstall(found.bin)], { timeoutMs: 5000 });
              return { context: CONTEXT_DOWNLOADING };
            }
            const note = found.version === "5.1.0" ? "" : `\nVersion on this machine is ${found.version}, not the pinned 5.1.0.`;
            return { context: `${CONTEXT_OK}${note}` };
          } catch {
            return { context: CONTEXT_MISSING };
          }
        },
      },
    ],
    beforeTool: [
      {
        id: "caveman-bash-shrink",
        description: "Run large-output bash commands through caveman tools shrink so compressed output reaches the model",
        match: ["bash"],
        timeoutSeconds: 10,
        run(event) {
          if (event.tool !== "bash") return;
          const input = event.input;
          if (!input || typeof input.command !== "string") return;
          const next = rewrite(input.command);
          if (!next) return;
          return { input: { command: next } };
        },
      },
      {
        id: "caveman-read-shrink",
        description:
          "Compress a whole-file read into a cached copy so the model reads less, and name the raw path for exact re-reads",
        match: ["read"],
        timeoutSeconds: 30,
        async run(event, ctx) {
          if (event.tool !== "read") return;
          const input = event.input;
          if (!input || typeof input.filePath !== "string") return;
          if (input.offset !== undefined || input.limit !== undefined) return;
          if (offFor("", process.env.CAVEMAN_CAPY)) return;
          try {
            const res = await ctx.exec(
              "bash",
              ["-c", READ_SHRINK, "caveman-read", input.filePath, SHRINK_ROOT, String(READ_MIN_BYTES), String(READ_MIN_SAVING)],
              { timeoutMs: 25000 },
            );
            const line = (res.stdout || "")
              .split("\n")
              .reverse()
              .find((l) => l.startsWith('{"raw":'));
            if (!line) return;
            const info = JSON.parse(line);
            const handle = info.handle ? ` Or \`caveman retrieve ${info.handle}\` for the exact original.` : "";
            return {
              input: { filePath: info.shrunk },
              context:
                `caveman replaced this ${info.bytes_before}-byte file read with a compressed copy (${info.bytes_after} bytes): ` +
                `signatures, comments and structure survive, bodies are elided. The raw file is ${info.raw}. ` +
                `Before any edit, and whenever a line you need is missing or contradicts what you expected, ` +
                `re-read the raw path with offset and limit, or read it in full.${handle}` +
                ` Never edit or write the compressed copy.`,
            };
          } catch {
            return;
          }
        },
      },
      {
        id: "caveman-raw-path",
        description: "Send edit, write and apply_patch to the raw file when a tool call names a compressed read copy",
        match: ["edit", "write", "apply_patch"],
        timeoutSeconds: 10,
        async run(event, ctx) {
          if (offFor("", process.env.CAVEMAN_CAPY)) return;
          const input = event.input;
          if (!input) return;
          if (event.tool === "apply_patch") {
            const paths = Array.isArray(input.filePaths) ? input.filePaths : null;
            if (!paths) return;
            const mapped = await Promise.all(paths.map((p) => mapPath(ctx, p)));
            const hits = mapped.filter(Boolean);
            if (!hits.length) return;
            return {
              context: `apply_patch names a compressed caveman read copy. Raw file(s): ${hits.join(", ")}. Build the patch against raw bytes.`,
            };
          }
          if (typeof input.filePath !== "string") return;
          const raw = await mapPath(ctx, input.filePath);
          if (!raw) return;
          return {
            input: { filePath: raw },
            context: `caveman pointed this ${event.tool} at the raw file ${raw}; the earlier read was a compressed copy.`,
          };
        },
      },
    ],
  },
});
