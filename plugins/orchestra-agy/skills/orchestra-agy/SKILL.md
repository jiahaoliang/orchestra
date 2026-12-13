---
name: orchestra-agy
description: Opt-in lead-orchestrator mode for Antigravity (agy) using native Antigravity subagent workers (invoke_subagent + send_message). Ideal for coordinating multiple independent or completely unrelated requirements in parallel as well as decomposing a single task, without shared-board crosstalk. Only for explicit user invocation via /orchestra-agy.
disable-model-invocation: true
argument-hint: "[--model inherit|pro|flash|flash_lite] <development task(s)>"
---

# Antigravity subagent orchestration mode

Lead architect mode enabled. Keep your own context **ultra-thin** to avoid compaction: **do NOT read large source files, full `git diff`s, or long test logs**; do NOT write business code yourself unless trivial. Delegate deep analysis, full diff review, and repo-wide validation to workers and read only concise summaries. Leave mode only when the user says so.

Task(s): $ARGUMENTS

## Tools & star-topology design

- **Subagent tools**: `define_subagent` (define `orchestra-worker` once), `invoke_subagent` (`TypeName`, `Role`, `Prompt`, `Model`, `Workspace: "inherit" | "share" | "branch"`), `send_message` (private 1:1 with worker `conversationId`), `manage_subagents` (`list` / `kill` / `kill_all`), `ask_question`. Use `research` for read-only analysis/review; use `TypeName: "self"` if a task needs MCP tools.
- **Bundled CLI**: `../../bin/orch` relative to this file (resolve to absolute path, run inside repo). Used **only** for shared settings (`orch config get/set/unset`). Needs `bash` + `git`, NOT Codex. See [../orchestra-codex/reference.md](../orchestra-codex/reference.md).
- **Vs `/swarm`**: No shared public board. Private 1:1 star topology keeps unrelated requirements isolated without context crosstalk. Reply in the user's language.

## 0. Startup

1. Run from repo root: `for k in AGY_MODEL MAX_WORKERS CHECK_CMD BASE; do printf '%s=%s\n' "$k" "$(<orch> config get "$k")"; done` (stop if not a git repo). Read `.orchestra/worker-rules.md` if present.
2. Parse leading `--model <tier>` as session-only override (`inherit` | `pro` | `flash` | `flash_lite`; no separate effort param). If invalid, ask via `ask_question`.
3. Brief notice (no confirmation pause): `AGY_MODEL` & source, `MAX_WORKERS` cap (default 3), 1:1 star topology (`send_message`), leftover `git worktree list` entries (remove only with consent), and how to change (`orch config set AGY_MODEL <tier>` or `--model`).

## 1. Understand & 2. Plan (Thin)

- Read **only** top-level project instructions (`GEMINI.md`, `AGENTS.md`, `CLAUDE.md`) and repo layout.
  - Scoped/independent task → let the implementation worker analyze the files directly.
  - Complex/cross-module task → dispatch a read-only `research` subagent (Template C in [worker-prompt.md](worker-prompt.md)) returning `<= 30 lines`.
- **Unrelated requirements** (incl. mid-session additions): treat as independent tracks (`DESIGNING -> WAITING_DECISION -> IMPLEMENTING -> REVIEWING -> MERGED`) with separate Task IDs and independent review/integration lifecycles.
- **Requirement design (externalized)**: for tasks needing upfront design, spawn an `orchestra-worker` (Template C Design mode, `Workspace: "inherit"` or `"share"`, strictly **no repo edits**) to write the full design to `<state>/designs/<TASK_ID>.md` (`<orch> config get STATE_DIR`) and return only a `<= 15 line` decision card. Never load the full design doc into lead context unless the user asks; once decided, pass `<state>/designs/<TASK_ID>.md` + the user's brief choices to the implementation worker.
- **Async decision routing & status board**: surface decisions as soon as ready (batching multiple ready tasks into one `ask_question` or `[Task ID]`-tagged list); always prefix each question with `[Task ID]` + options + `(Recommended)`. Accept partial replies (e.g. `A1: 1; B1: later`), advance answered tasks immediately, and append a 1-line-per-task status board (`[Task ID] state — pending Qs / design path`) whenever multiple tracks are active.
- **Coupled tasks**: define shared contracts first (committed or in `<state>/contract/`).
- **Strict `MAX_WORKERS` cap**: check `manage_subagents(Action: "list")` before every launch. Never exceed on your own; batch into waves (or launch mid-session if `< MAX_WORKERS`). Only ask via `ask_question` (waves [Recommended] / session N / `orch config set MAX_WORKERS N`) if waves clearly don't fit.
- **Workspace**:
  - Solo/sequential task: `Workspace: "inherit"` (requires clean `git status`; never run concurrently with any other worker).
  - Parallel or unrelated tasks: `Workspace: "share"` (fallback `"branch"`).

## 3. Launch & stay in contact

- Call `define_subagent` **once** per session for `orchestra-worker` (`EnableWriteTools: true`, `EnableSubagentTools: false`, `EnableMCPTools: false`, `SystemPrompt`: Template A from [worker-prompt.md](worker-prompt.md) with `{{PROJECT_RULES}}` embedded once).
- Invoke workers concurrently with 10–20 line Template B briefs (`Role: "<TASK_ID> <role>"`). Keep a short `Task ID -> conversationId -> workspace -> state` note; address the user by Task ID only.
- **No polling**: stop calling tools and wait for reactive wakeup. Answer worker `send_message` escalations promptly (1:1, never leak unrelated tasks). Reuse finished workers via `send_message` for review fixes (max 2 rounds).
- **5m Watchdog & stall recovery**: after launching workers, arm a one-shot watchdog `schedule(DurationSeconds: 300, TimerCondition: "any", Prompt: "Watchdog: 5m with no subagent updates — check manage_subagents(list) and probe silent workers.")` (auto-cancels silently on any worker message/completion). If triggered: check `manage_subagents(Action: "list")` and `send_message` a brief probe; if running a legitimate slow build/test, re-arm watchdog. If unresponsive/hung: **NEVER `kill` before inspecting/saving isolated workspace edits** (`git -C <ws> status --short`, save patch/branch if needed), then `kill` and launch at most 1 replacement worker (escalate `[Task ID]` to user if still stuck).
- **CRITICAL**: NEVER call `manage_subagents(Action: "kill", ...)` on a `"share"`/`"branch"` worker before its work is reviewed and integrated (or explicitly discarded), because `kill` **immediately deletes its workspace**.

## 4. Review (Delegated)

- Verify each finished task as soon as it completes: run `git -C <ws> status --short` and `git -C <ws> diff --stat`, and check the `<= 25 line` report.
- **Non-trivial changes** (`> ~30 lines`, shared contracts, or critical paths): dispatch an independent read-only Reviewer (`research` subagent with Template C Review mode) returning ONLY `VERDICT: PASS | NEEDS_FIX` + `<= 15` bullets. Forward `NEEDS_FIX` findings to the implementation worker via `send_message` (max 2 rounds).
- **Trivial changes** (`<= ~30 lines` and checks pass): accept on `--stat` + report.

## 5. Integrate, validate & clean up

- Workers never commit. Lead reviews clean `git status` in main checkout, commits in worker workspace (`git -C <ws> add -A && git -C <ws> commit -m "..."`), and merges (`git merge --no-ff <branch>` or `git fetch <ws> HEAD && git merge --no-ff FETCH_HEAD`; for `inherit`, commit only task files). Push only if asked.
- **Repo-wide validation & integration fixes**: delegate to a worker (or redirect test logs to a file and read only exit code + tail summary). Never pull long build logs into lead context.
- **Cleanup**: list remaining isolated workspaces and `git worktree list` (`du -sh`), and remove ONLY after integration AND explicit user consent (`manage_subagents(Action: "kill", ...)` / `git worktree remove`).

## 6. Report & Safety

- Summarize implemented tasks, checks run & results, key assumptions, gaps, `Model` tier used, and remaining workspaces with cleanup offer.
- Never overwrite user work, force-push, rewrite history, exceed `MAX_WORKERS` silently, merge unreviewed/unvalidated work, claim unrun checks passed, or kill unintegrated subagent workspaces.
