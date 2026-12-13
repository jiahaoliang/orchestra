# orchestra

[English](README.md) | [简体中文](README.zh-CN.md)

A plugin for an opt-in orchestration mode, supporting **Claude Code** (`plugins/orchestra/`) and **Antigravity (`agy`)** (`plugins/orchestra-agy/`). The orchestrator conducts: it interprets requirements, designs contracts, schedules work, reviews diffs and integrates. Workers play: they implement scoped tasks. The workers are **Codex CLI** processes (`/orchestra:codex` in Claude Code, `/orchestra-codex` in Antigravity), Claude **subagents** (`/orchestra:claude` in Claude Code), or Antigravity **subagents** (`/orchestra-agy` in Antigravity).

Nothing happens unless you ask for it. The skills are user-invoked only (`disable-model-invocation: true`), so the orchestrator never enters this mode on its own:

```
# Claude Code
/orchestra:codex <development task>
/orchestra:codex --model gpt-x --effort high <development task>

/orchestra:claude <development task>
/orchestra:claude --model opus --effort high <development task>

# Antigravity (agy)
/orchestra-codex <development task>
/orchestra-codex --model gpt-x --effort high <development task>

/orchestra-agy <development task(s)>
/orchestra-agy --model pro <development task(s)>
```

## Architecture

`orchestra` keeps the lead agent minimal as a single-entry **Router + Integrator**, so you can coordinate both a decomposed feature and multiple completely unrelated requirements without burning lead context:

- **Thin Orchestrator (anti-compaction)**: the lead never reads large source files, full diffs, or verbose test logs—deep codebase analysis, full diff review, and repo-wide validation are delegated to workers and independent read-only reviewers.
- **1:1 Star Topology (no shared board)**: unlike `/swarm` (which uses a public message board for one joint goal), subagent workers communicate 1:1 with the lead and never see unrelated tasks' prompts or context.
- **Externalized Designs + Async `[Task ID]` Routing**: upfront designs are written to `<state>/designs/<TASK>.md`; the lead receives only a `<= 15`-line decision card, aggregates `[Task ID]`-tagged choices for the user, and advances each track independently.
- **5m Stall Detection & Progressive Recovery**: `orch` checks log/event mtimes (`IDLE_TIMEOUT=5m`, zero polling) and `/orchestra-agy` arms a silent 5m one-shot watchdog; legitimate slow builds extend, while genuinely hung runs recover in-place via `orch stop` + `orch resume --continue` (or workspace preservation before subagent replacement).

```mermaid
flowchart TD
    User["User (Single Entry)"] <-->|"Requirements and [Task ID] Decisions"| Lead["Thin Orchestrator (Claude Code or Antigravity agy)"]
    Lead -->|"Analysis and Full Diff Review"| Review["Read-Only Analyst and Reviewer Subagents"]
    Review -->|"<= 30-line Analysis / PASS or NEEDS_FIX"| Lead
    Lead -->|"Design Mode (Zero Repo Edits)"| Design["Design Subagents -> state/designs/TASK.md"]
    Design -->|"<= 15-line Decision Card"| Lead
    Lead -->|"orch run / wait / resume / stop"| Codex["Codex CLI Workers (in-place or git worktree, IDLE_TIMEOUT=5m)"]
    Codex -->|"<= 25-line Report + Uncommitted Diff"| Lead
    Lead <-->|"1:1 send_message + 5m Watchdog"| Sub["Subagent Workers (Claude Agent or agy invoke_subagent)"]
    Sub -->|"<= 25-line Report + Uncommitted Diff"| Lead
    Lead -->|"Review --stat, Commit, git merge --no-ff"| Repo["Main Repository Branch"]
```

### Multi-requirement async pipeline

```mermaid
flowchart LR
    subgraph TrackA["Track A: Independent Requirement A"]
        A1["Design A -> designs/A.md"] --> A2["Decision Card A (<= 15 lines)"]
        A2 --> A3["User Picks [A] Option"]
        A3 --> A4["Isolated Worker A"]
        A4 --> A5["Read-Only Reviewer A"]
        A5 --> A6["Merge Track A"]
    end
    subgraph TrackB["Track B: Unrelated Requirement B"]
        B1["Design B -> designs/B.md"] --> B2["Decision Card B (<= 15 lines)"]
        B2 --> B3["User Picks [B] Option"]
        B3 --> B4["Isolated Worker B"]
        B4 --> B5["Read-Only Reviewer B"]
        B5 --> B6["Merge Track B"]
    end
```

## What you get

- **`codex` skill** (`/orchestra:codex` in Claude Code) & **`orchestra-codex` skill** (`/orchestra-codex` in Antigravity `agy`): the orchestrator playbook (understand → plan and define contracts → write worker prompts → launch and monitor → review → integrate → report), with safety rules learned in practice. Workers are Codex CLI processes.
- **`claude` skill** (`/orchestra:claude` in Claude Code): the same playbook with Claude subagents as workers (Agent tool, `isolation: "worktree"` for parallel tasks). Workers default to Sonnet at xhigh effort, and the lead stays in contact with them while they work.
- **`orchestra-agy` skill** (`/orchestra-agy` in Antigravity `agy`): the same playbook with native Antigravity subagents as workers (`invoke_subagent` with `Workspace: "inherit" | "share" | "branch"`, and private 1:1 `send_message` steering). Unlike `/swarm` (which uses a shared public message board for one joint goal), `/orchestra-agy` uses a star topology with no shared board—making it ideal for coordinating **multiple independent or completely unrelated requirements** concurrently as well as decomposing a single task.
- **`orch` CLI** (`bin/orch`, bash): process supervision that a prompt cannot provide. The orchestrator calls it by path; it is not put on your PATH. The `claude` and `orchestra-agy` skills use it only to read/update shared settings (`orch config get/set/unset`).
  - Composes each worker prompt: the task, then the project rules, then the standard worker rules and report format.
  - Detached launch, `wait` (with `--idle-timeout`, default `IDLE_TIMEOUT=5m` stall detection), `status`, `log`, `report`, `resume`, `--continue` after interruptions, `stop`.
  - Concurrency limit, timeout, disk usage of worktrees, and a `cleanup` that refuses uncommitted or unmerged work.
- **Thin-orchestrator design**: all four orchestrator skills keep the lead's context minimal to avoid compaction—the lead focuses on requirements, task decomposition, scheduling, and git integration, while delegating deep codebase analysis, full diff review (via independent read-only reviewers), and repo-wide validation to workers.
- **Templates**: worker task, standard worker footer (operating rules + concise completion report), continue prompt, project config.

## Codex or subagent workers

| | `/orchestra:codex` / `/orchestra-codex` | `/orchestra:claude` | `/orchestra-agy` |
|---|---|---|---|
| Orchestrator | Claude Code or Antigravity `agy` | Claude Code | Antigravity `agy` |
| Worker | Codex CLI process started by `orch` | Claude subagent (`Agent` tool) | Antigravity subagent (`invoke_subagent`) |
| Default model | follows `~/.codex/config.toml` | `sonnet` at `xhigh` effort (`CLAUDE_MODEL`, `CLAUDE_EFFORT`) | `inherit` (`AGY_MODEL`: `inherit` \| `pro` \| `flash` \| `flash_lite`) |
| Talking to a worker | follow-up prompts between runs (`orch resume`) | `SendMessage` at any time (1:1 steering & resume) | `send_message` at any time (1:1 star topology, no shared board) |
| Parallel isolation | `orch run --worktree` | Agent `isolation: "worktree"` | `Workspace: "share"` (or `"branch"`) |
| Commits | impossible (sandbox keeps `.git` read-only) | forbidden by the worker rules, checked through the diff | forbidden by the worker rules, checked through the diff |
| Supervision | `orch status/wait/stop/resume`, timeout, `IDLE_TIMEOUT=5m` | harness notifications, `ListAgents`, `TaskStop`, 5m check | reactive wakeup, `manage_subagents`, 5m one-shot watchdog |
| Cleanup | `orch worktrees`, `orch cleanup` | `git worktree list`, `git worktree remove` | `manage_subagents` `kill` (only after integration & user consent) |

Both modes follow the same rules for concurrency: at most `MAX_WORKERS` (default 3) workers run at once, and the lead never exceeds it on its own. If a plan needs more, the lead asks you, and applies your answer for the session (`ORCH_MAX_WORKERS=<n>`) or as the project default (`orch config set MAX_WORKERS <n>`).

## Where workers run

- **One task at a time** (the default, `WORKSPACE=in-place`): the worker edits the main checkout directly, reusing its build outputs and caches. No worktree is created. The checkout must be clean when the worker starts, and nothing else runs meanwhile.
- **Parallel tasks**: `orch run <TASK> --worktree` gives each task its own git worktree and branch. Every worktree keeps its own build outputs (a Rust `target/` is often several GB), so worktrees are used only for tasks that really run at the same time.

Worktrees are never deleted behind your back. Claude reports them, with their sizes, at the start of a session and in its final report, and removes them only when you agree. Two commands help: `orch worktrees` lists them with size and merge state, and `orch cleanup --merged --delete-branch` removes those that are merged and clean.

## Antigravity subagent model (`/orchestra-agy`)

`/orchestra-agy` workers use `AGY_MODEL` (default `inherit`, meaning the orchestrator's model). Accepted values are the tiers `invoke_subagent` takes: `inherit`, `pro`, `flash`, `flash_lite`. To change it:

- per project: `orch config set AGY_MODEL <tier>` (written to `.orchestra/config.local`; `orch config unset AGY_MODEL` reverts), or just tell Antigravity;
- for one session: `/orchestra-agy --model <tier> ...`.

## Subagent model and effort (`/orchestra:claude`)

`/orchestra:claude` workers use `CLAUDE_MODEL` (default `sonnet`) and `CLAUDE_EFFORT` (default `xhigh`). Accepted values are the ones the Agent tool takes: model `sonnet`, `opus`, `haiku`, `fable`; effort `low`, `medium`, `high`, `xhigh`, `max`. At the start of every session Claude tells you what the workers will use. To change them:

- per project: `orch config set CLAUDE_MODEL <alias>` / `orch config set CLAUDE_EFFORT <level>` (written to `.orchestra/config.local`; `orch config unset CLAUDE_MODEL` reverts), or just tell Claude;
- for one session: `/orchestra:claude --model <alias> --effort <level> ...`.

## Codex model and reasoning effort

By default workers **follow your Codex config** (`~/.codex/config.toml`, `model` and `model_reasoning_effort`); `orch` passes no override. At the start of every orchestration session, Claude runs `orch config` and tells you which model and effort workers will use and where they come from. To change them:

- per project: `orch config set MODEL <name>` / `orch config set EFFORT <level>` (written to `.orchestra/config.local`; `orch config unset MODEL` reverts), or just tell Claude;
- for one session: `/orchestra:codex --model <name> --effort <level> ...` (or `/orchestra-codex --model <name> --effort <level> ...` in Antigravity);
- for one worker: `orch run|resume <TASK> --model <name> --effort <level>`.

`orch status` shows the model and effort each worker actually ran with, read from the Codex session file.

## Install

### Claude Code

```bash
claude plugin marketplace add jiahaoliang/orchestra
claude plugin install orchestra@orchestra
```

To install from a local checkout instead, use `claude plugin marketplace add /path/to/orchestra`.

Restart Claude Code (or run `/reload-plugins`) to load it. The installed copy is a snapshot: after changing the source, commit, then run `claude plugin marketplace update orchestra && claude plugin update orchestra@orchestra`.

### Antigravity (`agy`)

```bash
agy plugin validate --strict /path/to/orchestra/plugins/orchestra-agy
agy plugin install /path/to/orchestra/plugins/orchestra-agy
```

Or install directly from the GitHub subfolder:

```bash
agy plugin install https://github.com/jiahaoliang/orchestra/tree/main/plugins/orchestra-agy
```

Invoke with `/orchestra-codex <development task>` (Codex workers) or `/orchestra-agy <development task(s)>` (Antigravity subagent workers) in `agy`. Note: for `/orchestra-codex`, Antigravity's terminal sandbox blocks network access and paths outside the workspace by default, so `orch` commands that access `~/.codex`, sibling `<repo>-orch` / `<repo>-wt` directories, or launch `codex exec` (Codex API) may require approving `BypassSandbox: true` in `run_command` (or configuring `STATE_DIR` / `WORKTREE_ROOT` inside the repository). `/orchestra-agy` needs no Codex CLI.

Requirements: bash and git. `/orchestra:codex` and `/orchestra-codex` also need a Codex CLI with `codex exec --json` and `codex exec resume` (tested with codex-cli 0.166.0 on Linux; `setsid` and GNU `timeout` are optional). `/orchestra:claude` and `/orchestra-agy` need no Codex.

## Project setup (optional)

Defaults work without any setup. To tune a project, run `orch init` in it, which creates:

- `.orchestra/config`: workspace mode, sandbox, network, extra writable directories (toolchain caches), the check command every worker must pass, concurrency, timeout, base branch, locations. Commit it.
- `.orchestra/worker-rules.md`: project rules appended to every worker prompt (documents to read, domain invariants, off-limits paths). Commit it.

Personal overrides such as the model go in `.orchestra/config.local`, which is usually git-ignored.

Worker prompts and logs live outside the repository in `<repo-parent>/<repo>-orch/`, and worktrees in `<repo-parent>/<repo>-wt/`. Both locations are configurable.

Run `orch help` for the full command list. Settings, file layout and troubleshooting are documented in [skills/codex/reference.md](plugins/orchestra/skills/codex/reference.md) (and [skills/orchestra-codex/reference.md](plugins/orchestra-agy/skills/orchestra-codex/reference.md) for Antigravity); the subagent worker prompt templates are [skills/claude/worker-prompt.md](plugins/orchestra/skills/claude/worker-prompt.md) and [skills/orchestra-agy/worker-prompt.md](plugins/orchestra-agy/skills/orchestra-agy/worker-prompt.md).

## Development

Edit the single-source files under `shared/` (`shared/bin/orch` and `shared/templates/`), then sync them into both self-contained plugin directories before committing:

```bash
bash scripts/sync.sh              # sync shared/bin/orch and shared/templates/ into plugins/
bash scripts/sync.sh --check      # verify plugins/ match shared/
bash tests/run.sh                 # orch tests against a fake Codex CLI in throwaway repos
claude plugin validate .
agy plugin validate --strict plugins/orchestra-agy
```

An experimental zero-dependency Node.js port is also staged at [shared/bin/orch.mjs](shared/bin/orch.mjs) (inactive by default; plugins continue using the Bash `orch` CLI):

```bash
ORCH_TEST_BIN=shared/bin/orch.mjs bash tests/run.sh
```
