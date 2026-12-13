#!/usr/bin/env bash
# Tests for bin/orch using a fake Codex CLI in throwaway git repositories.
# usage: bash tests/run.sh
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
BASH_ORCH=$HERE/../plugins/orchestra/bin/orch
ORCH=${ORCH_TEST_BIN:-$BASH_ORCH}
TMP=$(mktemp -d)
trap 'pkill -f "$TMP" 2>/dev/null; rm -rf "$TMP"' EXIT

export ORCH_CODEX_BIN=$HERE/fake-codex
export CODEX_HOME=$TMP/codex-home
export FAKE_CODEX_LOG=$TMP/codex-args.log
mkdir -p "$CODEX_HOME"
unset ORCH_MODEL ORCH_EFFORT ORCH_REPO

PASS=0 FAIL=0
ok() { PASS=$((PASS + 1)); echo "ok   - $1"; }
bad() { FAIL=$((FAIL + 1)); echo "FAIL - $1"; [ -n "${2:-}" ] && printf '%s\n' "$2" | sed 's/^/       /'; }
check() { if eval "$2"; then ok "$1"; else bad "$1" "${3:-}"; fi; }
contains() { case "$1" in *"$2"*) return 0 ;; esac; return 1; }
last_args() { awk 'BEGIN{RS="----\n"} {r=$0} END{printf "%s", r}' "$FAKE_CODEX_LOG"; }
wait_state() { # task state
  local i
  for i in $(seq 1 50); do [ "$(task_state_of "$1")" = "$2" ] && return 0; sleep 0.2; done
  return 1
}
task_state_of() { "$ORCH" status "$1" --all | awk -v t="$1" '$1==t {print $2}'; }

new_repo() { # name -> path
  local r=$TMP/$1
  mkdir -p "$r"
  git -C "$r" init -q -b main
  git -C "$r" config user.email t@example.com
  git -C "$r" config user.name tester
  echo hello >"$r/README"
  git -C "$r" add README && git -C "$r" commit -q -m init
  echo "$r"
}
write_prompt() { # file
  mkdir -p "$(dirname "$1")"
  printf '# Task\n\nDo the thing. Vue syntax {{ value }} is fine.\n' >"$1"
}

# ------------------------------------------------------------ config
R=$(new_repo proj)
cd "$R"

out=$("$ORCH" config 2>&1)
check "config: no Codex config -> built-in default" 'contains "$out" "(Codex built-in default)"' "$out"
check "config: default state dir is a sibling" 'contains "$out" "$TMP/proj-orch"' "$out"

printf 'model = "gpt-test"\nmodel_reasoning_effort = "high" # comment\n[profiles.fast]\nmodel = "gpt-fast"\n' >"$CODEX_HOME/config.toml"
out=$("$ORCH" config 2>&1)
check "config: follows Codex config model" 'contains "$out" "gpt-test" && contains "$out" "follows Codex config"' "$out"
check "config: follows Codex config effort (inline comment stripped)" 'echo "$out" | grep -q -E "^reasoning: +high +\["' "$out"

printf 'profile = "fast"\nmodel = "gpt-test"\n[profiles.fast]\nmodel = "gpt-fast"\n' >"$CODEX_HOME/config.toml"
out=$("$ORCH" config 2>&1)
check "config: active legacy profile wins" 'contains "$out" "gpt-fast"' "$out"
printf 'model = "gpt-test"\nmodel_reasoning_effort = "high"\nmodel_provider = "x"\n' >"$CODEX_HOME/config.toml"

mkdir -p .orchestra
printf '# shared\nMODEL=proj-model\nNETWORK=true\nWRITABLE_DIRS=~/.cache sub/dir\nGIT_DIR_WRITABLE=true\nCHECK_CMD="make check && echo done"\nMAX_WORKERS=1\n' >.orchestra/config
out=$("$ORCH" config 2>&1)
check "config: project config overrides model" 'contains "$out" "proj-model" && contains "$out" ".orchestra/config"' "$out"
check "config: writable roots expanded" 'contains "$out" "$HOME/.cache $R/sub/dir $R/.git"' "$out"

"$ORCH" config set model local-model >/dev/null
check "config set: writes config.local" 'grep -q "^MODEL=local-model$" .orchestra/config.local'
check "config get: config.local wins" '[ "$("$ORCH" config get MODEL)" = local-model ]'
check "config get: env wins" '[ "$(ORCH_MODEL=env-model "$ORCH" config get MODEL)" = env-model ]'
"$ORCH" config unset MODEL >/dev/null
check "config unset: back to project value" '[ "$("$ORCH" config get MODEL)" = proj-model ]'

# subagent worker settings (read by the /orchestra:claude skill)
check "config: subagent worker defaults are sonnet / xhigh" '[ "$("$ORCH" config get CLAUDE_MODEL)" = sonnet ] && [ "$("$ORCH" config get CLAUDE_EFFORT)" = xhigh ]'
out=$("$ORCH" config 2>&1)
check "config: shows subagent model and effort" 'echo "$out" | grep -q -E "^subagent model: +sonnet" && echo "$out" | grep -q -E "^subagent effort: +xhigh"' "$out"
"$ORCH" config set claude_effort high >/dev/null
check "config set: CLAUDE_EFFORT persisted and read back" '[ "$("$ORCH" config get CLAUDE_EFFORT)" = high ] && grep -q "^CLAUDE_EFFORT=high$" .orchestra/config.local'
"$ORCH" config unset CLAUDE_EFFORT >/dev/null
check "config unset: CLAUDE_EFFORT back to default" '[ "$("$ORCH" config get CLAUDE_EFFORT)" = xhigh ]'
out=$(ORCH_CODEX_BIN=/nonexistent/codex "$ORCH" config get CLAUDE_MODEL 2>&1); rc=$?
check "config get: works without Codex installed" '[ $rc -eq 0 ] && [ "$out" = sonnet ]' "$out"
check "config get: ORCH_MAX_WORKERS env raises the limit" '[ "$(ORCH_MAX_WORKERS=5 "$ORCH" config get MAX_WORKERS)" = 5 ]'

# Antigravity subagent worker settings (read by the /orchestra-agy skill)
check "config: agy worker default is inherit" '[ "$("$ORCH" config get AGY_MODEL)" = inherit ]'
out=$("$ORCH" config 2>&1)
check "config: shows agy model" 'echo "$out" | grep -q -E "^agy model: +inherit"' "$out"
"$ORCH" config set agy_model pro >/dev/null
check "config set: AGY_MODEL persisted and read back" '[ "$("$ORCH" config get AGY_MODEL)" = pro ] && grep -q "^AGY_MODEL=pro$" .orchestra/config.local'
"$ORCH" config unset AGY_MODEL >/dev/null
check "config unset: AGY_MODEL back to default" '[ "$("$ORCH" config get AGY_MODEL)" = inherit ]'
out=$(ORCH_CODEX_BIN=/nonexistent/codex "$ORCH" config get AGY_MODEL 2>&1); rc=$?
check "config get: AGY_MODEL works without Codex installed" '[ $rc -eq 0 ] && [ "$out" = inherit ]' "$out"

# IDLE_TIMEOUT settings
check "config: IDLE_TIMEOUT defaults to 5m" '[ "$("$ORCH" config get IDLE_TIMEOUT)" = 5m ]'
out=$("$ORCH" config 2>&1)
check "config: shows idle timeout" 'contains "$out" "idle: 5m"' "$out"
out=$(ORCH_IDLE_TIMEOUT=bogus "$ORCH" config 2>&1); rc=$?
check "config: invalid IDLE_TIMEOUT rejected" '[ $rc -eq 2 ] && contains "$out" "IDLE_TIMEOUT"' "$out"

printf 'BOGUS=1\n' >"$TMP/bad.conf"
cp .orchestra/config "$TMP/good.conf"
cp "$TMP/bad.conf" .orchestra/config.local
out=$("$ORCH" config 2>&1); rc=$?
check "config: unknown key rejected" '[ $rc -eq 2 ] && contains "$out" "unknown key"' "$out"
rm .orchestra/config.local

# ------------------------------------------------------------ run (foreground)
out=$("$ORCH" run ../evil 2>&1); rc=$?
check "run: invalid task id rejected" '[ $rc -eq 2 ]' "$out"

out=$("$ORCH" run t1 2>&1); rc=$?
check "run: missing prompt rejected" '[ $rc -eq 2 ] && contains "$out" "orch new t1"' "$out"

p=$("$ORCH" new t1)
check "new: prompt created in state dir" '[ "$p" = "$TMP/proj-orch/prompts/t1.md" ] && grep -q "t1" "$p"'
out=$("$ORCH" run t1 2>&1); rc=$?
check "run: unfilled placeholders rejected" '[ $rc -eq 2 ] && contains "$out" "{{OBJECTIVE}}"' "$out"

write_prompt "$p"
printf '# Project rules\nNever touch data/.\n' >.orchestra/worker-rules.md
out=$("$ORCH" run t1 --worktree --foreground 2>&1); rc=$?
check "run: foreground succeeds" '[ $rc -eq 0 ] && contains "$out" "t1 finished: done exit=0"' "$out"
check "run: worktree and branch created" '[ -d "$TMP/proj-wt/t1" ] && git -C "$R" show-ref -q refs/heads/wt/t1'
args=$(last_args)
check "run: project model passed with -m" 'contains "$args" "$(printf -- "-m\nproj-model")"' "$args"
check "run: effort not passed when following Codex config" '! contains "$args" model_reasoning_effort' "$args"
check "run: network and writable roots passed" 'contains "$args" "sandbox_workspace_write.network_access=true" && contains "$args" "writable_roots=[\"$HOME/.cache\",\"$R/sub/dir\",\"$R/.git\"]"' "$args"
check "run: sandbox mode passed" 'contains "$args" "sandbox_mode=\"workspace-write\""' "$args"
L=$TMP/proj-orch/logs/t1
prompt=$(cat "$L/prompt.md")
check "run: prompt = task + project rules + footer" 'contains "$prompt" "Do the thing" && contains "$prompt" "Never touch data/." && contains "$prompt" "Worker rules (appended by orchestra)" && contains "$prompt" "$TMP/proj-wt/t1"' "$prompt"
check "run: CHECK_CMD with & substituted literally" 'contains "$prompt" "Run \`make check && echo done\`"' "$prompt"
check "run: logs written" '[ "$(cat "$L/exit_code")" = 0 ] && [ "$(cat "$L/session_id")" = 11111111-2222-3333-4444-555555555555 ] && grep -q COMPLETED "$L/report.md"'
st=$("$ORCH" status t1)
check "status: done, report COMPLETED, actual model from rollout" 'echo "$st" | grep -q -E "^t1 +done +0 .* COMPLETED +proj-model/high"' "$st"
out=$("$ORCH" log t1)
check "log: shows agent message and command" 'contains "$out" "working on it" && contains "$out" "/bin/bash -lc ls"' "$out"

out=$("$ORCH" run t1 2>&1); rc=$?
check "run: refuses a second session without --new-session" '[ $rc -eq 2 ] && contains "$out" "already has a Codex session"' "$out"

# ------------------------------------------------------------ resume
echo "Please also add tests." >"$TMP/followup.md"
out=$(cd "$TMP" && "$ORCH" resume t1 --prompt followup.md --effort low --foreground 2>&1); rc=$?
check "resume: relative prompt resolved from caller dir (outside repo needs ORCH_REPO)" '[ $rc -eq 2 ]' "$out"
out=$(cd "$TMP" && ORCH_REPO=$R "$ORCH" resume t1 --prompt followup.md --effort low --foreground 2>&1); rc=$?
args=$(last_args)
check "resume: runs codex exec resume <session>" '[ $rc -eq 0 ] && contains "$args" "$(printf "resume\n11111111-2222-3333-4444-555555555555")"' "$out
$args"
check "resume: one-off effort passed" 'contains "$args" "model_reasoning_effort=\"low\""' "$args"
check "resume: resume1 dir with prompt + reminder" 'grep -q "add tests" "$L/resume1/prompt.md" && grep -q "Reminder" "$L/resume1/prompt.md" && [ -s "$L/resume1/report.md" ]'

# ------------------------------------------------------------ background, MAX_WORKERS, wait
write_prompt "$TMP/proj-orch/prompts/t2.md"
write_prompt "$TMP/proj-orch/prompts/t3.md"
out=$(FAKE_CODEX_SLEEP=8 FAKE_THREAD_ID=22222222-0000-0000-0000-000000000000 "$ORCH" run t2 --worktree 2>&1); rc=$?
check "run: background start returns a pid" '[ $rc -eq 0 ] && contains "$out" "pid:"' "$out"
check "status: t2 running" '[ "$(task_state_of t2)" = running ]'
out=$("$ORCH" run t3 --worktree 2>&1); rc=$?
check "run: MAX_WORKERS=1 enforced (exit 3)" '[ $rc -eq 3 ] && contains "$out" "MAX_WORKERS=1"' "$out"
out=$(ORCH_MAX_WORKERS=2 "$ORCH" run t3 --worktree 2>&1); rc=$?
check "run: ORCH_MAX_WORKERS=2 (user-approved limit) lets a second worker start" '[ $rc -eq 0 ] && contains "$out" "pid:"' "$out"
out=$(timeout 30 "$ORCH" wait --interval 1 2>&1); rc=$?
check "wait: returns when t2 finishes" '[ $rc -eq 0 ] && contains "$out" "t2 done exit=0 report=COMPLETED"' "$out"
out=$("$ORCH" wait 2>&1)
check "wait: nothing running" 'contains "$out" "no running workers"' "$out"

# ------------------------------------------------------------ interrupted + continue
write_prompt "$TMP/proj-orch/prompts/t4.md"
FAKE_CODEX_SLEEP=30 FAKE_THREAD_ID=44444444-0000-0000-0000-000000000000 "$ORCH" run t4 --worktree >/dev/null 2>&1
L4=$TMP/proj-orch/logs/t4
for i in $(seq 1 25); do [ -s "$L4/child.pid" ] && [ -s "$L4/events.jsonl" ] && break; sleep 0.2; done
kill -KILL "$(cat "$L4/pid")" "$(cat "$L4/child.pid")" 2>/dev/null ; pkill -KILL -f "fake-codex" 2>/dev/null || true
check "status: killed worker shows interrupted" 'wait_state t4 interrupted'
"$ORCH" resume t4 --continue --foreground >/dev/null 2>&1
check "resume --continue: continue prompt and session id recovered from events" 'grep -q "interrupted" "$L4/resume1/prompt.md" && contains "$(last_args)" 44444444-0000-0000-0000-000000000000 && [ "$(task_state_of t4)" = done ]'

# ------------------------------------------------------------ stop
write_prompt "$TMP/proj-orch/prompts/t5.md"
FAKE_CODEX_SLEEP=30 "$ORCH" run t5 --worktree >/dev/null 2>&1
sleep 1
out=$("$ORCH" stop t5 2>&1)
check "stop: worker stopped" 'contains "$out" "t5 stopped" && [ "$(task_state_of t5)" = stopped ]' "$out"

# ------------------------------------------------------------ failure exit code
write_prompt "$TMP/proj-orch/prompts/t6.md"
FAKE_CODEX_EXIT=1 FAKE_CODEX_STATUS=BLOCKED "$ORCH" run t6 --worktree --foreground >/dev/null 2>&1; rc=$?
check "run: failing worker -> failed, exit propagated, report BLOCKED" '[ $rc -eq 1 ] && "$ORCH" status t6 | grep -q -E "^t6 +failed +1 .* BLOCKED"'

# ------------------------------------------------------------ cleanup safety
echo change >"$TMP/proj-wt/t1/new.txt"
out=$("$ORCH" cleanup t1 2>&1); rc=$?
check "cleanup: refuses dirty worktree" '[ $rc -eq 4 ] && [ -d "$TMP/proj-wt/t1" ]' "$out"
git -C "$TMP/proj-wt/t1" add -A && git -C "$TMP/proj-wt/t1" commit -q -m work
out=$("$ORCH" cleanup t1 2>&1); rc=$?
check "cleanup: refuses unmerged branch" '[ $rc -eq 4 ] && contains "$out" "not merged" && [ -d "$TMP/proj-wt/t1" ]' "$out"
git -C "$R" merge -q --no-ff wt/t1 -m merge
out=$("$ORCH" cleanup t1 --delete-branch 2>&1); rc=$?
check "cleanup: removes merged worktree and branch" '[ $rc -eq 0 ] && [ ! -d "$TMP/proj-wt/t1" ] && ! git -C "$R" show-ref -q refs/heads/wt/t1' "$out"

# ------------------------------------------------------------ new session + from inside a worktree
out=$("$ORCH" run t1 --worktree --new-session --foreground 2>&1); rc=$?
check "run --new-session: archives old logs, recreates worktree" '[ $rc -eq 0 ] && [ -f "$L/prev1/session_id" ] && [ -d "$L/prev1/resume1" ] && [ -d "$TMP/proj-wt/t1" ]' "$out"
out=$(cd "$TMP/proj-wt/t1" && "$ORCH" config get STATE_DIR)
check "repo resolution from inside a worker worktree uses the main repo" '[ "$out" = "$TMP/proj-orch" ]' "$out"

# ------------------------------------------------------------ init in a fresh repo
R2=$(new_repo fresh)
out=$(cd "$R2" && "$ORCH" init 2>&1)
check "init: creates config and worker rules" '[ -f "$R2/.orchestra/config" ] && [ -f "$R2/.orchestra/worker-rules.md" ]' "$out"
out=$(cd "$R2" && "$ORCH" config 2>&1)
check "init: template config is all comments (defaults intact)" 'contains "$out" "workspace-write, network off" && contains "$out" "gpt-test"' "$out"
echo 'MODEL=keep' >"$R2/.orchestra/config"
(cd "$R2" && "$ORCH" init >/dev/null 2>&1)
check "init: never overwrites" 'grep -q "^MODEL=keep$" "$R2/.orchestra/config"'

# ------------------------------------------------------------ in place (default) and worktree disk management
R3=$(new_repo inpl)
cd "$R3"
P3=$TMP/inpl-orch/prompts
write_prompt "$P3/i1.md"
out=$("$ORCH" config 2>&1)
check "config: in-place is the default workspace" 'contains "$out" "workspace:       in-place"' "$out"
out=$(FAKE_CODEX_TOUCH=worker.txt "$ORCH" run i1 --foreground 2>&1); rc=$?
args=$(last_args)
check "in-place: runs in the main checkout, no worktree" '[ $rc -eq 0 ] && contains "$out" "(in place; branch main" && contains "$args" "$(printf -- "-C\n$R3")" && [ ! -e "$TMP/inpl-wt" ] && [ -f "$R3/worker.txt" ]' "$out"
check "in-place: prompt says main checkout and shared" 'grep -q "main checkout \`$R3\` (branch \`main\`)" "$TMP/inpl-orch/logs/i1/prompt.md"'
check "in-place: status shows the branch as in-place" '"$ORCH" status i1 | grep -q "main (in-place)"'
write_prompt "$P3/i2.md"
out=$("$ORCH" run i2 2>&1); rc=$?
check "in-place: refuses a dirty main checkout (exit 4)" '[ $rc -eq 4 ] && contains "$out" "worker.txt" && contains "$out" "--allow-dirty"' "$out"
out=$("$ORCH" run i2 --allow-dirty --foreground 2>&1); rc=$?
check "in-place: --allow-dirty starts anyway" '[ $rc -eq 0 ]' "$out"
out=$("$ORCH" run i9 --branch x 2>&1); rc=$?
check "in-place: --branch rejected" '[ $rc -eq 2 ] && contains "$out" "only apply with --worktree"' "$out"
git add -A && git commit -q -m "worker output"

write_prompt "$P3/i3.md"
write_prompt "$P3/w1.md"
FAKE_CODEX_SLEEP=3 "$ORCH" run i3 >/dev/null 2>&1
out=$("$ORCH" run w1 --worktree 2>&1); rc=$?
check "exclusive: no worktree worker while an in-place worker runs" '[ $rc -eq 2 ] && contains "$out" "i3 is running in place"' "$out"
timeout 30 "$ORCH" wait i3 --interval 1 >/dev/null
FAKE_CODEX_SLEEP=3 "$ORCH" run w1 --worktree >/dev/null 2>&1
write_prompt "$P3/i4.md"
out=$("$ORCH" run i4 2>&1); rc=$?
check "exclusive: no in-place worker while another worker runs" '[ $rc -eq 2 ] && contains "$out" "runs alone"' "$out"
timeout 30 "$ORCH" wait w1 --interval 1 >/dev/null

write_prompt "$P3/w2.md"
"$ORCH" run w2 --worktree --foreground >/dev/null 2>&1
echo work >"$TMP/inpl-wt/w2/w2.txt"
git -C "$TMP/inpl-wt/w2" add -A && git -C "$TMP/inpl-wt/w2" commit -q -m "w2 work"
out=$("$ORCH" worktrees 2>&1)
check "worktrees: lists size, merged and removable ones" 'echo "$out" | grep -q -E "^w1 .* wt/w1 +yes +0 +done" && echo "$out" | grep -q -E "^w2 .* wt/w2 +no +0 +done" && contains "$out" "removable without losing work: w1" && contains "$out" "total: 2 worktree(s)"' "$out"
out=$("$ORCH" config 2>&1)
check "config: reports worker worktree disk usage" 'contains "$out" "2 worker worktree(s) use"' "$out"
out=$("$ORCH" cleanup --merged --delete-branch 2>&1); rc=$?
check "cleanup --merged: removes merged, keeps unmerged" '[ $rc -eq 0 ] && [ ! -d "$TMP/inpl-wt/w1" ] && ! git show-ref -q refs/heads/wt/w1 && [ -d "$TMP/inpl-wt/w2" ] && contains "$out" "kept w2"' "$out"
out=$("$ORCH" cleanup i1 --delete-branch 2>&1); rc=$?
check "cleanup: in-place task leaves the main branch alone" '[ $rc -eq 0 ] && contains "$out" "no worktree to remove" && git show-ref -q refs/heads/main' "$out"

# ------------------------------------------------------------ stall detection + recovery
write_prompt "$P3/t_stall.md"
FAKE_CODEX_SLEEP=30 FAKE_THREAD_ID=77777777-0000-0000-0000-000000000000 "$ORCH" run t_stall --worktree >/dev/null 2>&1
LS=$TMP/inpl-orch/logs/t_stall
for i in $(seq 1 25); do [ -s "$LS/events.jsonl" ] && break; sleep 0.2; done
sleep 2
out=$(timeout 15 "$ORCH" wait t_stall --interval 1 --idle-timeout 2 2>&1); rc=$?
check "wait --idle-timeout: wakes with stalled warning" '[ $rc -eq 0 ] && contains "$out" "t_stall stalled idle="' "$out"
out=$(ORCH_IDLE_TIMEOUT=0 "$ORCH" status t_stall 2>&1)
check "wait --idle-timeout: leaves stalled worker alive" 'echo "$out" | grep -q -E "^t_stall +running "' "$out"
out=$(ORCH_IDLE_TIMEOUT=2 "$ORCH" status t_stall 2>&1)
check "status: flags stalled worker when idle >= IDLE_TIMEOUT" 'echo "$out" | grep -q -E "^t_stall +stalled "' "$out"
"$ORCH" stop t_stall >/dev/null 2>&1
"$ORCH" resume t_stall --continue --foreground >/dev/null 2>&1
check "stall recovery: stop + resume --continue finishes cleanly" '[ "$(task_state_of t_stall)" = done ]'

# ------------------------------------------------------------ orchestra-agy plugin
AGY_PLUGIN=$HERE/../plugins/orchestra-agy
AGY_ORCH=$AGY_PLUGIN/bin/orch
check "agy plugin: manifest and skills exist" '[ -f "$AGY_PLUGIN/plugin.json" ] && [ -f "$AGY_PLUGIN/skills/orchestra-codex/SKILL.md" ] && [ -f "$AGY_PLUGIN/skills/orchestra-agy/SKILL.md" ] && [ -f "$AGY_PLUGIN/skills/orchestra-agy/worker-prompt.md" ]'
check "agy plugin: bin/orch is executable and matches plugins/orchestra/bin/orch" '[ -x "$AGY_ORCH" ] && cmp -s "$BASH_ORCH" "$AGY_ORCH"'
check "agy plugin: templates match plugins/orchestra/templates" 'diff -rq "$HERE/../plugins/orchestra/templates" "$AGY_PLUGIN/templates" >/dev/null'
check "shared: scripts/sync.sh --check passes" 'bash "$HERE/../scripts/sync.sh" --check >/dev/null'
check "shared: bash remains active in both plugins" 'head -1 "$BASH_ORCH" | grep -q bash && head -1 "$AGY_ORCH" | grep -q bash'
if command -v node >/dev/null 2>&1; then
  check "shared: orch.mjs is executable and passes node --check" '[ -x "$HERE/../shared/bin/orch.mjs" ] && node --check "$HERE/../shared/bin/orch.mjs"'
fi
R_AGY=$(new_repo agyproj)
out=$(cd "$R_AGY" && "$AGY_ORCH" config 2>&1); rc=$?
check "agy plugin: bundled orch config works standalone" '[ $rc -eq 0 ] && contains "$out" "$TMP/agyproj-orch"' "$out"
p_agy=$(cd "$R_AGY" && "$AGY_ORCH" new a1 2>&1); rc=$?
check "agy plugin: bundled orch new uses its own templates" '[ $rc -eq 0 ] && [ "$p_agy" = "$TMP/agyproj-orch/prompts/a1.md" ] && grep -q "a1" "$p_agy"' "$p_agy"
if command -v agy >/dev/null 2>&1; then
  out=$(agy plugin validate "$AGY_PLUGIN" --strict 2>&1); rc=$?
  check "agy plugin: agy plugin validate --strict passes" '[ $rc -eq 0 ]' "$out"
fi

echo
echo "passed: $PASS  failed: $FAIL"
[ "$FAIL" -eq 0 ]
