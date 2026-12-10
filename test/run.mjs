// Rewrite cases for the beforeTool bash hook, plus live checks that run the
// rewritten command in this machine's bash and compare it with the raw command.
//
//   node test/run.mjs            cases + live checks
//   node test/run.mjs --cases    cases only
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { writeFileSync } from "node:fs";
import { bootstrap } from "./bootstrap.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
bootstrap();
const plugin = (await import(pathToFileURL(join(root, "hooks.js")).href)).default;
const hook = [].concat(plugin.hooks.beforeTool)[0];

const cases = [
  ["npm test", "wrap"],
  ["npm run build", "wrap"],
  ["npm run lint", "wrap"],
  ["npm install", "wrap"],
  ["npm ci", "wrap"],
  ["npm ls --all", "wrap"],
  ["pnpm test", "wrap"],
  ["yarn install", "wrap"],
  ["bun run build", "wrap"],
  ["go test ./...", "wrap"],
  ["go build ./...", "wrap"],
  ["go mod tidy", "wrap"],
  ["cargo test", "wrap"],
  ["cargo clippy", "wrap"],
  ["./gradlew :app:test", "wrap"],
  ["./gradlew build --stacktrace", "wrap"],
  ["gradle build", "wrap"],
  ["pytest -q", "wrap"],
  ["python3 -m pytest tests", "wrap"],
  ["mvn test", "wrap"],
  ["dotnet build", "wrap"],
  ["bundle exec rspec", "wrap"],
  ["pip install -r requirements.txt", "wrap"],
  ["make test", "wrap"],
  ["cat build/output.log", "wrap"],
  ["cat /var/log/app.log", "wrap"],
  ["cd /c/Users/hpapt/story && cat web/build.log", "wrap"],
  ["cd repo; npm test", "wrap"],
  ["docker logs api", "wrap"],
  ["docker compose logs web", "wrap"],
  ["kubectl logs deploy/api", "wrap"],
  ["journalctl -u nginx", "wrap"],
  ["git log --stat", "pass"],
  ["git diff HEAD~5", "pass"],
  ["git status", "pass"],
  ["git log -5", "pass"],
  ["git commit -m 'fix'", "pass"],
  ["git push", "pass"],
  ["git rebase -i HEAD~3", "pass"],
  ["rg -n TODO src/", "pass"],
  ["grep -rn 'fun ' app/src", "pass"],
  ["git grep -n loop", "pass"],
  ['find . -name "*.kt"', "pass"],
  ["tree -a", "pass"],
  ["ls -R out", "pass"],
  ["gh pr diff 12", "pass"],
  ["gh run view 123", "pass"],
  ["gh pr create --title x", "pass"],
  ["gh api -X POST repos/o/r/issues", "pass"],
  ["npm run dev", "pass"],
  ["npm start", "pass"],
  ["npm init", "pass"],
  ["npm publish", "pass"],
  ["yarn dev", "pass"],
  ["npm test 2>&1 | tail -40", "pass"],
  ["git log > log.txt", "pass"],
  ["cat file | grep x", "pass"],
  ["CAVEMAN_CAPY=off npm test", "pass"],
  ["rm -rf build", "pass"],
  ["ssh host", "pass"],
  ["sudo apt-get install x", "pass"],
  ["npx tsc", "pass"],
  ["tail -f app.log", "pass"],
  ["head -20 app.log", "pass"],
  ["find . -delete", "pass"],
  ["find . -exec rm {} +", "pass"],
  ["python -c 'print(1)'", "pass"],
  ["python3 script.py", "pass"],
  ["caveman tools shrink -- ls", "pass"],
  ["caveman status", "pass"],
  ["make deploy", "pass"],
  ["./gradlew run", "pass"],
  ["./gradlew installDebug", "pass"],
  ["echo hi", "pass"],
  ["worst_case_noop", "pass"],
  ["cat <<'EOF'\nhi\nEOF", "pass"],
  ["docker run -it alpine sh", "pass"],
  ["npm test && npm run build", "pass"],
  ["ls -la", "pass"],
  ["cat $(ls)", "pass"],
  ["docker logs -f api", "pass"],
];

function dispatched(command, env = process.env.CAVEMAN_CAPY) {
  const before = process.env.CAVEMAN_CAPY;
  if (env === undefined) delete process.env.CAVEMAN_CAPY;
  else process.env.CAVEMAN_CAPY = env;
  const value = hook.run({ tool: "bash", input: { command } }, {});
  if (before === undefined) delete process.env.CAVEMAN_CAPY;
  else process.env.CAVEMAN_CAPY = before;
  return value;
}

let failed = 0;
for (const [command, expected] of cases) {
  const value = dispatched(command);
  const got = value?.input?.command ? "wrap" : "pass";
  if (got !== expected) {
    failed += 1;
    console.log(`FAIL  expected ${expected}, got ${got}\n      ${command.replace(/\n/g, "\\n")}`);
  }
}

const offEnv = dispatched("npm test", "off");
if (offEnv?.input?.command) {
  failed += 1;
  console.log("FAIL  env CAVEMAN_CAPY=off still wrapped");
}

const escaped = dispatched("cat 'a b/c.log'");
if (!escaped?.input?.command?.includes("'\\''")) {
  failed += 1;
  console.log("FAIL  single quotes are not escaped for the nested shell");
}

console.log(`${cases.length + 2} cases, ${failed} failed`);

if (!process.argv.includes("--cases")) {
  const live = liveChecks();
  if (!live.ok) process.exitCode = 1;
}

function sh(command) {
  return spawnSync("bash", ["-c", command], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
}

function liveChecks() {
  const probe = sh(
    'command -v caveman || { [ -x "$HOME/.caveman/cli/node_modules/.bin/caveman" ] && echo "$HOME/.caveman/cli/node_modules/.bin/caveman"; }',
  );
  if (probe.status !== 0 || !probe.stdout.trim()) {
    console.log("live: skipped, caveman is not installed");
    return { ok: true };
  }
  const bin = probe.stdout.trim().split(String.fromCharCode(10)).pop();

  let ok = true;
  const fail = (message) => {
    ok = false;
    console.log(`FAIL  ${message}`);
  };

  const target = join(root, "test", "fixtures", "big.log");
  writeFileSync(target, bigLog());

  const raw = sh(`cat '${target}'`);
  const rewritten = dispatched(`cat '${target}'`);
  const shrunk = sh(rewritten.input.command);

  if (shrunk.status !== 0) fail(`wrapped cat exited ${shrunk.status}`);
  if (!shrunk.stdout.includes("ccr_")) fail("wrapped cat output has no recovery handle");
  if (shrunk.stdout.length >= raw.stdout.length) {
    fail(`wrapped output is not smaller (${shrunk.stdout.length} vs ${raw.stdout.length} bytes)`);
  }

  const handle = (shrunk.stdout.match(/ccr_[0-9a-f]{32}/) ?? [])[0];
  if (!handle) {
    fail("no handle to retrieve");
  } else {
    const recovered = sh(`"${bin}" retrieve ${handle}`);
    if (recovered.status !== 0) fail(`retrieve exited ${recovered.status}: ${recovered.stderr.trim()}`);
    else if (recovered.stdout !== raw.stdout) fail("retrieved bytes differ from the raw command output");
    else console.log(`live: retrieve ${handle} is byte-exact (${recovered.stdout.length} bytes)`);
  }

  const missing = sh(dispatched("cat /nonexistent-caveman-test").input.command);
  const missingRaw = sh("cat /nonexistent-caveman-test");
  if (missing.status !== missingRaw.status) {
    fail(`exit code changed: raw ${missingRaw.status}, wrapped ${missing.status}`);
  } else {
    console.log(`live: exit code ${missing.status} preserved on a failing command`);
  }

  const quoted = "cat 'a b/c.log'";
  const quotedRaw = sh(`${quoted} 2>&1`);
  const quotedShrunk = sh(`${dispatched(quoted).input.command} 2>&1`);
  if (quotedShrunk.status !== quotedRaw.status) {
    fail(`quoted command exit changed: ${quotedRaw.status} -> ${quotedShrunk.status}`);
  } else {
    console.log(`live: single-quoted path keeps exit ${quotedRaw.status}`);
  }
  return { ok };
}

function bigLog() {
  const lines = [];
  for (let i = 0; i < 400; i += 1) {
    lines.push(`2026-12-10T14:0${i % 10}:00Z INFO request ${i} served in ${20 + (i % 7)}ms`);
    if (i === 237) {
      lines.push("2026-12-10T14:03:57Z ERROR payment client: ledger-db timeout after 30s");
      lines.push("    at LedgerClient.charge (ledger/client.go:88)");
    }
  }
  return `${lines.join("\n")}\n`;
}
