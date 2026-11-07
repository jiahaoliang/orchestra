# orchestra

A Claude Code plugin for an opt-in orchestration mode. **Claude Code** conducts: it interprets requirements, designs contracts, schedules work, reviews diffs and integrates. **Codex CLI** workers play: they implement scoped tasks.

Nothing happens unless you ask for it. The plugin's skill is user-invoked only (`disable-model-invocation: true`), so Claude never enters this mode on its own:

```
/orchestra:codex <development task>
/orchestra:codex --model gpt-x --effort high <development task>
```

## What you get

- **`codex` skill** (`/orchestra:codex`): the orchestrator playbook (understand → plan and define contracts → write worker prompts → launch and monitor → review → integrate → report), with safety rules learned in practice.
- **`orch` CLI** (`plugins/orchestra/bin/orch`, bash): process supervision that a prompt cannot provide. Claude calls it by path; it is not put on your PATH.
  - Composes each worker prompt: the task, then the project rules, then the standard worker rules and report format.
  - Detached launch, `wait`, `status`, `log`, `report`, `resume`, `--continue` after interruptions, `stop`.
  - Concurrency limit, timeout, disk usage of worktrees, and a `cleanup` that refuses uncommitted or unmerged work.
- **Templates**: worker task, standard worker footer (operating rules + completion report), continue prompt, project config.

## Where workers run

- **One task at a time** (the default, `WORKSPACE=in-place`): the worker edits the main checkout directly, reusing its build outputs and caches. No worktree is created. The checkout must be clean when the worker starts, and nothing else runs meanwhile.
- **Parallel tasks**: `orch run <TASK> --worktree` gives each task its own git worktree and branch. Every worktree keeps its own build outputs (a Rust `target/` is often several GB), so worktrees are used only for tasks that really run at the same time.

Worktrees are never deleted behind your back. Claude reports them, with their sizes, at the start of a session and in its final report, and removes them only when you agree. Two commands help: `orch worktrees` lists them with size and merge state, and `orch cleanup --merged --delete-branch` removes those that are merged and clean.

## Codex model and reasoning effort

By default workers **follow your Codex config** (`~/.codex/config.toml`, `model` and `model_reasoning_effort`); `orch` passes no override. At the start of every orchestration session, Claude runs `orch config` and tells you which model and effort workers will use and where they come from. To change them:

- per project: `orch config set MODEL <name>` / `orch config set EFFORT <level>` (written to `.orchestra/config.local`; `orch config unset MODEL` reverts), or just tell Claude;
- for one session: `/orchestra:codex --model <name> --effort <level> ...`;
- for one worker: `orch run|resume <TASK> --model <name> --effort <level>`.

`orch status` shows the model and effort each worker actually ran with, read from the Codex session file.

## Install

```bash
claude plugin marketplace add jiahaoliang/orchestra
claude plugin install orchestra@orchestra
```

To install from a local checkout instead, use `claude plugin marketplace add /path/to/orchestra`.

Restart Claude Code (or run `/reload-plugins`) to load it. The installed copy is a snapshot: after changing the source, commit, then run `claude plugin marketplace update orchestra && claude plugin update orchestra@orchestra`.

Requirements: bash, git, and a Codex CLI with `codex exec --json` and `codex exec resume`. Tested with codex-cli 0.166.0 on Linux. `setsid` and GNU `timeout` are optional.

## Project setup (optional)

Defaults work without any setup. To tune a project, run `orch init` in it, which creates:

- `.orchestra/config`: workspace mode, sandbox, network, extra writable directories (toolchain caches), the check command every worker must pass, concurrency, timeout, base branch, locations. Commit it.
- `.orchestra/worker-rules.md`: project rules appended to every worker prompt (documents to read, domain invariants, off-limits paths). Commit it.

Personal overrides such as the model go in `.orchestra/config.local`, which is usually git-ignored.

Worker prompts and logs live outside the repository in `<repo-parent>/<repo>-orch/`, and worktrees in `<repo-parent>/<repo>-wt/`. Both locations are configurable.

Run `orch help` for the full command list. Settings, file layout and troubleshooting are documented in [skills/codex/reference.md](plugins/orchestra/skills/codex/reference.md).

## Development

```bash
bash tests/run.sh      # orch tests against a fake Codex CLI in throwaway repos
claude plugin validate .
```
