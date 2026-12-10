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
    "if command -v caveman >/dev/null 2>&1; " +
    `then caveman tools shrink -- bash -c '${escaped}' 2>/dev/null; ` +
    `else bash -c '${escaped}'; fi`
  );
}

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
  "caveman is installed on this machine. Bash output from test, build, package-manager and log commands may come back compressed: elided runs look like `… N lines …` and a footer names a `ccr_...` handle.",
  "Compressed output is a summary, not the source of truth. If a line you need is missing, folded, or contradicts what you expected, fetch the original before acting: `caveman retrieve <handle>` for that block, or re-read the file or rerun the command with a narrower range.",
  "Voice: ultracave (skills/ultracave). Recovery rules: skills/read-less.",
].join("\n");

const CONTEXT_MISSING = [
  "caveman is not installed on this machine, so bash output is not being compressed here. Continue normally.",
  "Voice: ultracave (skills/ultracave).",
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

export default definePlugin({
  name: "caveman",
  hooks: {
    sessionStart: [
      {
        id: "caveman-ready",
        description: "Ensure the pinned caveman CLI is on this machine and inject the voice and recovery rules",
        timeoutSeconds: 55,
        async run(event, ctx) {
          try {
            let found = await resolve(ctx);
            if (!found) found = await install(ctx);
            if (!found) return { context: CONTEXT_MISSING };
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
    ],
  },
});
