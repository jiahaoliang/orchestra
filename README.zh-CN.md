# orchestra

[English](README.md) | [简体中文](README.zh-CN.md)

一个**按需显式开启**的多 Agent 编排插件，同时支持 **Claude Code**（`plugins/orchestra/`）与 **Antigravity (`agy`)**（`plugins/orchestra-agy/`）。主控（Orchestrator）负责统筹需求理解、任务拆解、接口契约、并发调度、结果集成与状态路由；Worker 负责在主工作区或隔离的 Git Worktree 中落地编码与自测。

支持的 Worker 类型：
- **Codex CLI 进程**：Claude Code 下 `/orchestra:codex`，Antigravity 下 `/orchestra-codex`（支持跨厂商异构组合，例如 Gemini / Claude 主控 + Codex 执行与互审）
- **Claude Subagent**：Claude Code 下 `/orchestra:claude`
- **Antigravity Subagent**：Antigravity 下 `/orchestra-agy`（私有 1:1 星型通信，适合同时并行推进多个完全无关的需求）

所有编排 Skill 均强制配置 `disable-model-invocation: true`，绝不会在后台擅自进入编排模式，只有你显式输入斜杠命令时才会激活：

```bash
# Claude Code
/orchestra:codex <开发任务>
/orchestra:codex --model gpt-x --effort high <开发任务>

/orchestra:claude <开发任务>
/orchestra:claude --model opus --effort high <开发任务>

# Antigravity (agy)
/orchestra-codex <开发任务>
/orchestra-codex --model gpt-x --effort high <开发任务>

/orchestra-agy <一个或多个开发任务>
/orchestra-agy --model pro <一个或多个开发任务>
```

## 架构设计

`orchestra` 将主控定位为极简的**单入口路由器与集成者（Thin Router + Integrator）**——既能拆解单一复杂需求，也能在一个主控会话内同时统筹多条完全无关的需求流水线，同时最大限度保护主控上下文不膨胀、少触发 compact：

- **超薄主控（防 compact）**：主控不读大段源码、不读全量 `git diff`、不吞长测试日志、不下场改业务代码；深度调研、全量 diff 审查与整库回归测试均外包给独立只读/验证 Worker，主控只接收精简结构化摘要。
- **1:1 星型拓扑（无共享公告板串台）**：区别于 `/swarm` 的公共群聊公告板，`/orchestra-agy` 与 `/orchestra:claude` 采用主控与各 Worker 之间的点对点通信，不同需求互不可见、互不污染上下文。
- **设计稿外置 + `[Task ID]` 异步决策路由**：需要前期设计的需求由设计 Worker 将完整技术方案落盘到 `<state>/designs/<TASK>.md`（严禁改仓库源码），仅向主控回传 `<= 15` 行的决策摘要卡；主控带 `[Task ID]` 聚合向你提问，一条需求拍板后立刻转入实现，各需求互不阻塞。
- **5 分钟假死检测（`IDLE_TIMEOUT=5m`）与无损恢复**：`orch` 在 Bash 侧零轮询检查日志/事件文件 mtime；`/orchestra-agy` 自动挂载 5 分钟一次性静音看门狗。合法的慢编译/慢测试会延长时间继续等，确认卡死则保留现场恢复（Codex 走 `orch stop` + `orch resume --continue`；Subagent 先保全隔离工作区改动再替换接力）。

```mermaid
flowchart TD
    User["用户 (单一对话入口)"] <-->|"需求派发与 [Task ID] 决策拍板"| Lead["超薄主控 (Claude Code 或 Antigravity agy)"]
    Lead -->|"只读分析与全量 Diff 审查"| Review["只读 Analyst / Reviewer 子代理"]
    Review -->|"<= 30行分析 / PASS 或 NEEDS_FIX"| Lead
    Lead -->|"Design 模式 (严禁改仓库源码)"| Design["设计子代理 -> state/designs/TASK.md"]
    Design -->|"<= 15行决策摘要卡"| Lead
    Lead -->|"orch run / wait / resume / stop"| Codex["Codex CLI Workers (in-place 或 git worktree, IDLE_TIMEOUT=5m)"]
    Codex -->|"<= 25行汇报 + 未提交 Diff"| Lead
    Lead <-->|"1:1 send_message + 5分钟看门狗"| Sub["原生 Subagent Workers (Claude Agent 或 agy invoke_subagent)"]
    Sub -->|"<= 25行汇报 + 未提交 Diff"| Lead
    Lead -->|"核对 --stat, 本地 Commit, git merge --no-ff"| Repo["主仓库目标分支"]
```

### 多无关需求异步流水线

```mermaid
flowchart LR
    subgraph TrackA["轨道 A: 独立需求 A"]
        A1["设计 A -> designs/A.md"] --> A2["决策卡 A (<= 15行)"]
        A2 --> A3["用户拍板 [A] 选项"]
        A3 --> A4["隔离 Worker A 实现"]
        A4 --> A5["独立只读审查 A"]
        A5 --> A6["集成合并轨道 A"]
    end
    subgraph TrackB["轨道 B: 无关需求 B"]
        B1["设计 B -> designs/B.md"] --> B2["决策卡 B (<= 15行)"]
        B2 --> B3["用户拍板 [B] 选项"]
        B3 --> B4["隔离 Worker B 实现"]
        B4 --> B5["独立只读审查 B"]
        B5 --> B6["集成合并轨道 B"]
    end
```

## 核心能力对比

| 维度 | `/orchestra:codex` / `/orchestra-codex` | `/orchestra:claude` | `/orchestra-agy` |
|---|---|---|---|
| **主控引擎** | Claude Code 或 Antigravity `agy` | Claude Code | Antigravity `agy` |
| **Worker** | 由 `orch` 监管的 Codex CLI 进程 | Claude 子代理（`Agent` 工具） | Antigravity 子代理（`invoke_subagent`） |
| **默认模型** | 跟随 `~/.codex/config.toml` | `sonnet` + `xhigh`（`CLAUDE_MODEL` / `CLAUDE_EFFORT`） | `inherit`（`AGY_MODEL`：`inherit` \| `pro` \| `flash` \| `flash_lite`） |
| **沟通与纠偏** | 运行间隙通过 `orch resume` 追加指令 | 运行中/结束后随时 `SendMessage`（1:1 纠偏与续跑） | 运行中/结束后随时 `send_message`（1:1 星型，无共享板） |
| **并行隔离** | `orch run --worktree` | Agent `isolation: "worktree"` | `Workspace: "share"`（或 `"branch"`） |
| **防越权提交** | 硬沙箱保证 `.git` 只读，Worker 无法提交 | 规则禁止提交，主控通过 diff 核查 | 规则禁止提交，主控通过 diff 核查 |
| **监管与假死检测** | `orch status/wait/stop/resume`、超时、`IDLE_TIMEOUT=5m` | 宿主唤醒、`ListAgents`、`TaskStop`、5m 巡检 | 被动唤醒、`manage_subagents`、5m 一次性看门狗 |
| **工作区清理** | `orch worktrees`、`orch cleanup`（拒删未合并改动） | `git worktree list`、`git worktree remove` | `manage_subagents` `kill`（仅在集成后且经用户同意执行） |

所有模式共享并发上限控制：`MAX_WORKERS` 默认为 `3`，主控绝不会私自突破；需要更高并发时必须先征询用户同意，通过会话环境变量（`ORCH_MAX_WORKERS=<n>`）或项目配置（`orch config set MAX_WORKERS <n>`）生效。

## 工作区隔离与安全清理

- **单任务 / 串行任务（默认 `WORKSPACE=in-place`）**：直接在主工作区修改并复用本地构建缓存，不额外创建 worktree（启动前要求工作区干净，且强制独占运行）。
- **多任务并行（`--worktree` / `share`）**：每个并行任务拥有独立分支和隔离工作区，互不踩踏（注意每个 worktree 会保留独立的构建产物，如 Rust `target/`）。
- **绝不私自删档**：会话开始和结束时主控都会汇报磁盘占用与可清理列表，仅在确认已合并、工作区干净且**经你明确同意**后才执行清理。

## 模型与推理强度配置

### Antigravity Subagent（`/orchestra-agy`）
使用 `AGY_MODEL`（默认 `inherit`，即继承主控模型），支持 `inherit`、`pro`、`flash`、`flash_lite`：
- 项目级覆盖：`orch config set AGY_MODEL <tier>`（写入 `.orchestra/config.local`，`orch config unset AGY_MODEL` 还原）
- 单次会话覆盖：`/orchestra-agy --model <tier> ...`

### Claude Subagent（`/orchestra:claude`）
使用 `CLAUDE_MODEL`（默认 `sonnet`，支持 `sonnet` / `opus` / `haiku` / `fable`）和 `CLAUDE_EFFORT`（默认 `xhigh`，支持 `low` / `medium` / `high` / `xhigh` / `max`）：
- 项目级覆盖：`orch config set CLAUDE_MODEL <alias>` / `orch config set CLAUDE_EFFORT <level>`
- 单次会话覆盖：`/orchestra:claude --model <alias> --effort <level> ...`

### Codex Worker（`/orchestra-codex` & `/orchestra:codex`）
默认不传覆盖参数，直接跟随你的 `~/.codex/config.toml`（`model` 与 `model_reasoning_effort`）；`orch status` 会直接从 Codex session rollout 文件读取实际生效的模型与强度：
- 项目级覆盖：`orch config set MODEL <name>` / `orch config set EFFORT <level>`
- 单次会话覆盖：`/orchestra-codex --model <name> --effort <level> ...`（或 `/orchestra:codex ...`）
- 单任务覆盖：`orch run|resume <TASK> --model <name> --effort <level>`

## 安装方式

### Claude Code

```bash
claude plugin marketplace add jiahaoliang/orchestra
claude plugin install orchestra@orchestra
```

本地源码安装可使用 `claude plugin marketplace add /path/to/orchestra`。更新源码并提交后，运行 `claude plugin marketplace update orchestra && claude plugin update orchestra@orchestra` 并重启或执行 `/reload-plugins`。

### Antigravity (`agy`)

从本地目录安装：

```bash
agy plugin validate --strict /path/to/orchestra/plugins/orchestra-agy
agy plugin install /path/to/orchestra/plugins/orchestra-agy
```

或直接从 GitHub 子目录安装：

```bash
agy plugin install https://github.com/jiahaoliang/orchestra/tree/main/plugins/orchestra-agy
```

安装后在任意 Git 仓库内即可通过 `/orchestra-codex`（Codex Worker）或 `/orchestra-agy`（Antigravity Subagent Worker）调用。
> **沙箱提示**：`/orchestra-codex` 调用的 `orch` 需要访问 `~/.codex`、兄弟目录 `<repo>-orch` / `<repo>-wt` 以及 Codex API 网络，若被 Antigravity 终端沙箱拦截，对对应 `orch` 命令按需授权 `BypassSandbox: true` 即可；`/orchestra-agy` 无需 Codex CLI。

**运行依赖**：`bash` 与 `git`；Codex 模式另需安装 Codex CLI（支持 `codex exec --json` 与 `codex exec resume`；`setsid` 与 GNU `timeout` 为可选增强）。

## 项目级配置（可选）

开箱即用无需初始化；如需针对项目微调，在仓库根目录执行 `orch init` 会生成：

- `.orchestra/config`：工作区模式、Codex 沙箱与网络开关、额外可写缓存目录（如 `~/.cargo`、`~/.npm`）、全员必须通过的检查命令 `CHECK_CMD`、并发上限 `MAX_WORKERS`、超时 `TIMEOUT`（默认 `3h`）、假死检测阈值 `IDLE_TIMEOUT`（默认 `5m`）、基线分支及日志/worktree 存放路径（建议提交进仓库）。
- `.orchestra/worker-rules.md`：附加给所有 Worker 的项目专属规则（必读文档、领域不变量、禁改路径等，建议提交进仓库）。
- `.orchestra/config.local`：个人模型/并发等本地覆盖（建议加入 `.gitignore`）。

完整命令与配置说明见 [skills/codex/reference.md](plugins/orchestra/skills/codex/reference.md) 与 [skills/orchestra-codex/reference.md](plugins/orchestra-agy/skills/orchestra-codex/reference.md)；Subagent Worker 模板见 [skills/claude/worker-prompt.md](plugins/orchestra/skills/claude/worker-prompt.md) 与 [skills/orchestra-agy/worker-prompt.md](plugins/orchestra-agy/skills/orchestra-agy/worker-prompt.md)。

## 开发与维护

仓库采用 `shared/` 作为公共脚本与模板的**单一真相源**（`shared/bin/orch` 与 `shared/templates/`），同步到两个自包含插件目录后再提交（避免跨插件目录软链破坏远程子目录安装）：

```bash
bash scripts/sync.sh              # 将 shared/ 同步到 plugins/orchestra 和 plugins/orchestra-agy
bash scripts/sync.sh --check      # 校验插件目录与 shared/ 是否一致
bash tests/run.sh                 # 使用 mock Codex CLI 运行全套黑盒回归测试
claude plugin validate .
agy plugin validate --strict plugins/orchestra-agy
```

仓库中同时预置了一版零依赖纯 ESM 的 Node.js 实现 [shared/bin/orch.mjs](shared/bin/orch.mjs)（当前默认仍使用 Bash 版 `orch`，Node.js 版暂未启用），可通过以下命令单独跑通全部回归测试：

```bash
ORCH_TEST_BIN=shared/bin/orch.mjs bash tests/run.sh
```
