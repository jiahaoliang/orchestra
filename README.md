# orchestra

A plugin for an opt-in orchestration mode, supporting **Claude Code** (`plugins/orchestra/`) and **Antigravity (`agy`)** (`plugins/orchestra-agy/`). The orchestrator conducts: it interprets requirements, designs contracts, schedules work, reviews diffs and integrates. Workers play: they implement scoped tasks. The workers are either **Codex CLI** processes (`/orchestra:codex` in Claude Code, `/orchestra-codex` in Antigravity) or Claude **subagents** (`/orchestra:claude` in Claude Code).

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
```

## What you get

- **`codex` skill** (`/orchestra:codex` in Claude Code) & **`orchestra-codex` skill** (`/orchestra-codex` in Antigravity `agy`): the orchestrator playbook (understand → plan and define contracts → write worker prompts → launch and monitor → review → integrate → report), with safety rules learned in practice. Workers are Codex CLI processes.
- **`claude` skill** (`/orchestra:claude` in Claude Code): the same playbook with Claude subagents as workers (Agent tool, `isolation: "worktree"` for parallel tasks). Workers default to Sonnet at xhigh effort, and the lead stays in contact with them while they work.
- **`orch` CLI** (`bin/orch`, bash): process supervision that a prompt cannot provide. The orchestrator calls it by path; it is not put on your PATH. The `claude` skill uses it only to read the shared settings (`orch config get`).
  - Composes each worker prompt: the task, then the project rules, then the standard worker rules and report format.
  - Detached launch, `wait`, `status`, `log`, `report`, `resume`, `--continue` after interruptions, `stop`.
  - Concurrency limit, timeout, disk usage of worktrees, and a `cleanup` that refuses uncommitted or unmerged work.
- **Templates**: worker task, standard worker footer (operating rules + completion report), continue prompt, project config.

## Codex or subagent workers

| | `/orchestra:codex` / `/orchestra-codex` | `/orchestra:claude` |
|---|---|---|
| Orchestrator | Claude Code (`/orchestra:codex`) or Antigravity `agy` (`/orchestra-codex`) | Claude Code |
| Worker | Codex CLI process started by `orch` | Claude subagent started with the Agent tool |
| Default model | follows `~/.codex/config.toml` | `sonnet` at `xhigh` effort (`CLAUDE_MODEL`, `CLAUDE_EFFORT`) |
| Talking to a worker | follow-up prompts between runs (`orch resume`) | `SendMessage` at any time: workers ask the lead questions, the lead steers them, a finished worker resumes with its context |
| Parallel worktrees | `orch run --worktree` | Agent `isolation: "worktree"` |
| Commits | impossible (sandbox keeps `.git` read-only) | forbidden by the worker rules, checked through the diff |
| Supervision | `orch status/wait/stop/resume`, timeout | harness notifications, `ListAgents`, `TaskStop` |
| Worktree cleanup | `orch worktrees`, `orch cleanup` | `git worktree list`, `git worktree remove` |

Both modes follow the same rules for concurrency: at most `MAX_WORKERS` (default 3) workers run at once, and the lead never exceeds it on its own. If a plan needs more, the lead asks you, and applies your answer for the session (`ORCH_MAX_WORKERS=<n>`) or as the project default (`orch config set MAX_WORKERS <n>`).

## Where workers run

- **One task at a time** (the default, `WORKSPACE=in-place`): the worker edits the main checkout directly, reusing its build outputs and caches. No worktree is created. The checkout must be clean when the worker starts, and nothing else runs meanwhile.
- **Parallel tasks**: `orch run <TASK> --worktree` gives each task its own git worktree and branch. Every worktree keeps its own build outputs (a Rust `target/` is often several GB), so worktrees are used only for tasks that really run at the same time.

Worktrees are never deleted behind your back. Claude reports them, with their sizes, at the start of a session and in its final report, and removes them only when you agree. Two commands help: `orch worktrees` lists them with size and merge state, and `orch cleanup --merged --delete-branch` removes those that are merged and clean.

## Subagent model and effort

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

Invoke with `/orchestra-codex <development task>` in `agy`. Note: Antigravity's terminal sandbox blocks network access and paths outside the workspace by default, so `orch` commands that access `~/.codex`, sibling `<repo>-orch` / `<repo>-wt` directories, or launch `codex exec` (Codex API) may require approving `BypassSandbox: true` in `run_command` (or configuring `STATE_DIR` / `WORKTREE_ROOT` inside the repository).

Requirements: bash and git. `/orchestra:codex` and `/orchestra-codex` also need a Codex CLI with `codex exec --json` and `codex exec resume` (tested with codex-cli 0.166.0 on Linux; `setsid` and GNU `timeout` are optional). `/orchestra:claude` needs no Codex.

## Project setup (optional)

Defaults work without any setup. To tune a project, run `orch init` in it, which creates:

- `.orchestra/config`: workspace mode, sandbox, network, extra writable directories (toolchain caches), the check command every worker must pass, concurrency, timeout, base branch, locations. Commit it.
- `.orchestra/worker-rules.md`: project rules appended to every worker prompt (documents to read, domain invariants, off-limits paths). Commit it.

Personal overrides such as the model go in `.orchestra/config.local`, which is usually git-ignored.

Worker prompts and logs live outside the repository in `<repo-parent>/<repo>-orch/`, and worktrees in `<repo-parent>/<repo>-wt/`. Both locations are configurable.

Run `orch help` for the full command list. Settings, file layout and troubleshooting are documented in [skills/codex/reference.md](plugins/orchestra/skills/codex/reference.md) (and [skills/orchestra-codex/reference.md](plugins/orchestra-agy/skills/orchestra-codex/reference.md) for Antigravity); the subagent worker prompt template is [skills/claude/worker-prompt.md](plugins/orchestra/skills/claude/worker-prompt.md).

## Development

```bash
bash tests/run.sh      # orch tests against a fake Codex CLI in throwaway repos
claude plugin validate .
agy plugin validate --strict plugins/orchestra-agy
```
