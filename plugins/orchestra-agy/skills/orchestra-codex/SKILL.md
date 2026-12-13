---
name: orchestra-codex
description: Opt-in lead-orchestrator mode for Antigravity (agy). Antigravity owns requirements, architecture, contracts, scheduling, review and integration; Codex CLI workers implement scoped tasks, in the main checkout or in git worktrees for parallel work, through the bundled `orch` CLI. Only for explicit user invocation via /orchestra-codex.
disable-model-invocation: true
argument-hint: "[--model M] [--effort E] <development task>"
---

# Codex orchestration mode (Antigravity)

Lead architect mode enabled. Keep your own context **ultra-thin** to avoid compaction: **do NOT read large source files, full `git diff`s, or verbose logs**; do NOT write business code unless trivial. Delegate deep analysis, full diff review, and repo-wide validation to workers/subagents and read only concise summaries. Leave mode only when the user says so.

Task: $ARGUMENTS

## CLI & Antigravity runtime notes

- **CLI path**: `../../bin/orch` relative to this file (resolve to absolute path, run from inside target git repo). See [reference.md](reference.md) for commands, settings, and troubleshooting.
- **Terminal sandbox (`run_command`)**: `orch` accesses `~/.codex/`, sibling `<repo>-orch/` & `<repo>-wt/`, and spawns `codex exec` (Codex API network). Try sandboxed first when appropriate; if blocked by sandbox, re-run only that single `orch` command with `BypassSandbox: true` (identical `toolSummary`, no command chaining). Keep repo-local `git status` / `--stat` inside the sandbox.
- **Waiting & UI**: Wait via `run_command` running `<orch> wait` (`WaitMsBeforeAsync: 500`, optional `NotificationTimeoutSeconds`), then stop calling tools for reactive wakeup (no sleep loops or `schedule`). Use `ask_question` for user choices. Reply in the user's language.

## 0. Startup

1. Run `orch config` (stop if Codex missing or fails).
2. Brief notice (no pause): Codex `model` & `reasoning` (+ source, default `~/.codex/config.toml`), sandbox/network, `MAX_WORKERS` (default 3), `disk:` leftover worktrees from `orch worktrees` (remove only with consent), and override instructions (`orch config set MODEL/EFFORT` or session flags).
3. Leading `--model` / `--effort` flags apply to every `orch run` and `orch resume` in this session.

## 1. Understand & 2. Plan (Thin)

- Read **only** top-level project instructions (`GEMINI.md`, `AGENTS.md`, `CLAUDE.md`) and repo layout.
  - Scoped/independent task → let the Codex worker inspect its files directly.
  - Complex/cross-module task → dispatch a read-only `research` subagent returning `<= 30 lines` (files, interfaces, split, risks).
- Split into independent tasks; define shared contracts first if coupled (in repo or `<state>/contract/`).
- **Requirement design (externalized)**: for tasks needing upfront design, delegate to a subagent restricted to writing ONLY `<state>/designs/<TASK_ID>.md` (zero repo edits) and returning a `<= 15 line` decision card (design path, 2–3 sentence summary, 1–3 `[Task ID]`-prefixed user questions with options + `(Recommended)`). Lead does not read the full design into context; after user decision, point the Codex prompt directly to `<state>/designs/<TASK_ID>.md` + the 2–3 line user choices.
- **Async decision routing & status board**: unrelated requirements progress independently without waiting on each other; surface ready decisions immediately (batching ready ones into one `[Task ID]`-tagged `ask_question` / list), support partial replies, and append a 1-line-per-task status board whenever multiple tracks are active.
- **Strict `MAX_WORKERS` cap**: never exceed via `--force` or config edits on your own. Run in waves; only ask via `ask_question` (waves [Recommended] / `ORCH_MAX_WORKERS=N` / `orch config set MAX_WORKERS N`) if waves don't fit.
- **Workspace**: sequential/single → `in-place` (default, clean tree required, runs alone); parallel → `orch run <TASK> --worktree`.
- **Prompts**: `orch new <TASK>`, fill all `{{PLACEHOLDER}}`s concisely (`orch` appends `.orchestra/worker-rules.md` and footer automatically; no secrets).

## 3. Launch & monitor

- `orch run <TASK>` (or `--worktree`); handle exit `3` (`MAX_WORKERS` → `orch wait`) and exit `4` (dirty tree → ask user: commit/stash, `--allow-dirty`, or `--worktree`). Briefly report what launched.
- Wait with `<orch> wait` (`WaitMsBeforeAsync: 500`). Rely on `orch status` and `orch report <TASK>` — **do NOT routinely pull `orch log`** unless diagnosing a stall or failure.
- **Stall check & recovery (`IDLE_TIMEOUT`, default `5m`)**: if `orch wait` reports `stalled`, run `orch log <TASK> -n 3` first. If running a legitimate slow build/test, extend with `orch wait <TASK> --idle-timeout 10m` (do not kill). If genuinely hung (interactive prompt, retry loop, dead wait), run `orch stop <TASK>` then `orch resume <TASK> --continue` (or targeted `--prompt`), max 2 auto-recoveries before stopping and escalating `[Task ID]` + last stderr to the user.
- Never edit a worker's active checkout while it runs. On `interrupted`, run `orch resume <TASK> --continue`. Cancel with `orch stop <TASK>`.

## 4. Review (Delegated)

- Read `orch report <TASK>`, then run only `git -C <ws> status --short` and `git -C <ws> diff --stat` to verify scope.
- **Non-trivial changes** (`> ~30 lines`, shared contracts, or critical paths): dispatch an independent read-only Reviewer (prefer Antigravity's `research` subagent for cross-vendor review) to inspect the full diff and check results, returning ONLY `VERDICT: PASS | NEEDS_FIX` + `<= 15` bullets (`file:line — issue — fix`). Forward findings via `orch resume <TASK> --prompt <file>` (max 2 rounds).
- **Trivial changes** (`<= ~30 lines` and checks pass): accept on `--stat` + report.

## 5. Integrate, validate & clean up

- Codex `.git` is read-only; lead commits after review (in-place: task files only; worktree: `git -C <wt> add -A && git -C <wt> commit -m "..."`, then `git merge --no-ff <branch>` after checking main `git status`). Push only if asked.
- **Repo-wide validation & integration fixes**: delegate to a worker (or redirect logs to a file and read only exit code + tail summary).
- **Cleanup**: run `orch worktrees` after merge and in final report; remove ONLY with user agreement via `orch cleanup <TASK> --delete-branch` or `orch cleanup --merged --delete-branch`.

## 6. Report & Safety

- Summarize implemented tasks, checks run & results, assumptions, gaps, and remaining worktrees (`orch worktrees`) with cleanup offer.
- Never overwrite user work, rewrite history, force-push, raise sandbox/network or exceed `MAX_WORKERS` silently, merge unreviewed/unvalidated code, or delete unmerged worktrees. Supervision belongs to `orch`.
