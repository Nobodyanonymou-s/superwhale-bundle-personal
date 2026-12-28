# SuperWhale 个人版 bundle

**非上游、非官方。** 一个面向 [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) 的个人版 SuperWhale 工作台 bundle：本地消息、计划看板、仓库采集、架构图、可选 EDD 记账和长期记忆，全部由 DSH profile 中的一个载体插件提供。

它把团队容器里的单人可用部分带到了本机：**免登录、固定 `general` 房、只监听 `127.0.0.1`**，没有团队账号、成员和房间管理。需要多人协作时请使用团队容器，不要把这个 bundle 暴露到公网或局域网。

## 功能一览

| 模块 | 提供什么 |
|---|---|
| 个人工作台 | 消息流、计划看板（状态 / 标签 / 验收项 / 依赖）、依赖图、五个可切换卡片：依赖图、项目·看板、仓库、架构、EDD |
| 控制台 | 顶栏 `⚙ 控制台`：仓库配置、EDD 开关、Superagent 并发/评估设置、Agent 创建开关与人设编辑 |
| 仓库卡 | 随包采集器：本地仓 commit 热力/最近提交，GitHub 公开仓 mirror + PR 流水；保存配置即触发，之后定时采集 |
| 架构卡 | 按主仓库由 **dsh agent 绘制**（不再用规则启发式）；保存仓库配置或点「agent 生成」触发，agent 用 archify validate 后写候选，卡片显示写者并自动渲染 |
| @agent / Superagent | 在控制台建 agent（可写人设 / 系统提示词）；`@name` 直接调用，也可被 superagent 当作 worker；侧车随包自动安装，模型钥匙和启动由本机配置 |
| 长期记忆 | 随包 `dsh-reme-lite`：`memory_search` / `memory_write` / `memory_dream` / `memory_schedule`，数据在本地 Markdown 工作区 |

> 工作台页面 `carrier/workbench.html` 与 `superwhale-blueprint/workbench-ts` 同源构建；本仓库只负责分发产物和 Node 载体。卡片栏最多同时显示 3 张，显示哪 3 张是各浏览器 localStorage 的偏好，五个候选始终都在。

## 环境要求

- **DSH**：`engines.dsh` = `^0.2.1-rc.4 || ^0.3.0-rc.4 || ^0.4.0-rc.1`。DSH 0.4.0-rc.1 已适配（该版要求 Node >= 24.22.3）。
- **Node.js**：bundle 声明 `>=22.19.0`；DSH 0.4.x 本身要求 Node >= 24.22.3。
- 从发布 tarball 安装不需要构建工具，也不需要联网；`vendor/` 已带预构建依赖。

## 安装

### 从 tarball（推荐）

发布 tarball 内含 `package/vendor/`。先解压取出依赖，再走两步安装：

```bash
tar -xzf superwhale-bundle-personal-0.2.9.tgz

dsh plugin --profile web add ./package/vendor/dsh-reme-lite-0.6.0-cf98b76.tgz
dsh plugin --profile web add ./superwhale-bundle-personal-0.2.9.tgz
```

**为什么是两步**：bundle 的 `package.json` 刻意没有 `dependencies`——pnpm 对 tarball 里的 `file:` 依赖会按 profile 安装目录解析（实测 `dsh 0.2.1-rc.4` 会 ENOENT）。`dsh-reme-lite` 由自己的 `cordis.patch.yml` 插入 `node-memory` 行，bundle 的 patch 只插入 `superwhale-carrier`，所以不要重复 `insert` 同一个插件行。

`dsh-superagent-sw` 也打在包内 `vendor/dsh-superagent-sw-0.1.0-5d2d9bb.tgz`，但它由载体首启自动装进独立 profile `superagent`，无需手动走上面的安装步骤（见下文）。

### 从源码打包

```bash
pnpm pack --pack-destination ./dist
```

`package.json` 没有 `prepare` 脚本，产物即预构建文件。不要把 git 目录直接当包安装。

## 启动与数据

```bash
DSH_HOME="$HOME/.dsh-sw" dsh --profile web --host 127.0.0.1 --port 0
```

`DSH_HOME` 示例用独立目录避免污染已有 profile；已有 profile 可省略。启动后日志会打印实际地址：

```text
[superwhale-carrier] 启动 personal=true http://127.0.0.1:<port>/ port=<port> instances=1
```

用浏览器打开该地址即可。默认情况下：

- 数据在 `~/.superwhale/chat.db`（SQLite），可用 `CHAT_DB` 覆盖。
- 端口由 OS 分配（`port=0`）；要固定端口可在启动前设 `SW_CARRIER_PORT`。
- 载体只绑定 loopback；`PERSONAL=0` 可切团队形态，但个人 bundle 没带团队用的账号初始化，通常不需要。

## 控制台（个人版设置入口）

点顶栏的 **`⚙ 控制台`**。它代替了团队页里的账号/成员/房间管理，只做本机配置：

- **仓库**：添加/删除仓库、设 `primary`（主仓库，用于架构图）、本地路径或 GitHub `owner/name`；保存即触发采集。字段校验失败会回显原因。
- **EDD**：个人版本机主人可以直接切换记账开关（默认关）；账本可选，不开启不影响其他功能。
- **Superagent**：显示侧车状态、运行/排队数和上限；可改「并行工单数」（1–16，保存到侧车 executor 设置）、切换评估模式（`off` / `observe` / `auto`）。侧车未连接时只显示错误，不阻塞其他设置。
- **Agent**：持久开关「启用 Agent 创建」；建号表单可填 `name`、preset、**人设 / 系统提示词**；已建 agent 可在同一节编辑人设并保存。

### 仓库配置

控制台保存等价于：

```http
PUT /repos/config
Content-Type: application/json

{"v":1,"repos":[{"id":"my-repo","kind":"local","path":"C:/abs/path/to/repo"}],"primary":"my-repo"}
```

- `kind: "local"` 需要绝对路径；`kind: "github"` 需要 `slug: "owner/name"`（可加 `branch`），只支持公开仓匿名 mirror。
- `tokenRef` 只接受 `env:变量名`（例如 `env:GH_TOKEN`），用于 GitHub PR 面；明文 token 会被 400 拒绝，变量缺失时该仓 PR 面报错但仍采集 commit 面。
- 保存后约 2 秒触发一次采集，之后默认每小时一次；`SUPERWHALE_REPOS_COLLECT_S` 可调（下限 60 秒）。输出为对象 `general/repos-digest`，卡片读取 `GET /repos`。

### 架构图（agent 绘制，按仓库联动）

- 控制台保存仓库配置（`primary` 有效）或控制台点某仓「agent 生成」→ 载体向 `@dsh` 发 `[arch-gen]` 请它为 `arch-candidate-<repo id>` 生成候选。
- 启动时如果已有仓库配置且还没有 agent 稿，约 12 秒后自动补触发一次；已有 agent 稿且配置未变时不重复触发。
- agent 只读仓库、生成 typed architecture candidate、自行运行 `archify validate architecture` 通过后 `PUT` 候选对象并回帖。载体重渲染后架构卡自动刷新；每仓 20 秒冷却，写入者显示为 `agent (dsh)` 或 `dsh`。
- 前提是按下一节配好 `dsh` agent 与 superagent 侧车。没配好时仓库配置和采集照常工作，保存提示/架构卡会说明「未触发原因」；配置好侧车后可点「agent 生成」重试。
- 边界：图由 agent 基于目录、README 和关键文件生成，不是全仓语义证明；GitHub 仓是否能读取决于 agent 能访问到的克隆，建议先用本地绝对路径。

### Agent 人设与 @ 调用

先在控制台把「启用 Agent 创建」打开（保存在 `kv.open.agent`，立即生效，无需环境变量/重启），然后：

```http
POST /agents
Content-Type: application/json

{"name":"writer","preset":"standard","room_id":"general","persona":"你是一名克制的文字编辑。先给结论，再给证据。"}
```

- 返回的 `token` **只在创建响应里出现一次**，库中只存哈希；把它保存给侧车用（如 `~/.superwhale/dsh-agent.token`，权限 600）。不要贴到聊天或提交进仓库。
- `name` 必须是小写 slug（`^[a-z][a-z0-9-]{1,31}$`）；`preset` 取 `standard` / `ptc` / `minimal` / `cordis`；`persona` 为字符串，最多 8000 字。
- 已建 agent 可用 `PUT /agent-profiles/<name>` `{ "persona": "..." }` 修改；`GET /agent-profiles` 只返回名字、preset、人设和时间，不返回 token。
- 变更会同步到房对象 `general/agents-roster`。在房间输入 `@<agent名> ...` 即可直接寻址；若侧车的 `router` 是 `dsh`，也可让 `@dsh` 让 superagent 从 `available_workers` 选择某个已注册人设的 agent 作为本票 worker（`worker_agent`）。worker 系统提示会追加该 agent 的人设段，权限与汇报规则不变。
- `@dsh` 是默认的 superagent router 名；它的账号不能省——侧车用它的 token 读房和回帖。

## Superagent 侧车（@dsh 唤起）

### 自动安装（默认）

载体在个人形态启动时（`lib/index.js` 的 `apply`）如果检测到 `$DSH_HOME/profiles/superagent/node_modules/dsh-superagent-sw` 不存在，会自动：

1. `dsh --profile superagent --from-default-profile web --dump-config` 建专用 profile；
2. 安装 `vendor/dsh-superagent-sw-0.1.0-5d2d9bb.tgz`；
3. 写 `profiles/superagent/cordis.patch.yml`：webserver `127.0.0.1:3180`，stateDir 默认 `~/.superwhale/superagent-state/orchestrator`。

这是幂等的，失败只打一行日志、不阻塞载体；它**不会**自动启动侧车。自动装失败时可手工执行前两步，再按下文写配置。

### 配置与启动

1. 修改 `$DSH_HOME/profiles/superagent/cordis.patch.yml`（新建档模板是 `[]`，要把 `[]` 替换成条目；端口冲突时改 `port`）：

   ```yaml
   - id: webserver
     config:
       host: 127.0.0.1
       port: 3180
   - id: dsh-superagent
     config:
       stateDir: C:/Users/<you>/.superwhale/superagent-state/orchestrator
   ```

2. 给侧车配置模型钥匙（使用 `superagent` profile 的默认模型；例如 `DEEPSEEK_API_KEY`，按你实际使用的提供方设置）。
3. 在控制台创建 `dsh` agent（以及可选的 persona agent），把 `dsh` 的 token 写入文件：

   ```powershell
   Set-Content -Path C:\Users\<you>\.superwhale\dsh-agent.token -Value '<创建响应里的 token>' -NoNewline
   ```

4. 用与当前 DSH 相同的安装运行侧车（`DSH_HOME` 指向同一目录）：

   ```bash
   SUPERWHALE_URL="http://127.0.0.1:<载体端口>" \
   SUPERWHALE_TOKEN_FILE="$HOME/.superwhale/dsh-agent.token" \
   SW_SA_PANEL=1 \
   dsh --profile superagent --host 127.0.0.1 --port 3180 --no-open
   ```

   Windows 桌面版可在 PowerShell 中用当前 DSH 的 `lib/bin.js` + `ELECTRON_RUN_AS_NODE=1`（或你原有启动方式）运行；`SW_SA_PANEL=1` 是管理 API 的挂载开关，不带它 `/orchestrator/api/*` 会 404。

5. **配置房间源（必须）**。默认 `router` 名是 `router`，对不上 `@dsh` 的寻址；通过侧车管理 API（带 `x-orchestrator-request: 1`，并用日志中 `dsh web:` 的 token 完成 cookie 登录；载体控制台代理会自动处理鉴权）设置：

   ```http
   PUT http://127.0.0.1:3180/orchestrator/api/settings/source:room
   x-orchestrator-request: 1
   Content-Type: application/json

   {"value":{"enabled":true,"config":{"room":"general","router":"dsh","prefix":"","humans":"master","dispatchers":[{"id":"master"}],"requireTicketAuth":true,"reconnectSeconds":3}},"revision":0}
   ```

6. 验证：在工作台输入 `@dsh <任务>` 后几秒内 `dsh` 应接单并回帖。侧车日志出现 `dispatch-audit ... "decision":"admitted"` 才算派单生效；若只出现「点名未接」，先确认侧车已启动且房间源已配置（`room`、`router`、`humans`、`dispatchers` 填对）。

## API 速查

个人版只绑定 `127.0.0.1`，除特别说明外无需 Bearer。

| 路径 | 用途 |
|---|---|
| `GET /` / `GET /healthz` / `GET /features` | 工作台页面、健康检查、个人/团队形态与功能开关 |
| `GET/POST /rooms/:room/plans`、`…/plans/:id/items`、`PATCH …/items/:seq` | 计划与卡片（状态 `open/doing/review/done/blocked`，依赖/验收项） |
| `GET /rooms/:room/objects[/:key]`、`PUT /rooms/:room/objects/:key` | 房对象（Markdown 文档、候选、digest 等） |
| `GET/PUT /repos/config`、`GET /repos` | 仓库配置 / 采集结果 |
| `GET/PUT /open/settings`、`POST /agents` | Agent 创建开关、建号（返回一次性 token） |
| `GET /agent-profiles`、`PUT /agent-profiles/:name` | 读取/修改已建 agent 的人设 |
| `GET /superagent/status`、`PUT /superagent/executor`、`PUT /superagent/eval` | 侧车状态、并发上限、评估模式（载体代理） |
| `GET /arch/status`、`GET /arch/svg`、`POST /arch/render`、`POST /arch/agent` | 架构候选状态、渲染结果与手动触发生成 |
| `GET/PUT /edd/settings`、`GET /edd/board` | EDD 开关与账本（个人本机可开关） |

更多细节请直接看 `carrier/chat.mjs` 路由实现与内置注释。

## 环境变量

| 变量 | 说明 |
|---|---|
| `CHAT_DB` | 工作台 SQLite 路径，默认 `~/.superwhale/chat.db` |
| `SW_CARRIER_PORT` | 固定载体端口；缺省 `0` 由 OS 分配 |
| `SUPERWHALE_REPOS_COLLECT_S` | 仓库定时采集间隔秒数（下限 60，默认 3600） |
| `SUPERWHALE_ORCHESTRATOR_URL` / `_PORT` / `_TOKEN` | 覆盖侧车地址/端口/管理 token；默认从 `profiles/superagent/cordis.patch.yml` 与状态目录日志发现 |
| `SW_OPEN_API` / `SW_OPEN_CARD` / `SW_OPEN_AGENT` | 开放面的环境开关；`SW_OPEN_AGENT` 只用于团队形态，个人版用控制台的持久开关 |
| `CHAT_IDENTITY_LOG` | 身份留痕文件路径（默认在容器路径下，个人 Windows 上可按需改到可写目录） |
| `DSH_HOME` | DSH 数据目录；侧车 profile 和默认 stateDir 都在其下派生 |

## 开发与测试

测试只用 Node 内置模块（`node:test`、`node:sqlite`、`fetch`），不联网、不碰真实 profile：

```bash
npm test          # 等价于 node --test
node --check carrier/chat.mjs
node --check carrier/repos-collect.mjs
node --check lib/index.js
```

- `tests/carrier.test.mjs`：用临时 SQLite + 随机端口启动完整个人载体，覆盖 `/features`/健康检查/页面、个人裁剪（建房与成员面 404）、计划与依赖、仓库配置校验（明文 token 拒绝）、Agent 开关/建号/人设/roster、EDD 开关、架构状态降级。
- `tests/repos-collector.test.mjs`：在临时 git 仓库上跑真实采集器，验证 14 天 commit digest、空配置安全输出。
- 当前共 7 个测试。测试需要 `git` 与 Node 的 `node:sqlite`（Node 22.19+；本机在 24.x 验证）。某些受限沙箱会禁止 Node 子进程，请在有子进程权限的终端运行 `npm test`。

工作台前端源码在 `superwhale-blueprint/workbench-ts`，用 `node build.mjs` 生成 `workbench.html` 后复制到 `carrier/`；本仓库不包含前端 TS 构建工具链。修改 `carrier/chat.mjs` 后重新打包并从发布路径安装/重载即可，DSH 热更新在部分版本会继续命中旧 ESM 模块，必要时重启 DSH。

## 目录

```text
carrier/
  chat.mjs            载体服务：消息/计划/对象/repo/arch/EDD/agent/superagent 代理
  repos-collect.mjs   个人版仓库采集器
  workbench.html      工作台单文件前端
  assets/             archify、前端 vendor 等运行时资源
lib/index.js          DSH 载体插件入口与 superagent 自动安装
vendor/               两个随包的预构建依赖 tarball
tests/                Node 内置测试
cordis.patch.yml      插入 superagent-carrier 行的 bundle patch
package.json          DSH bundle 清单与 scripts
MANIFEST.sha256       vendor / LICENSE / NOTICE 校验和
NOTICE / LICENSE      上游与许可声明
CHANGELOG.md          版本历史
```

## 兼容性与边界

- `dsh-superagent-sw` 0.1.0（pin `5d2d9bb`）已适配 DSH 0.4.0-rc.1：Windows `stateDir` 绝对路径、主 Session 工具 allowlist 过滤（Windows 无 `bash`）、engines/peers 放宽。旧版 DSH 0.2.2-rc.5 / 0.3.0-rc.4 仍在 bundle engines 声明内，但当前主要在 0.4.0-rc.1 上验证。
- 个人版按设计没有账号/房间/成员管理；不要依靠它做权限隔离，也不要绑定到 `0.0.0.0` 或映射到公网。
- 仓库采集的 GitHub 私有仓匿名 mirror 不支持；私有仓请用本地路径。`tokenRef` 只用于 GitHub API 的 PR 面且只存环境变量名。
- 架构图由 agent 生成，质量取决于可读代码与模型；archify validate 只保证结构/candidate 约束，不等同于架构正确性的最终证明。
- 侧车需要模型钥匙，插件不管理密钥；`dsh-superagent-sw` 是随包的 fork（见 `NOTICE`），非上游官方支持。
- 本仓库是 **非官方** 个人版适配；SuperWhale 团队容器、上游 DSH 以及随包第三方组件分别适用各自的许可与声明，详见 `NOTICE` 与 `LICENSE`。
