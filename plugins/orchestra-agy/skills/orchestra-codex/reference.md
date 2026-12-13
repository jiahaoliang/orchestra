# orchestra reference

## Commands

| Command | Purpose |
|---|---|
| `orch config` | Effective settings and their sources; first thing to run in a session |
| `orch config set KEY VALUE` / `unset KEY` / `get KEY` | Per-project override in `.orchestra/config.local` |
| `orch init` | Create `.orchestra/config` and `worker-rules.md` from templates (never overwrites) |
| `orch new TASK` | Create `<state>/prompts/TASK.md` from the worker template |
| `orch run TASK [--worktree\|--in-place] [--allow-dirty] [--prompt F] [--branch B] [--base REF] [--model M] [--effort E] [--foreground] [--force] [--new-session]` | Compose the prompt and start Codex detached, in the main checkout (default) or in a new worktree |
| `orch resume TASK (--prompt F \| --continue) [--model M] [--effort E] [--foreground]` | Follow-up turn in the worker's Codex session |
| `orch wait [TASK...] [--interval S] [--idle-timeout DUR]` | Exit when any listed worker (default: all running) stops running or has no output for `IDLE_TIMEOUT` (default `5m`) |
| `orch status [TASK...] [--all]` | State, exit code, elapsed time, branch, report status, actual model/effort |
| `orch log TASK [-n N]` | Last agent messages, commands and stderr of the current run |
| `orch report TASK` | The worker's final report |
| `orch stop TASK` | Terminate a worker (TERM, then KILL after 10 s) |
| `orch worktrees` | Worker worktrees with size, branch, merged, uncommitted files and state; lists the removable ones |
| `orch cleanup TASK [--delete-branch]` / `orch cleanup --merged [--delete-branch]` | Remove one worker worktree, or every merged and clean one; refuses uncommitted or unmerged work; logs are kept |

Exit codes: 2 usage or configuration error (including an in-place/parallel conflict), 3 MAX_WORKERS reached, 4 refused for safety (dirty main checkout for an in-place run, or cleanup of uncommitted/unmerged work); `run --foreground` and `resume --foreground` return Codex's exit code.

Worker states: `running`, `stalled` (alive but no output for `IDLE_TIMEOUT` in `orch status` / `orch wait`), `done` (exit 0), `failed`, `timeout` (exit 124), `stopped`, `interrupted` (process died without writing an exit code), `new`. A `done` worker can still report `BLOCKED` or `FAILED`; check the REPORT column.

## Settings

Sources, highest first: `run`/`resume` flags → `ORCH_<KEY>` environment variables → `.orchestra/config.local` → `.orchestra/config` → defaults. Both files use `KEY=VALUE` with whole-line `#` comments and are read from the main worktree.

| Key | Default | Meaning |
|---|---|---|
| `WORKSPACE` | `in-place` | `in-place`: workers run in the main checkout, one at a time, on a clean tree. `worktree`: every worker gets its own worktree. `--worktree` / `--in-place` override per run |
| `MODEL` | empty | Codex model; empty = follow the Codex config |
| `EFFORT` | empty | `model_reasoning_effort`; empty = follow the Codex config |
| `CLAUDE_MODEL` | `sonnet` | Model alias for the subagent workers of Claude Code `/orchestra:claude` (`sonnet`, `opus`, `haiku`, `fable`); `orch` itself does not use it |
| `CLAUDE_EFFORT` | `xhigh` | Effort for those subagent workers (`low`, `medium`, `high`, `xhigh`, `max`); not used by `orch` itself |
| `AGY_MODEL` | `inherit` | Model tier for Antigravity subagent workers of `/orchestra-agy` (`inherit`, `pro`, `flash`, `flash_lite`); `orch` itself does not use it |
| `SANDBOX` | `workspace-write` | `read-only`, `workspace-write` or `danger-full-access` |
| `NETWORK` | `false` | Network access in the workspace-write sandbox |
| `WRITABLE_DIRS` | empty | Extra writable roots, space-separated (`~` and repo-relative allowed) |
| `GIT_DIR_WRITABLE` | `false` | Add the repository's git directory to the writable roots |
| `CHECK_CMD` | empty | Command every worker must run and pass before finishing |
| `MAX_WORKERS` | `3` | Concurrent worker limit enforced by `orch run`; the orchestrator asks the user before exceeding it (see below) |
| `TIMEOUT` | `3h` | Per run, GNU `timeout` syntax; `0` = none |
| `IDLE_TIMEOUT` | `5m` | Wake/flag a running worker if no log/event output occurs for this long (`0` = off) |
| `BASE` | current branch | Base for new worker branches |
| `BRANCH_PREFIX` | `wt/` | Worker branch = prefix + lowercased task id |
| `STATE_DIR` | `<repo-parent>/<repo>-orch` | Prompts, contracts, logs |
| `WORKTREE_ROOT` | `<repo-parent>/<repo>-wt` | Worker worktrees |

### Model and reasoning effort

With `MODEL` / `EFFORT` empty, `orch` passes no `-m` / `model_reasoning_effort` to Codex, so Codex uses `$CODEX_HOME/config.toml` (default `~/.codex/config.toml`). `orch config` reads that file (its top level, or the `[profiles.<name>]` table selected by a top-level `profile`) only to display the value. After a worker starts, `orch status` shows the model and effort Codex actually recorded in its session rollout file (`$CODEX_HOME/sessions/**/rollout-*-<session>.jsonl`).

A resumed session uses the settings in effect at resume time, plus any `--model` / `--effort` flags given to `resume`.

### Raising the worker limit

`MAX_WORKERS` (default 3) is a cap the orchestrator does not exceed on its own. When a plan needs more concurrent workers, the orchestrator asks the user. If the user approves a higher number:

- for this session only: prefix every `orch run` with `ORCH_MAX_WORKERS=<n>`; `orch` then enforces the approved number instead of the default;
- as the project default: `orch config set MAX_WORKERS <n>` (stored in `.orchestra/config.local`).

`--force` removes the limit altogether; use it only when the user explicitly asks for no limit.

## In place or worktree

| | In place (default) | Worktree (`--worktree`) |
|---|---|---|
| Where | the main checkout, current branch | `<worktrees>/<TASK>` on branch `wt/<task>` |
| Disk | nothing extra; reuses build outputs and caches | a full checkout plus its own build outputs (a Rust `target/` is often several GB) |
| Concurrency | runs alone; requires a clean tree (`--allow-dirty` to override) | up to MAX_WORKERS in parallel; cannot start while an in-place worker runs |
| Integration | commit on the current branch | commit in the worktree, `git merge --no-ff` into the base |
| Cleanup | nothing to remove | `orch cleanup` after merging, with the user's agreement |

For in-place tasks, `meta` records the commit the run started from (`base=`), so `git diff <base>` shows everything since.

## Files

```
<repo>/.orchestra/config            shared project settings (commit it)
<repo>/.orchestra/config.local      personal overrides (usually git-ignored)
<repo>/.orchestra/worker-rules.md   appended to every worker prompt
<state>/prompts/<TASK>.md               task prompts written by the orchestrator
<state>/contract/                       shared contracts that are not part of the repo
<state>/designs/<TASK>.md              externalized requirement designs (lead reads only decision cards)
<state>/logs/<TASK>/
    meta            task, mode, branch, base, worktree, one-off model/effort, created_at
    prompt.md       composed prompt: task + project rules + standard worker footer
    events.jsonl    Codex JSON event stream          stderr.log   Codex stderr
    report.md       final report (latest run)        exit_code    written when the run ends
    session_id      Codex thread id                  pid, child.pid  supervisor and Codex pids
    runner.log      supervisor log                   current      directory of the latest run
    resumeN/        prompt.md, events.jsonl, stderr.log, report.md, meta of each resume
    prevN/          archived logs of an earlier session (run --new-session)
<worktrees>/<TASK>/                     a worktree task's checkout (not created in place)
```

## Operational notes

- The Codex sandbox keeps `.git` read-only even when the git directory is a writable root, so workers cannot commit. The orchestrator commits in the worktree after review.
- `orch` resolves relative `--prompt` paths against the caller's directory before switching to the worktree.
- Workers run under `setsid nohup`, but restarting the Antigravity (or Claude Code) session can still kill them. They then show as `interrupted`; `orch resume TASK --continue` picks up the partial work.
- Antigravity's terminal sandbox blocks network access and paths outside the workspace by default. Run `orch` commands that access `~/.codex`, sibling `<repo>-orch` / `<repo>-wt` directories, or launch `codex exec` (which calls the Codex API) with `BypassSandbox: true` if sandboxed execution blocks them; optionally configure `STATE_DIR` / `WORKTREE_ROOT` inside the repo if desired (and git-ignore them).
- Workers that install packages need `NETWORK=true`; toolchains that write outside the worktree (for example `~/.cargo`, `~/.npm`, `~/.cache`) need those paths in `WRITABLE_DIRS`. Codex fails such commands with permission or network errors, visible in `orch log`.
- On small machines several workers compiling or testing at once compete for CPU and memory. Lower `MAX_WORKERS` or tell workers to limit test parallelism.
- An interrupted build can leave corrupt artifacts (for example `Exec format error` from a half-written test binary). Clean that package and rebuild.

## Requirements

bash, git (with worktree support), Codex CLI (`codex exec --json`, `codex exec resume`); `setsid` and GNU `timeout` are optional (without them workers start with `nohup` only and `TIMEOUT` is not enforced). Tested with codex-cli 0.166.0 on Linux.
