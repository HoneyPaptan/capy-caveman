# caveman for Capy

Bring [caveman](https://github.com/JuliusBrussee/caveman) (v5.1.0) to every Capy agent, on any model, on cloud machines and on paired devices: large bash output is compressed before the model reads it, the full text stays byte-exact recoverable, and replies follow the ultracave voice.

Capy routes model calls through its own servers, so caveman's proxy (the "Read less" request rewriter, prompt-cache repairs, and routing) cannot sit in that path. This plugin uses the hooks Capy does offer instead, and it does not pretend otherwise.

## What it contains

| Path | Role |
| --- | --- |
| `hooks.js` | A `sessionStart` hook that installs the pinned caveman CLI and its Go engine when they are missing, writes the `capy-shrink` shim once both work, and injects the voice and recovery rules; plus a `beforeTool` hook on `bash` that rewrites large-output commands to run through that shim. |
| `skills/ultracave/SKILL.md` | The ultracave voice, always on. |
| `skills/read-less/SKILL.md` | The fallback rule: compressed output is a summary, not the source of truth. |
| `test/` | A local harness that stands in for `capy-plugin check` and `capy-plugin dry-run`, the rewrite cases, and the measurement script. |

## How the rewrite works

For a bash command in one of the wrapped families, the hook replaces

```bash
npm test
```

with

```bash
if [ -x "$HOME/.caveman/capy-shrink" ]; then "$HOME/.caveman/capy-shrink" bash -c 'npm test' 2>/dev/null; else bash -c 'npm test'; fi
```

`capy-shrink` is a two-line shell shim that `sessionStart` writes only when the caveman CLI and its Go engine are both present, and it execs `<cli> tools shrink -- "$@"`. So the rewrite costs one file test, and a machine without a working caveman runs the original command. The nested `bash -c` keeps the original shell semantics for the command itself. `caveman tools shrink` stores the exact original bytes in the local CCR store and prints the compressed text, a footer and a `ccr_...` handle. The wrapped command's exit code is the tool's exit code, and its stderr is folded into the compressed text.

Wrapped families, kept because measured shrinking pays for the wrapper text:

- test and build runners: `pytest`, `tox`, `nox`, `rspec`, `ctest`, `make`, `ninja`, `tsc`, `jest`, `vitest`, `mvn`, `gradle` / `./gradlew`, `dotnet`, `swift`, `flutter`, `xcodebuild`, `cargo test|build|check|clippy|doc|bench|fetch`, `go test|build|vet|generate|mod download|tidy|graph`, `python -m pytest`, `bundle exec rspec|rake`
- package managers: `npm install|ci|ls|outdated|...`, `npm|pnpm|yarn|bun run <test|build|lint|check|typecheck|ci>`, `pip install`, `uv sync`, `poetry install`, `composer install`
- logs: `docker logs`, `docker compose logs`, `kubectl logs|describe`, `journalctl`, `dmesg`, `systemctl status`
- file dumps: `cat`

Never wrapped: anything with a pipe, redirect, background operator, command substitution, heredoc or newline; interactive forms (`--watch`, `-it`, `--follow`, `dev`, `serve`, `start`, REPLs); `git log|diff|show`, `grep`, `find`, `ls -R`, `gh` reads (measured at 0% savings, so the wrapper text would be a net loss); and anything outside the families above. Commands already wrapped, or already running caveman, are left alone.

## What works where

| Capability | Cloud machine | Paired device |
| --- | --- | --- |
| `sessionStart` install and context | yes, runs automatically | yes, after the device owner approves the hook bundle |
| `beforeTool` shrink rewrite | yes, runs automatically | yes, after approval |
| `caveman retrieve <handle>` in bash | yes | yes |
| Handles crossing machines | no: a handle resolves only on the machine that wrote it | no |
| caveman MCP server (`caveman-mcp`, STDIO) | not shipped; see below | not available |

The MCP server is deliberately not included. Capy runs STDIO MCP servers on cloud machines and uses only remote MCP servers on paired devices, so it would work on one side and not the other. `caveman-mcp` also lives in `~/.caveman/bin`, which is not on `PATH` after either install path, and a Capy STDIO server is spawned by executable name. Recovery through `caveman retrieve` in bash runs on every machine the shell runs on, so that is the path this plugin teaches and automates.

## Install

1. Add the plugin from its repository: Settings → MCP & plugins → **From GitHub repository**, `https://github.com/HoneyPaptan/capy-caveman`, or open `https://capy.ai/settings/mcp?github=https://github.com/HoneyPaptan/capy-caveman`.
2. Choose **Access** and **Project**, then add it.
3. On a paired device, approve the plugin's hook bundle in **Settings → Devices → Plugin hooks**. Approval is pinned to the digest of the compiled bundle, so a plugin update pauses on that device until it is re-approved.

Nothing is enabled organization-wide by this repository; adding it is a per-organization decision.

The plugin finds caveman through `PATH` first and then `$HOME/.caveman/cli/node_modules/.bin/caveman`. When neither exists, `sessionStart` installs the pinned CLI with `npm install --prefix $HOME/.caveman/cli @caveman-ai/cli@5.1.0`. The npm package holds only the JavaScript CLI: shrinking needs the Go engine, which `caveman setup --install` downloads into `~/.caveman/bin`, so the hook runs that too when the engine is missing, then re-checks. Only when the CLI answers and `~/.caveman/bin/caveman-engine` exists does it write the `capy-shrink` shim. Everything fails open inside the 55-second session budget: no CLI, no engine, or no shim means the session continues uncompressed and the injected context says which.

On Windows the install prefix uses `%USERPROFILE%` because npm does not accept an MSYS path; if caveman is already installed there (the usual case), nothing is installed.

## Off switch

- One command: `CAVEMAN_CAPY=off npm test` runs untouched.
- Whole session or machine: set the environment variable `CAVEMAN_CAPY=off` (any of `off`, `0`, `false`, `no`, `disable`).
- Nothing else changes the tool call: the hook returns no rewrite when the switch is off.

## Measurements

Measured on the caveman repository (2,076 commits) with caveman 5.1.0 on Windows Git Bash, counting tokens with `gpt-tokenizer` 4.1.2 (`o200k_base`, the same basis caveman reports), first run raw and then through the exact command the hook produces. Wrapper text is the extra characters the hook adds, in tokens.

| command | raw tokens | model tokens | saved | wrapper text | saved $, first read |
| --- | ---: | ---: | ---: | ---: | ---: |
| `cat` of the full `go test ./...` log (106 lines, real suite output) | 3,323 | 2,577 | 746 (22.45%) | +54 | $0.000224 |
| `go test ./engine/trim2/ -count=1 -v` | 2,368 | 2,337 | 31 (1.31%) | +60 | $0.000009 |
| `cat pnpm-lock.yaml` | 61,555 | 60,547 | 1,008 (1.64%) | +51 | $0.000302 |
| `git log --stat -n 60` (not wrapped) | 26,025 | 26,025 | 0 | 0 | $0.000000 |
| `git log -p -n 3` (not wrapped) | 223,791 | 223,791 | 0 | 0 | $0.000000 |

Wrapped commands only: 67,246 → 65,461 tokens, 2.65% saved, $0.000535 at the first uncached read on `deepseek/deepseek-v4.1-flash-1017` ($0.30/M uncached, $0.006/M cached; prices from Capy's models table). Over ten later cached turns the same saving is $0.000107. At Claude Opus 5.5 prices ($4.00/M uncached, $0.20/M cached) the same three commands save $0.00714 at the first read.

A handle round trip was verified byte-exact on both operating systems: the shrunk output's `ccr_45ae14226edbc78e532a3709092b20b6` handle returned all 21,210 bytes of the original `cat` output, identical to the raw command, on Windows Git Bash and on a Linux cloud machine.

What these numbers mean, plainly:

- Shrinking saves very little on repo reads that are mostly distinct lines. `git log`, `git diff`, `grep` and `find` compressed at 0.0–0.4%, which is why they are not wrapped: the wrapper text would cost more than the saving.
- Shrinking pays where output is repetitive: test and build logs, lock files, container logs. The 22.45% case above is the realistic ceiling for a plain log without a query.
- In dollars this is fractions of a cent. On Capy, most input is a cache read (about $0.006/M on flash), so a plugin that trims input tokens cannot be a meaningful cost lever at these savings. The bigger levers stay outside this plugin: fewer turns, less output (output is 4× the input price), and not reading a 200k-token diff in the first place.
- The seam that would change this is caveman's query-driven `trim2` selection, which needs a query per block. Caveman 5.1.0 exposes no query flag on `caveman tools shrink` or `caveman-engine compress`, and Capy hooks cannot see the prompt in `beforeTool`, so this plugin does not attempt it.

## What it cannot do inside Capy

- No request rewriting. Capy sends model calls from its own servers, so caveman's proxy cannot sit in the path. Tool output is shrunk before it becomes a tool result, not on the way to the model.
- No prompt-cache repairs, no routing/Auto, no model swaps.
- No `afterTool` output rewriting: Capy hooks can add context after a tool but cannot replace its output, and an outline generated after a large `read` arrives too late to save the read. This plugin ships no `afterTool` hook rather than faking one.
- Shrinking is a tool-output operation on one machine. Handles do not cross machines, cloud to device or the reverse.
- An 8 MiB capture limit applies to the wrapped command output; beyond it caveman returns the original or refuses, per its own policy.
- If caveman fails after the shell found it, the wrapped command's output can be lost. The hook cannot tell a caveman failure from a command failure without changing exit-code semantics, so the trade is documented here rather than hidden. For the same reason the wrapper sends caveman's own stderr to `/dev/null`: a caveman warning never reaches the transcript, and `sessionStart`'s probe is what reports whether the engine is there.

## Develop

```bash
node test/run.mjs          # rewrite cases + live shrink and retrieve checks
node test/run.mjs --cases  # rewrite cases only
node test/measure.mjs --dir ~/.capy/work/caveman-src
node test/dry-run.mjs --event beforeTool --payload '{"tool":"bash","input":{"command":"npm test"}}' --machine-kind device
```

`@capy/plugin-sdk` is not published outside Capy, so `capy-plugin check` and `capy-plugin dry-run` cannot run on an ordinary machine. `test/bootstrap.mjs` links a stub of the SDK into `node_modules` so the real `hooks.js` is imported unchanged, and `test/dry-run.mjs` dispatches one event with a ctx shaped like the documented one. The plugin is plain ESM with a single SDK import and no other dependency.

## Licence and attribution

Plugin code: MIT. caveman and its skills: Apache-2.0 / MIT, © Julius Brussee. The ultracave skill text is adapted from caveman's `skills/ultracave`. No caveman source is modified or vendored here; the CLI is installed from npm at the pinned version.
