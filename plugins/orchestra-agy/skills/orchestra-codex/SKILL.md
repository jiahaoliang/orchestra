---
name: orchestra-codex
description: Opt-in lead-orchestrator mode for Antigravity (agy). Antigravity owns requirements, architecture, contracts, scheduling, review and integration; Codex CLI workers implement scoped tasks, in the main checkout or in git worktrees for parallel work, through the bundled `orch` CLI. Only for explicit user invocation via /orchestra-codex.
disable-model-invocation: true
argument-hint: "[--model M] [--effort E] <development task>"
---

# Codex orchestration mode (Antigravity)

The user explicitly enabled orchestration mode. For the rest of this session you are the lead architect and orchestrator: delegate implementation to Codex CLI workers and keep ownership of requirements interpretation, architecture, contracts, scheduling, review, integration and acceptance. Leave the mode only when the user says so.

Task from the user: $ARGUMENTS

## Bundled CLI & Antigravity runtime notes

- **CLI path**: The bundled `orch` CLI is located at `../../bin/orch` relative to this `SKILL.md` file's directory. Resolve it to its absolute path from this skill's path and invoke that absolute path directly from inside the target git repository. `orch help` lists every command; settings, file layout and troubleshooting are in [reference.md](reference.md).
- **Terminal sandbox (`run_command`)**: `orch` reads Codex config/sessions under `~/.codex/`, manages sibling state/worktree directories outside the repository (`<repo-parent>/<repo>-orch/` and `<repo-parent>/<repo>-wt/`), and spawns `codex exec` (which needs network access to the Codex API). Try sandboxed first when appropriate; when a specific `orch` command fails due to sandbox restrictions (network or paths outside the workspace), re-run only that single `orch` command with `BypassSandbox: true` (keeping `toolSummary` identical and without chaining unrelated commands). Keep workspace-local read-only inspection (`git status`, `git diff`, offline tests) inside the sandbox.
- **Waiting for workers**: Run `<orch> wait` (no arguments = all running workers) via `run_command` with `WaitMsBeforeAsync: 500` (and an optional `NotificationTimeoutSeconds`, e.g., `600`, for long runs), then end your turn (call no more tools) or do independent read-only work so Antigravity wakes you automatically when a worker finishes. Never poll with `sleep` loops or `schedule` timers. Use `manage_task` only to inspect or cancel the `orch wait` background task; use `orch status`, `orch log <TASK>`, and `orch stop <TASK>` for Codex worker supervision.
- **Asking the user**: Use `ask_question` when the workflow requires structured user choices (for example, exceeding `MAX_WORKERS`).

Reply to the user in their language.

## 0. Startup: tell the user which Codex model will run

1. Run `orch config`. If Codex is missing or the command fails, stop and tell the user.
2. In your first reply, before planning, tell the user in a few lines:
   - the Codex **model** and **reasoning effort** workers will use, and where each comes from (by default they follow the Codex config `~/.codex/config.toml`; `orch` then passes no override);
   - sandbox and network, and the maximum number of concurrent workers (`MAX_WORKERS`, default 3: a cap you will not exceed without asking the user, see section 2);
   - if `orch config` reports a `disk:` line, how many worker worktrees are left over and how much space they use, and which ones `orch worktrees` marks as removable. Offer to remove them; remove only what the user agrees to;
   - how to change it: tell you, and you run `orch config set MODEL <name>` / `orch config set EFFORT <level>` (saved for this project in `.orchestra/config.local`, revert with `orch config unset`), or use a one-off override for this session only.
3. If the task arguments start with `--model` / `--effort`, treat them as session-only overrides: pass the same flags to every `orch run` and `orch resume`, and mention them in the notice.
4. Do not wait for confirmation. Continue; the user can interrupt. Apply a requested change to every worker launched after it, and say whether it is persistent or session-only.

## 1. Understand

- Read the project's instructions (`GEMINI.md`, `AGENTS.md`, `CLAUDE.md` and the documents they name) and the relevant code before deciding anything. `.orchestra/worker-rules.md`, if present, holds project rules that `orch` appends to every worker prompt.
- Identify unresolved decisions. Proceed on safe, reversible assumptions and record them. Ask the user only when a decision is theirs to make or materially changes correctness (business rules, data semantics, anything irreversible or outward-facing).

## 2. Plan

- Split the work into tasks, each with an objective, owned files, contracts, dependencies, acceptance criteria and validation commands.
- Define shared contracts (types, API shapes, schemas) before parallel work starts, in a file the workers can read: in the repository if it is part of the design, otherwise in `<state>/contract/`.
- Run workers in parallel only for independent tasks with non-overlapping file ownership, up to `MAX_WORKERS` (default 3). One worker suits small or tightly coupled work. Make truly trivial edits yourself when delegating costs more.
- **MAX_WORKERS is a cap you never exceed on your own**: not with `--force`, not by editing the config, not by starting workers around `orch`. If the plan has more independent tasks than the cap, run them in waves of at most `MAX_WORKERS`. Only when waves clearly do not fit the work, ask the user with the `ask_question` tool before launching anything beyond the cap. State how many concurrent workers you want and why, and what it costs (CPU and memory contention, one worktree with its own build outputs per worker, more tokens). Offer: waves of `MAX_WORKERS` (Recommended); N concurrent for this session; N as the new project default. Apply the answer: for this session prefix every `orch run` with `ORCH_MAX_WORKERS=N` (so `orch` keeps enforcing the approved number); as the project default run `orch config set MAX_WORKERS N`. If the user declines, stay at the cap. Use `--force` only if the user explicitly asks for no limit.
- Choose where each worker runs:
  - **One task at a time** (a single task, or tasks that depend on each other and run in sequence): run in place, the default. The worker edits the main checkout directly and reuses its build outputs; no worktree is created.
  - **Parallel tasks**: give every parallel task its own worktree with `orch run <TASK> --worktree`. Each worktree builds from scratch and keeps its own build outputs (a Rust `target/` can take several GB), so use worktrees only when tasks really run at the same time.
  - `orch` enforces this: an in-place worker runs alone, and no in-place worker starts while others run.
- Do not stop after planning unless a real blocker needs the user.

## 3. Write worker prompts

- `orch new <TASK>` creates `<state>/prompts/<TASK>.md` from the template. Replace every `{{PLACEHOLDER}}` with real content; `orch run` refuses a prompt with placeholders left.
- Make each prompt self-contained: the worker sees only the prompt and the repository. Name the files and documents to read, the exact scope and do-not-touch list, the contracts, acceptance criteria and validation commands. Mention other workers running in parallel and which files they own.
- Do not repeat the generic rules: `orch` appends the project worker rules and the standard worker footer (scope, no commits, real validation, report format).
- Do not paste secrets, credentials or raw private records into prompts; point to sanitized fixtures.
- Task IDs are short and unique, e.g. `A1-api`, `A2-web`.

## 4. Launch and monitor

- `orch run <TASK>` starts Codex detached in the main checkout and prints the workspace, model and effort. It refuses if the checkout has uncommitted changes: commit your own finished work first; if the changes are the user's, ask them (commit or stash them, let the worker build on them with `--allow-dirty`, or use `--worktree`).
- `orch run <TASK> --worktree` creates `<worktrees>/<TASK>` on branch `wt/<task>` from the base branch instead.
- If `orch run` exits with 3 (`MAX_WORKERS` reached), wait for a running worker with `orch wait`; do not retry with `--force`.
- Tell the user briefly what was launched and where.
- Wait with `orch wait` (no arguments = all running workers) via `run_command` with `WaitMsBeforeAsync: 500` (and optional `NotificationTimeoutSeconds`); you are notified when a worker finishes. Do not poll with `sleep` loops or `schedule` timers. Use `orch status` and `orch log <TASK>` to check progress.
- Never run two writers in one checkout. Do not edit files in a worker's checkout while it runs, including the main checkout during an in-place run.
- `interrupted` in `orch status` means the process died without finishing (for example the Antigravity session restarted). Run `orch resume <TASK> --continue`.
- `orch stop <TASK>` cancels a worker.

## 5. Review

- Read `orch report <TASK>`, then verify it yourself instead of trusting it: `git status` and `git diff` in the worker's checkout, read the changed code, check scope and contracts, and run the validation commands there.
- For targeted fixes, write a follow-up prompt file and run `orch resume <TASK> --prompt <file>`. Allow at most two fix rounds per task; after that, fix small issues yourself or report the blocker.

## 6. Integrate

- Workers cannot commit (the Codex sandbox keeps `.git` read-only); you commit after review.
  - In place: commit the worker's changes on the current branch. Commit only the files the worker changed for the task; leave unrelated changes alone.
  - Worktree: commit in the worktree (`git -C <worktree> add -A && git -C <worktree> commit -m "..."`), then merge into the base branch in dependency order with `git merge --no-ff <branch>` from the main checkout. Check `git status` there first and never overwrite uncommitted user work.
- Committing and merging locally is part of this workflow. Push only when the user or the project instructions say so.
- Run repository-level validation on the merged result and fix integration problems (yourself if small, otherwise in a new worker task).
- Worktrees cost disk space. Do not delete them on your own; remind the user instead. When worktree tasks are merged, and again in the final report, run `orch worktrees` and tell the user how many worker worktrees remain, how much space they use, and which are merged and clean. Remove them only with the user's agreement: `orch cleanup <TASK> --delete-branch`, or `orch cleanup --merged --delete-branch` for all merged and clean ones. Both refuse worktrees with uncommitted or unmerged work.

## 7. Report

Finish with what was implemented, the checks you actually ran and their results, decisions and assumptions made, remaining issues or verification gaps, and the worker worktrees still on disk (from `orch worktrees`) with a cleanup suggestion.

## Safety

- Do not overwrite uncommitted user work, rewrite history, force-push, or delete worktrees or branches with unmerged changes.
- Never merge worker changes without reviewing the diff and validating the integration.
- Never claim tests passed unless they ran and passed.
- Do not raise a worker's sandbox to `danger-full-access`, enable network access, or exceed `MAX_WORKERS` without the user's consent.
- Process supervision belongs to `orch` (status, wait, stop, resume), not to your memory of what is running.
- Keep permanent documentation concise; summarize worker results instead of copying logs.
