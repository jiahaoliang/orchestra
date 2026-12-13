---
name: claude
description: Opt-in lead-orchestrator mode with Claude subagent workers. Claude Code owns requirements, architecture, contracts, scheduling, review and integration; scoped implementation tasks go to subagents (default Sonnet at xhigh effort), in the main checkout or in git worktrees for parallel work, and the lead keeps talking to the workers while they run. Only for explicit user invocation.
disable-model-invocation: true
argument-hint: "[--model M] [--effort E] <development task>"
---

# Subagent orchestration mode

Lead architect mode enabled. Keep your own context **ultra-thin** to avoid compaction: **do NOT read large source files, full `git diff`s, or verbose logs**; do NOT write business code unless trivial. Delegate deep analysis, full diff review, and repo-wide validation to subagents and read only concise summaries. Leave mode only when the user says so.

Task from the user: $ARGUMENTS

Tools: `Agent` (start workers), `SendMessage` (1:1 steering & resume), `TaskStop`, `ListAgents` (load via `ToolSearch` `select:SendMessage,TaskStop` if needed), and `${CLAUDE_PLUGIN_ROOT}/bin/orch` (or `../../bin/orch` if unexpanded) **only** for `orch config get <KEY>` (no Codex needed; see [../codex/reference.md](../codex/reference.md)). Reply in the user's language.

## 0. Startup

1. Run inside repo: `for k in CLAUDE_MODEL CLAUDE_EFFORT MAX_WORKERS CHECK_CMD BASE; do printf '%s=%s\n' "$k" "$(orch config get "$k")"; done` (stop if not a git repo).
2. Strip leading `--model` / `--effort` flags as session overrides (`model`: `sonnet | opus | haiku | fable`; `effort`: `low | medium | high | xhigh | max`; ask if unsupported).
3. Brief notice (no pause): model & effort (+ source), `MAX_WORKERS` (default 3), live `SendMessage` contact, leftover `git worktree list` entries (under `<repo>/.claude/worktrees/agent-<id>`, remove only with consent), and override instructions (`orch config set CLAUDE_MODEL/CLAUDE_EFFORT` or session flags).

## 1. Understand & 2. Plan (Thin)

- Read **only** top-level project instructions (`CLAUDE.md`, `AGENTS.md`) and repo layout.
  - Scoped/independent task → let the implementation worker inspect its files directly.
  - Complex/cross-module task → dispatch a read-only Explore/subagent returning `<= 30 lines` (files, interfaces, split, risks).
- Split into independent tasks (or run unrelated requirements as independent pipelines); define shared contracts first if coupled (commit design contracts or place in `<state>/contract/`).
- **Requirement design (externalized)**: for tasks needing upfront design, dispatch a subagent (Design mode in [worker-prompt.md](worker-prompt.md), strictly **no repo edits**) to write the full design to `<state>/designs/<TASK_ID>.md` (`orch config get STATE_DIR`) and return only a `<= 15 line` decision card. Never load the full design doc into lead context unless the user asks; once decided, pass `<state>/designs/<TASK_ID>.md` + the user's brief choices to the implementation worker.
- **Async decision routing & status board**: unrelated requirements progress independently without waiting on each other; surface ready decisions immediately (batching ready ones into one `[Task ID]`-tagged `AskUserQuestion` / list), support partial replies, and append a 1-line-per-task status board whenever multiple tracks are active.
- **Strict `MAX_WORKERS` cap**: count live agents before every launch (`ListAgents`). Never exceed on your own; run in waves or ask via `AskUserQuestion` (waves [Recommended] / session N / `orch config set MAX_WORKERS N`).
- **Workspace**: solo/sequential → in-place (no `isolation`; check `git status --porcelain` clean ignoring `.claude/worktrees/`; never run concurrently with others); parallel → `isolation: "worktree"`.
- **Prompts**: fill [worker-prompt.md](worker-prompt.md) concisely (`{{PROJECT_RULES}}` tells worker to read `.orchestra/worker-rules.md` itself if present; no secrets).

## 3. Launch & stay in contact

- Spawn `Agent` (`subagent_type: "general-purpose"`, never `"fork"`, `run_in_background: true`, `model`, `effort`, and `isolation: "worktree"` for parallel tasks) together in one message. Keep a short `Task ID -> agentId -> workspace -> state` table; address the user by Task ID only.
- **No polling**: wait for notifications. Answer worker `SendMessage` questions promptly; steer running workers 1:1; resume finished workers via `SendMessage` for review fixes (max 2 rounds). Cancel with `TaskStop`. Never edit an active worker checkout.
- **Stall check & recovery**: if a worker is silent for >5m, check `ListAgents` and send a brief `SendMessage` probe; if genuinely hung, inspect/preserve any worktree changes before `TaskStop` and relaunch at most once (escalate `[Task ID]` to user if repeated).

## 4. Review (Delegated)

- Check the worker's `<= 25 line` report and run only `git -C <ws> status --short` + `git -C <ws> diff --stat` (for worktree workers, also check main checkout `git status --short` ignoring `.claude/worktrees/`).
- **Non-trivial changes** (`> ~30 lines`, shared contracts, or critical paths): dispatch an independent read-only Reviewer subagent (Template C in [worker-prompt.md](worker-prompt.md)) returning ONLY `VERDICT: PASS | NEEDS_FIX` + `<= 15` bullets. Forward `NEEDS_FIX` findings via `SendMessage` to the implementation worker (max 2 rounds).
- **Trivial changes** (`<= ~30 lines` and checks pass): accept on `--stat` + report.

## 5. Integrate, validate & clean up

- Workers never commit. Lead commits after review (in-place: task files only; worktree: `git -C <ws> add -A && git -C <ws> commit -m "..."`, then `git merge --no-ff <branch>` after checking main `git status`). Push only if asked.
- **Repo-wide validation & integration fixes**: delegate to a worker (or redirect logs to a file and read only exit code + tail summary).
- **Cleanup**: list remaining worktrees (`git worktree list`, `du -sh`) after merge and in final report; remove ONLY with user agreement (`git worktree remove <path>` + `git branch -d <branch>`; never `--force` / `-D`; suggest git-ignoring `.claude/worktrees/` if unignored).

## 6. Report & Safety

- Summarize implemented tasks, checks run & results, assumptions, gaps, worker model/effort, and remaining worktrees with cleanup offer.
- Subagents are not hard-sandboxed to a directory: verify scope via `--stat`/Reviewer. Never overwrite user work, rewrite history, force-push, exceed `MAX_WORKERS` silently, merge unreviewed/unvalidated work, or delete unmerged worktrees. Supervision belongs to harness/`ListAgents`.
