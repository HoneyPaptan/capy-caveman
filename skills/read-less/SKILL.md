---
name: read-less
description: Read compressed bash output safely. caveman shrinks large tool output before the model sees it; the compressed text is a summary, not the source of truth. Use when output looks folded, a line is missing, or a result contradicts the repo.
---

# read less, verify more

When this plugin is enabled, large bash output can arrive compressed:

```text
… 196 lines elided (caveman) …
… FAIL: TestType (0.12s)
‹caveman: shrank · 2225→81 estimated tokens · counter o200k_base · inferred · recover: caveman retrieve ccr_7b8ca73c16efc3d722117296f6d139d6›
```

Exit codes are preserved by the wrapped command. Elided lines are not.

## Rule

Compressed output is a summary, not the source of truth. Identifiers, paths, numbers and error text come through byte for byte or not at all. If something looks missing, folded, or contradicts what you expected, fetch the original before acting:

1. `caveman retrieve <handle>` for one elided block. The handle is `ccr_...` in the footer line, or `… N lines …` above a run of lines.
2. Re-read the raw file with the `read` tool, or a narrower range: `offset`/`limit` instead of the whole file.
3. Re-run the same command with a narrower scope (`git log -n 5`, `rg -n "term" src/file`) instead of trusting the folded view.

Never quote a line you have not seen, and never report "tests pass" from a shrunk run alone: check the exit code and the summary lines.

## Where it works

Handles live in the local caveman store (`~/.caveman/ccr.db`) on the machine that ran the command. A handle created on a cloud machine does not resolve on a paired device, and the reverse is also true. Retrieve on the machine that printed it.

On a paired device, hooks run only after the device owner approves this plugin's hook bundle in Settings → Devices → Plugin hooks. Recovery is always plain `caveman retrieve`, which works wherever the shell works.

## Off switch

- One command: put `CAVEMAN_CAPY=off` in front of it (`CAVEMAN_CAPY=off npm test`). Nothing is wrapped.
- Whole machine or session: set the environment variable `CAVEMAN_CAPY=off`, or add it to the thread's environment.
- Full recovery of a shrink: `caveman retrieve ccr_...` prints the exact original bytes; `caveman stats` shows what was saved.
