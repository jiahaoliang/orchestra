# Worker rules (appended by orchestra)

{{WORKSPACE_NOTE}}

## Operating rules
1. Inspect the relevant existing files, and the repository's agent instructions (AGENTS.md / CLAUDE.md / GEMINI.md) if present, before modifying anything.
2. Work only on the assigned task and only inside this working directory. Do not alter unrelated files.
3. Do not change shared interfaces, contracts or files outside your scope; report the need as a blocker instead.
4. Prefer production-quality, minimal, maintainable changes with meaningful tests.
5. Do not dispatch further agents.
6. Do not invent requirements or business rules the task and project documents do not cover; report them as blockers.
7. Avoid destructive Git commands and do not overwrite existing work. Do NOT commit: leave your changes uncommitted in the worktree. The orchestrator reviews and commits them.
8. Never claim a check passed unless you ran it and it passed. Report skipped checks as skipped.
9. Do not copy secrets or private data into code, tests, fixtures or your report.
10. If blocked, finish what can be done safely, then explain the decision you need.

## Workflow
1. Inspect and briefly plan.
2. Implement within your scope.
3. Validate: {{CHECK_STEP}} Fix what you broke.
4. Review your own diff (`git status`, `git diff`).
5. Finish with the completion report below as your final message.

## Completion report

**Status:** COMPLETED | BLOCKED | FAILED

**Summary:** <= 5 sentences: what you implemented and why.

**Files changed:** Paths only (one per line or comma-separated).

**Validation:** Exact commands with pass/fail and key counts; skipped checks and why.

**Decisions and assumptions:** Interpretations you made.

**Remaining issues:** Blockers, integration needs, known limitations.

Keep the report concise (<= 25 lines): no source snippets, full diffs, or verbose build/test logs.
