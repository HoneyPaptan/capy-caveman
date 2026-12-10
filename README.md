# caveman for Capy

> **Status: skills only, 0.4.1.** Capy's GitHub importer rejects a manifest that declares agent hooks: `extensions["ai.capy"]: Expected no excess property at ["hooks"]`, whatever `hooks` contains. Until that changes, `plugin.json` declares no hooks, so an install from this repository adds the two skills and nothing else. `hooks.js` stays in the repository, tested and documented, for the import path that accepts it. Everything below about shrinking describes the hooks, marked where they are not live.

Bring [caveman](https://github.com/JuliusBrussee/caveman) (v5.1.0) to every Capy agent, on any model, on cloud machines and on paired devices: large bash output is compressed before the model reads it, the full text stays byte-exact recoverable, and replies follow the ultracave voice.

Capy routes model calls through its own servers, so caveman's proxy (the "Read less" request rewriter, prompt-cache repairs, and routing) cannot sit in that path. This plugin uses the hooks Capy does offer instead, and it does not pretend otherwise.

Nothing here is model-specific. The hooks rewrite tool input before any model reads it, so the savings and the recovery rules apply to every model in Capy's picker; the price tables below use cheap Capy-credit models as the worked example. No provider API key is involved: caveman runs locally, and the only credentials in play are Capy's own.

## What it contains

| Path | Role |
| --- | --- |
| `plugin.json` | Manifest: name, version, description, and `extensions["ai.capy"].displayName`. It carries no `hooks` key because the importer rejects one today. |
| `hooks.js` | Not loaded by an install from this repository yet; it is the hook bundle for when it can be. A `sessionStart` hook that installs the pinned caveman CLI and its Go engine when they are missing, writes the `capy-shrink` shim as soon as the CLI answers, and injects the voice and recovery rules; `beforeTool` hooks on `bash` (run large-output commands through that shim), on `read` (compress a whole-file read into a cached copy), and on `edit`/`write`/`apply_patch` (send a write aimed at a compressed copy back to the raw file). |
| `skills/ultracave/SKILL.md` | The ultracave voice, always on. |
| `skills/read-less/SKILL.md` | The fallback rule: compressed output is a summary, not the source of truth. |
| `test/` | A local harness that stands in for `capy-plugin check` and `capy-plugin dry-run`: manifest and skills checks, rewrite cases, live read-shrink checks, and the measurement script. |

## How the rewrite works

For a bash command in one of the wrapped families, the hook replaces

```bash
npm test
```

with

```bash
if [ -x "$HOME/.caveman/capy-shrink" ]; then "$HOME/.caveman/capy-shrink" bash -c 'npm test'; else bash -c 'npm test'; fi
```

`capy-shrink` is a small shell shim that `sessionStart` writes as soon as the caveman CLI answers; it runs `<cli> tools shrink -- "$@"` with stdout redirected to a temp file, `cat`s that file, filters caveman's own JSON stderr lines and removes the temp file. The file hop is not decoration: caveman 5.1.0 drops the tail of its output when stdout is a pipe, which is how Capy captures bash. So the rewrite costs one file test, and a machine without a working caveman runs the original command. The nested `bash -c` keeps the original shell semantics for the command itself. `caveman tools shrink` stores the exact original bytes in the local CCR store and prints the compressed text, a footer and a `ccr_...` handle. The wrapped command's exit code is the tool's exit code. caveman folds the command's stderr into its own stdout, so stderr text still reaches the model, as ordinary output rather than on the stderr stream.

Wrapped families, kept because measured shrinking pays for the wrapper text:

- test and build runners: `pytest`, `tox`, `nox`, `rspec`, `ctest`, `make`, `ninja`, `tsc`, `jest`, `vitest`, `mvn`, `gradle` / `./gradlew`, `dotnet`, `swift`, `flutter`, `xcodebuild`, `cargo test|build|check|clippy|doc|bench|fetch`, `go test|build|vet|generate|mod download|tidy|graph`, `python -m pytest`, `bundle exec rspec|rake`
- package managers: `npm install|ci|ls|outdated|...`, `npm|pnpm|yarn|bun run <test|build|lint|check|typecheck|ci>`, `pip install`, `uv sync`, `poetry install`, `composer install`
- logs: `docker logs`, `docker compose logs`, `kubectl logs|describe`, `journalctl`, `dmesg`, `systemctl status`
- file dumps: `cat`

Never wrapped: anything with a pipe, redirect, background operator, command substitution, heredoc or newline; interactive forms (`--watch`, `-it`, `--follow`, `dev`, `serve`, `start`, REPLs); `git log|diff|show`, `grep`, `find`, `ls -R`, `gh` reads (measured at 0% savings, so the wrapper text would be a net loss); and anything outside the families above. Commands already wrapped, or already running caveman, are left alone.

## Read less on the read tool

A `read` of a whole file over 24 KB with no `offset` and no `limit` is compressed before the model sees it. The hook pipes the file through `caveman-engine compress`, caches the result under `~/.capy/work/caveman/` keyed by path, size, mtime and caveman version, rewrites the tool call to that cached copy, and returns a note naming the raw path and the block's `ccr_...` handle.

What a compressed copy keeps and loses, from `engine/trim2/trim.go` (38,534 bytes, 12,245 tokens):

```go
func marker(n int) string { /* caveman: body elided */ }
```

Package comments, imports, type and function signatures and top-of-file prose survive; function bodies are replaced by that marker. It is a map of a file, not the file.

The hook only rewrites when the compressor actually earned it: the copy must be at least 20% smaller in bytes and caveman must have stored a recovery handle, otherwise the read goes through untouched. `offset`/`limit` reads, reads under 24 KB, binary and archive extensions, and reads of a cached copy itself are never rewritten. A second read of the same unchanged file reuses the cached copy.

Because a compressed copy is a file on disk with a plausible name, a model can aim a later `edit` or `write` at it. That would either fail or clobber the raw file with compressed text, so a second hook maps any path under `~/.capy/work/caveman/` back to the raw file it came from, and returns a note. `apply_patch` cannot be remapped safely (paths live inside the patch text), so it gets the raw paths in a note instead.

Measured on that file: 12,245 → 4,624 tokens for the copy, plus a 135-token note, so 7,486 tokens net less on one whole-file read (61%). The on-against-off runs below show what that trades away when a task needs exact line numbers.

## What works where

Everything in the table below needs the hooks, which the current install path does not deliver; only the two skills load today.

| Capability | Cloud machine | Paired device |
| --- | --- | --- |
| `sessionStart` install and context | yes, runs automatically | yes, after the device owner approves the hook bundle |
| `beforeTool` shrink rewrite | yes, runs automatically | yes, after approval |
| `read` compression of a whole file over 24 KB | yes, runs automatically | yes, after approval |
| `caveman retrieve <handle>` in bash | yes | yes |
| Handles crossing machines | no: a handle resolves only on the machine that wrote it | no |
| caveman MCP server (`caveman-mcp`, STDIO) | works if configured by absolute path; not shipped | not available |

The MCP server is deliberately not included. Capy runs STDIO MCP servers on cloud machines and uses only remote MCP servers on paired devices, so it would work on one side and not the other. The server itself is healthy: on a Linux machine, `~/.caveman/bin/caveman-mcp version --json` answers and a stdio `initialize` + `tools/list` handshake returns five tools (`caveman_compress`, `caveman_retrieve`, `caveman_stats`, `caveman_toon_encode`, `caveman_toon_decode`). But `command -v caveman-mcp` is empty after both install paths, so a Capy STDIO server naming it by bare executable name cannot start; it needs the absolute `~/.caveman/bin/caveman-mcp`. Recovery through `caveman retrieve` in bash runs on every machine the shell runs on, which is the path this plugin teaches and automates.

## Install

1. Add the plugin from its repository: Settings → MCP & plugins → **From GitHub repository**, `https://github.com/HoneyPaptan/capy-caveman`, or open `https://capy.ai/settings/mcp?github=https://github.com/HoneyPaptan/capy-caveman`.
2. Choose **Access** and **Project**, then add it. What lands is the two skills: the ultracave voice, and the read-less recovery rule.
3. When a version that declares hooks does import, a paired device will ask the device owner to approve the hook bundle in **Settings → Devices → Plugin hooks**, pinned to the digest of the compiled bundle.

Nothing is enabled organization-wide by this repository; adding it is a per-organization decision.

The plugin finds caveman through `PATH` first and then `$HOME/.caveman/cli/node_modules/.bin/caveman`. When neither exists, `sessionStart` installs the pinned CLI with `npm install --prefix $HOME/.caveman/cli @caveman-ai/cli@5.1.0`. The npm package holds only the JavaScript CLI: shrinking needs the Go engine, which `caveman setup --install` downloads into `~/.caveman/bin`. That download takes minutes, more than the 55-second session budget, so when the engine is missing the hook writes the shim anyway, launches `setup --install` detached from the session (`setsid`, `nohup` as fallback) and injects context saying the engine is downloading. The shim itself tests for `~/.caveman/bin/caveman-engine` on every call and runs the command unshrunk through `exec "$@"` until the engine lands, so shrinking starts on the next command after the download finishes, with no session restart. Everything fails open: no CLI, no engine, or no shim means the session continues uncompressed and the injected context says which.

On Windows the install prefix uses `%USERPROFILE%` because npm does not accept an MSYS path; if caveman is already installed there (the usual case), nothing is installed.

## Off switch

The switch belongs to the hooks, which the current install path does not deliver. It applies the moment a hook-bearing version imports.

- One command: `CAVEMAN_CAPY=off npm test` runs untouched.
- Whole session or machine: set the environment variable `CAVEMAN_CAPY=off` (any of `off`, `0`, `false`, `no`, `disable`). That covers bash, read, edit, write and apply_patch: with the switch off, no tool input is rewritten.
- Nothing else changes the tool call: the hooks return no rewrite when the switch is off.

## Measurements

Measured on the caveman repository (2,076 commits) with caveman 5.1.0 on Windows Git Bash, counting tokens with `gpt-tokenizer` 4.1.2 (`o200k_base`, the same basis caveman reports), first run raw and then through the exact command the hook produces. Wrapper text is the extra characters the hook adds, in tokens.

| command | raw tokens | model tokens | saved | wrapper text | saved $, first read | net $, first read |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `cat` of a 614 KB log (6,000 lines) | 226,000 | 289 | 225,711 (99.87%) | +50 | $0.0677 | $0.0677 |
| `cat` of the full `go test ./...` log (106 lines, real suite output) | 3,323 | 2,577 | 746 (22.45%) | +48 | $0.000224 | $0.000209 |
| `go test ./engine/trim2/ -count=1 -v` | 2,368 | 2,338 | 30 (1.27%) | +54 | $0.000009 | $0.000000 |
| `cat pnpm-lock.yaml` | 61,555 | 60,547 | 1,008 (1.64%) | +45 | $0.000302 | $0.000289 |
| `git log --stat -n 60` (not wrapped) | 26,025 | 26,025 | 0 | 0 | $0.000000 | $0.000000 |
| `git log -p -n 3` (not wrapped) | 223,791 | 223,791 | 0 | 0 | $0.000000 | $0.000000 |

Prices are `deepseek/deepseek-v4.1-flash-1017`: $0.30/M uncached input, $0.006/M cached input. Net subtracts the wrapper text the model also reads.

The three wrapped repo commands together: 67,246 → 65,462 tokens, 1784 saved (2.65%), 147 of wrapper text, so 1,637 net tokens: $0.000491 at the first uncached read and $0.000098 over ten later cached turns. At Claude Opus 5.5 prices ($4.00/M uncached, $0.20/M cached) the same three commands net $0.0065 at the first read.

The large-log row is the case this plugin exists for, and it is two orders of magnitude bigger than everything else: one 614 KB build or container log costs 225,661 net tokens less, which on flash is $0.0677 if that turn's input is uncached and $0.0135 if the read is re-sent ten times at cache price.


A handle round trip was verified byte-exact on both operating systems. On Windows Git Bash, `cat` of a 614,154-byte log shrank to 771 bytes with handle `ccr_6a7c50dd6638c7aa534493b6f6dd6596`, and `caveman retrieve` returned all 614,154 bytes, `cmp`-identical to the file. On a Linux cloud machine, `cat pnpm-lock.yaml` (133,085 bytes) with handle `ccr_0782d434c9eb356daccc49966284b91d` retrieved 133,085 bytes, byte-identical. The repository's own `node test/run.mjs` live check repeats the same round trip on any machine where the engine is installed.

## Why the shim writes to a file first

caveman 5.1.0 writes its stdout and then its footer as two separate `process.stdout.write` calls and exits. When stdout is a pipe, that second write is asynchronous, so the tail is sometimes dropped: across ten Linux runs of the same 133 KB shrink, nine returned exactly 65,536 bytes cut mid-line and with no footer, and the tenth lost only the footer. Capy captures bash output through a pipe, so that made large output — the only output worth shrinking — arrive truncated and unrecoverable exactly when it mattered. The shim therefore runs caveman with stdout redirected to a temp file, `cat`s the file when caveman exits, and removes it with a trap. Ten consecutive pipe runs of the 614 KB case now return identical output, footer included, every time.

The same shim keeps the wrapped command's own stderr. caveman writes one JSON line per shrink to stderr; the shim drops lines matching `^{"key":` and passes the rest through, so a compiler error on stderr still reaches the model. Exit codes are preserved unchanged.


What these numbers mean, plainly:

- Shrinking saves very little on repo reads that are mostly distinct lines. `git log`, `git diff`, `grep` and `find` compressed at 0.0–0.4%, which is why they are not wrapped: the wrapper text would cost more than the saving.
- Shrinking pays where output is repetitive: test and build logs, lock files, container logs. The 22.45% case above is the realistic ceiling for a plain log without a query.
- In dollars this is fractions of a cent. On Capy, most input is a cache read (about $0.006/M on flash), so a plugin that trims input tokens cannot be a meaningful cost lever at these savings. The bigger levers stay outside this plugin: fewer turns, less output (output is 4× the input price), and not reading a 200k-token diff in the first place.
- The seam that would change this is caveman's query-driven `trim2` selection, which needs a query per block. Caveman 5.1.0 exposes no query flag on `caveman tools shrink` or `caveman-engine compress`, and Capy hooks cannot see the prompt in `beforeTool`, so this plugin does not attempt it.

## Measured on Capy credits: on against off

Two cheap Capy API models, the same fixed read-only task, one cloud machine per run: answer five questions about the caveman source with exact values and file:line citations, which forces full reads of a 38 KB Go file and raw checks for line numbers. Compression was ON through the plugin's own hooks (dispatched by `test/hook-call.mjs` and a `cb`/`cr` wrapper, because a plain subagent cannot load a Capy plugin) and OFF with the raw tools. Both ON and OFF runs include their own one-off setup except the deepseek ON run marked preinstalled.

| run | model | compression | turns | total tokens | uncached | cache read | output | charged |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| OFF | deepseek-v4.1-flash | off | 19 | 478,485 | 34,196 | 438,774 | 5,515 | $0.02 |
| ON preinstalled | deepseek-v4.1-flash | on | 19 | 561,873 | 45,861 | 506,938 | 9,074 | $0.03 |
| OFF repeat | deepseek-v4.1-flash | off | 36 | 990,452 | 45,056 | 934,688 | 10,708 | $0.03 |
| OFF | glm-5.3-flash | off | 9 | 183,248 | 24,102 | 155,948 | 3,198 | $0.01 |
| ON | glm-5.3-flash | on | 22 | 532,892 | 34,057 | 491,072 | 7,763 | $0.02 |

Quality, graded against the source by hand: both ON runs answered all five questions exactly (18 top-level exported identifiers, 13 `TypeXxx` constants, the footer template and its three values, `8 << 20` and `8 << 10`, `slices` and `go 1.26.11`). The deepseek OFF run got every name right but miscounted the total as 17; the glm OFF run missed five of the eight exported constants and cited the wrong line for the `slices` import.

What that means, plainly: on a task that needs exact line numbers, compression did not save money. It cost more, because the compressed copy renumbers lines, so a model that must cite them goes back to the raw file anyway, and the helper turns themselves add tokens. Run-to-run variance on the same task and model was larger than the effect: two OFF runs of deepseek differed by 2× (478k against 990k tokens). The honest reading is that read-shrink buys answer quality on a cheap model (glm went from partial to exact) and does not reduce cost on citation-heavy work. Where it does pay is a read whose bodies nobody needs: the 38 KB file above, whole, as a map, is 12,245 → 4,624 tokens with a 135-token note, 7,486 net tokens saved on that read.

## What it cannot do inside Capy

- No request rewriting. Capy sends model calls from its own servers, so caveman's proxy cannot sit in the path. Tool output is shrunk before it becomes a tool result, not on the way to the model.
- No prompt-cache repairs, no routing/Auto, no model swaps.
- No `afterTool` output rewriting: Capy hooks can add context after a tool but cannot replace its output, and an outline generated after a large `read` arrives too late to save the read. This plugin ships no `afterTool` hook rather than faking one.
- Shrinking is a tool-output operation on one machine. Handles do not cross machines, cloud to device or the reverse.
- An 8 MiB capture limit applies to the wrapped command output; beyond it caveman returns the original or refuses, per its own policy.
- If caveman fails after the shell found it, the wrapped command's output can be lost. The hook cannot tell a caveman failure from a command failure without changing exit-code semantics, so the trade is documented here rather than hidden. caveman's own JSON stderr lines are filtered out of the transcript by the shim, and `sessionStart`'s probe is what reports whether the engine is there.

## Develop

The manifest check is the only one that needs nothing installed: `node test/manifest.mjs` validates `plugin.json` and `skills/` against the Agent Plugins 1.0.0 manifest rules and Capy's skill folder conventions.

```bash
node test/run.mjs          # rewrite cases + live shrink and retrieve checks
node test/run.mjs --cases  # rewrite cases only
node test/read.mjs         # live read-shrink, raw-path and off-switch checks
node test/measure.mjs --dir ~/.capy/work/caveman-src
node test/dry-run.mjs --event beforeTool --payload '{"tool":"bash","input":{"command":"npm test"}}' --machine-kind device
```

`@capy/plugin-sdk` is not published outside Capy, so `capy-plugin check` and `capy-plugin dry-run` cannot run on an ordinary machine. `test/bootstrap.mjs` links a stub of the SDK into `node_modules` so the real `hooks.js` is imported unchanged, and `test/dry-run.mjs` dispatches one event with a ctx shaped like the documented one. The plugin is plain ESM with a single SDK import and no other dependency.

## Licence and attribution

Plugin code: MIT. caveman and its skills: Apache-2.0 / MIT, © Julius Brussee. The ultracave skill text is adapted from caveman's `skills/ultracave`. No caveman source is modified or vendored here; the CLI is installed from npm at the pinned version.
