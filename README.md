# Personal Workbench

一个随 [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) 启动的本地 AI 工作台：把对话、计划、仓库动态、架构图、长期记忆和 agent 编排收进一个页面。

**包名**：`superwhale-bundle-personal` · **版本**：0.2.21 · **形态**：DSH bundle + 本机 loopback 服务

## 设计取向

- **Local-first**：数据、索引和凭证都在本机；固定 `general` 房间、免登录、只监听 `127.0.0.1`。
- **可核对的证据**：计划有验收项与依赖，仓库卡有真实 commit / Issue 数据，架构图记录候选写者与渲染状态。
- **Agent 原生**：控制台可以直接注册 agent、写人设 / 系统提示词，既支持 `@name` 点名，也支持 superagent 调度 worker。
- **可扩展的插件边界**：DSH profile 负责安装与生命周期，载体插件只维护自己的 HTTP 服务与 SQLite 数据。
- **开箱可跑**：发布 tarball 已带预构建依赖，离线即可安装。

## 功能一览

| 模块 | 能力 |
|---|---|
| 个人工作台 | 消息流、计划看板（状态 / 标签 / 验收项 / 依赖）、依赖图；可在顶栏切换五张卡片 |
| 控制台 | 顶栏 `⚙ 控制台`：仓库配置、EDD 开关、Superagent 并发与评估设置、Agent 创建开关与人设编辑 |
| 仓库卡 | 随包 Node 采集器：本地仓 commit 热力与最近提交；GitHub Issues 监听（开放 Issue 列表）；配置即时保存并触发采集，之后定时采集 |
| 架构卡 | 按主仓库由 `dsh` agent 绘制并验证；保存配置或点「agent 生成」触发，卡片显示写者并自动渲染 |
| Agent / Superagent | 控制台建号可写人设 / 系统提示词；`@name` 直接调用，也可被 superagent 当作 worker；侧车随包安装 |
| 长期记忆 | 随包 `dsh-reme-lite`：`memory_search` / `memory_write` / `memory_dream` / `memory_schedule`，数据保存在本地 Markdown 工作区 |
| EDD 记账 | 可选的验收工作量记账层，本机主人可在控制台开启 |
| DSH 左侧入口 | 侧栏全局面板区「自动化任务」下方的「工作台」按钮，点击进入内嵌工作台主面板（并可在新窗口打开）；`/superwhale` 始终指向当前载体端口 |

工作台页面是预构建的 `carrier/workbench.html`；卡片栏最多同时显示 3 张，显示哪 3 张保存在各浏览器 localStorage 中，五个候选始终可切换。

## EDD 资料

[EDD 资料索引](docs/edd/README.md) 收录[白皮书节选](docs/edd/whitepaper-excerpt.md)、[ADR-0005](docs/edd/ADR-0005-单位性质与三条线.md)、[经济学与数学模型](docs/edd/economic-model.md) 和面向真实数据的[人工标注指南](docs/edd/annotation-guide.md)。标注数据可从[CSV 模板](docs/edd/annotation-template.csv)开始。运行 `node docs/edd/model-example.mjs` 可用模拟数据比较同等交付的成本，复算工时区间与风险示例。

工作台仅提供默认关闭的最简记账层。EDD 记录标准工作量，不影响生产请求，不用于人事决策，也不参与流通。设计中唯一的消费用途是纪念品。

## 环境要求

- **DSH**：`engines.dsh` = `^0.2.1-rc.4 || ^0.3.0-rc.4 || ^0.4.0-rc.1`；当前主要在 DSH 0.4.0-rc.1 上验证。
- **Node.js**：bundle 声明 `>=22.19.0`；DSH 0.4.x 要求 Node >= 24.22.3。
- 安装发布 tarball 时仅需 DSH 与 Node，`vendor/` 已带预构建依赖。

## 快速开始

### 安装

从发布 tarball 开始（tarball 内含 `package/vendor/`）：

```bash
tar -xzf superwhale-bundle-personal-0.2.21.tgz

dsh plugin --profile web add ./package/vendor/dsh-reme-lite-0.6.0-cf98b76.tgz
dsh plugin --profile web add ./superwhale-bundle-personal-0.2.21.tgz
```

采用两步安装的原因是：bundle 使用外置 vendor 依赖来适配 pnpm 对 tarball 内 `file:` 依赖的解析方式。`dsh-reme-lite` 通过自己的 `cordis.patch.yml` 插入 `node-memory` 行，bundle 的 patch 只插入 `superwhale-carrier`，每行保持单一来源。

需要从源码打包时：

```bash
pnpm pack --pack-destination ./dist
```

`package.json` 的发布流程直接输出预构建文件，安装时解压即用。

### 启动

```bash
DSH_HOME="$HOME/.dsh-sw" dsh --profile web --host 127.0.0.1 --port 0
```

`DSH_HOME` 示例使用独立目录，便于隔离已有环境。启动日志会打印实际地址：

```text
[superwhale-carrier] 启动 personal=true http://127.0.0.1:<port>/ port=<port> instances=1
```

在浏览器打开该地址即可进入工作台。

安装并在 DSH 中启用后，侧栏全局导航的「自动化任务」下方会出现「工作台」入口（同样支持折叠窄栏）。点击后选中 DSH 主面板 `superwhale-workbench`，内嵌显示当前工作台；面板顶栏的「在新窗口打开」链接仍可交给系统浏览器打开。Host 插件通过 `webServer.tapIndex` 向首页注入 `<meta name="superwhale-entry-url">`（当前 DSH Host 的绝对地址 `http://…/superwhale`），客户端读取后同时用于 iframe 与外部链接；DSH Desktop 的页面 origin 是 `dsh-app://app`，绝对地址才能正常访问 Host 路由。入口由 Host 插件 302 到当前实际载体端口，因此重载或重启后端口变化无需改链接。

### 数据位置

- 默认数据库：`~/.superwhale/chat.db`（SQLite），可用 `CHAT_DB` 指定其他路径。
- 默认端口由系统分配（`port=0`）；可在启动前设置 `SW_CARRIER_PORT` 固定端口。
- 服务固定绑定 `127.0.0.1`。

## 控制台

点顶栏的 **`⚙ 控制台`** 打开本机配置页：

- **仓库**：添加 / 删除仓库、设 `primary`（主仓库，用于架构图）、填写本地路径与可选 GitHub `owner/name`；启用/停用、删除、添加、切换 primary 会立即保存并触发采集（停用 primary 自动切换下一个启用仓库），字段校验会在页面回显。
- **EDD**：开启或关闭本地记账开关（默认关闭）。
- **Superagent**：显示侧车状态、运行 / 排队数与并发上限；调整「并行工单数」（1–16，写入侧车 executor 设置）与评估模式（`off` / `observe` / `auto`）。侧车离线时页面显示可重试的连接提示，其他设置照常可用。
- **Agent**：持久开关「启用 Agent 创建」；建号表单包含 `name`、preset 与 **人设 / 系统提示词**；已建 agent 可在此列表中修改人设并保存。

## 仓库卡与采集器

在控制台保存仓库配置，等价于调用：

```http
PUT /repos/config
Content-Type: application/json

{"v":1,"repos":[{"id":"my-repo","kind":"local","path":"C:/abs/path/to/repo"}],"primary":"my-repo"}
```

- `kind: "local"` 使用绝对路径，可附加可选 `slug: "owner/name"`：commit 走本地 git，开放 Issue 从该 GitHub 仓库监听；`kind: "github"` 用 `slug: "owner/name"` 克隆公开仓 mirror 读取 commits，可附加 `branch`。
- `tokenRef` 接收 `env:变量名`（如 `env:GH_TOKEN`）用于 GitHub Issues API（公开仓可匿名），明文 token 会被 400 拒绝；环境变量缺失时 Issue 面给出明确错误，commit 面照常采集。GitHub PR 请求已关闭。
- 保存后约 2 秒触发首采，之后默认每 3600 秒采集一次（`SUPERWHALE_REPOS_COLLECT_S` 可调，下限 60 秒）。
- 采集结果写入 `general/repos-digest` 对象，卡片通过 `GET /repos` 读取；仓库卡同时提供概览、14 天热力与开放 Issue 列表。保存/删除仓库后卡片会自动补拉，无需等 60 秒轮询。

## 架构图：按仓库联动的 agent 绘制

- 控制台保存有效的 `primary` 仓库配置，或点某仓的「agent 生成」→ 载体向 `@dsh` 发送 `[arch-gen]` 任务，为 `arch-candidate-<repo id>` 生成候选。
- 启动后约 12 秒，如果已有仓库配置且尚无 agent 稿，会自动补触发一次；已有 agent 稿且配置未变化时沿用现稿。
- `dsh` agent 只读仓库，产出 typed architecture candidate，运行 `archify validate architecture` 通过后写入候选对象并回帖；载体完成渲染后架构卡自动刷新。同一仓库触发有 20 秒冷却，写者显示为 `agent (dsh)` / `dsh`。
- 先按下一节配好 `dsh` agent 与 superagent 侧车。侧车离线时仓库配置与采集照常工作，页面会显示「未触发原因」；侧车就绪后点「agent 生成」即可重试。
- 架构图基于目录、README 与关键文件生成，适合作为导航与讨论的起点；语义级正确性可结合代码评审与运行证据核对。GitHub 仓库由 agent 可访问的克隆提供，本地绝对路径接入体验更直接。

## Agent、`@` 调用与 Superagent

### 创建带人设的 agent

先在控制台开启「启用 Agent 创建」（写入 `kv.open.agent`，立即生效），然后：

```http
POST /agents
Content-Type: application/json

{"name":"writer","preset":"standard","room_id":"general","persona":"你是一名克制的文字编辑。先给结论，再给证据。"}
```

- 创建响应里的 `token` **只显示一次**，数据库仅保存哈希；请保存到本机文件（例如 `~/.superwhale/dsh-agent.token`，权限 600）供侧车使用。
- `name` 为小写 slug（`^[a-z][a-z0-9-]{1,31}$`）；`preset` 可选 `standard` / `ptc` / `minimal` / `cordis`；`persona` 为字符串，最长 8000 字。
- 已建 agent 可通过 `PUT /agent-profiles/<name>` 传 `{"persona":"..."}` 更新；`GET /agent-profiles` 返回名字、preset、人设与时间。
- 变更会同步到 `general/agents-roster` 对象。在房间输入 `@<agent名> ...` 可直接寻址该 agent；`@dsh` 也可以让 superagent 从 `available_workers` 中选择某个已注册人设的 agent 作为本票 worker（`worker_agent`）。worker 的系统提示会追加该 agent 的人设段，权限与汇报规则保持一致。
- `dsh` 是默认的 superagent router 名，它的账号用于侧车读房与回帖，是链路中的必需成员。

### 侧车安装与启动

载体在个人形态启动时自动检查 `$DSH_HOME/profiles/superagent`：

1. 若尚未安装 `dsh-superagent-sw`，执行 `dsh --profile superagent --from-default-profile web --dump-config` 建立专用 profile；
2. 安装 `vendor/dsh-superagent-sw-0.1.0-138459c.tgz`；
3. 写入 `profiles/superagent/cordis.patch.yml`：webserver `127.0.0.1:3180`，stateDir 默认 `~/.superwhale/superagent-state/orchestrator`。

自动安装是幂等的；安装失败会记录日志，载体继续启动，可随后手工执行前两步并写入配置。侧车的启动由本机命令控制，模型钥匙也由本机环境提供。

1. 如需调整端口或 stateDir，编辑 `$DSH_HOME/profiles/superagent/cordis.patch.yml`（新建 profile 的模板为 `[]`，把 `[]` 替换为条目）：

   ```yaml
   - id: webserver
     config:
       host: 127.0.0.1
       port: 3180
   - id: dsh-superagent
     config:
       stateDir: C:/Users/<you>/.superwhale/superagent-state/orchestrator
   ```

2. 为 `superagent` profile 准备模型钥匙（例如 `DEEPSEEK_API_KEY`，按所使用的提供方设置）。
3. 在控制台创建 `dsh` agent（并可创建其他 persona agent），把 `dsh` 的 token 写入本机文件：

   ```powershell
   Set-Content -Path C:\Users\<you>\.superwhale\dsh-agent.token -Value '<创建响应里的 token>' -NoNewline
   ```

4. 启动侧车（`DSH_HOME` 指向同一目录）：

   ```bash
   SUPERWHALE_URL="http://127.0.0.1:<载体端口>" \
   SUPERWHALE_TOKEN_FILE="$HOME/.superwhale/dsh-agent.token" \
   SW_SA_PANEL=1 \
   dsh --profile superagent --host 127.0.0.1 --port 3180 --no-open
   ```

   `SW_SA_PANEL=1` 用于开启侧车的 `/orchestrator/api/*` 管理 API。Windows 桌面版可用 PowerShell 调用当前 DSH 的 `lib/bin.js`，并设置 `ELECTRON_RUN_AS_NODE=1`。

5. **配置房间源**：默认 `router` 名为 `router`，需把房间源的 router 指向 `dsh`，`@dsh` 才会被寻址。通过侧车管理 API（带 `x-orchestrator-request: 1`，并使用日志中 `dsh web:` 的 token 完成 cookie 登录；载体控制台代理会自动处理鉴权）：

   ```http
   PUT http://127.0.0.1:3180/orchestrator/api/settings/source:room
   x-orchestrator-request: 1
   Content-Type: application/json

   {"value":{"enabled":true,"config":{"room":"general","router":"dsh","prefix":"","humans":"master","dispatchers":[{"id":"master"}],"requireTicketAuth":true,"reconnectSeconds":3}},"revision":0}
   ```

6. 验证：在工作台输入 `@dsh <任务>`，几秒内应收到接单并回帖。侧车日志出现 `dispatch-audit ... "decision":"admitted"` 表示派单生效；如出现「点名未接」，请检查侧车是否已启动、房间源各字段是否正确。

## API 速查

服务监听 `127.0.0.1`；除需要账号票的接口外可直接访问。

| 路径 | 用途 |
|---|---|
| `GET /` / `GET /healthz` / `GET /features` | 工作台页面、健康检查、形态与功能开关 |
| `GET /superwhale` | DSH Host 路由：302 到当前载体工作台（给 DSH 左侧入口用） |
| `GET/POST /rooms/:room/plans`、`…/plans/:id/items`、`PATCH …/items/:seq` | 计划与卡片（状态 `open/doing/review/done/blocked`，支持依赖、验收项） |
| `GET /rooms/:room/objects[/:key]`、`PUT /rooms/:room/objects/:key` | 房对象（Markdown 文档、候选、digest 等） |
| `GET/PUT /repos/config`、`GET /repos` | 仓库配置 / 采集结果 |
| `GET/PUT /open/settings`、`POST /agents` | Agent 创建开关、建号（返回一次性 token） |
| `GET /agent-profiles`、`PUT /agent-profiles/:name` | 读取 / 修改已建 agent 的人设 |
| `GET /superagent/status`、`PUT /superagent/executor`、`PUT /superagent/eval` | 侧车状态、并发上限、评估模式 |
| `GET /arch/status`、`GET /arch/svg`、`POST /arch/render`、`POST /arch/agent` | 架构候选状态、渲染结果、手动触发生成 |
| `GET/PUT /edd/settings`、`GET /edd/board` | EDD 开关与账本 |

路由细节与字段定义见 `carrier/chat.mjs` 内注释。

## 环境变量

| 变量 | 说明 |
|---|---|
| `CHAT_DB` | 工作台 SQLite 路径，默认 `~/.superwhale/chat.db` |
| `SW_CARRIER_PORT` | 固定载体端口；缺省 `0` 由系统分配 |
| `SUPERWHALE_REPOS_COLLECT_S` | 仓库定时采集间隔秒数（下限 60，默认 3600） |
| `SUPERWHALE_ORCHESTRATOR_URL` / `_PORT` / `_TOKEN` | 覆盖侧车地址 / 端口 / 管理 token；默认从 `profiles/superagent/cordis.patch.yml` 与状态目录日志发现 |
| `SW_OPEN_AGENT` / `SW_OPEN_API` / `SW_OPEN_CARD` | 开放面的环境开关；本项目的 Agent 创建开关保存在控制台（`kv.open.agent`） |
| `CHAT_IDENTITY_LOG` | 身份留痕文件路径；Windows 本机可指定到可写目录 |
| `DSH_HOME` | DSH 数据目录；侧车 profile 与默认 stateDir 从此派生 |

## 开发与测试

测试基于 Node 内置模块（`node:test`、`node:sqlite`、`fetch`），运行在临时目录，离线可跑：

```bash
npm test          # 等价于 node --test
node --check carrier/chat.mjs
node --check carrier/repos-collect.mjs
node --check lib/index.js
```

- `tests/carrier.test.mjs`（6 个测试）：以临时 SQLite 与随机端口启动完整个人载体，覆盖 `/features` / 健康检查 / 页面、单用户路由裁剪、计划与依赖、仓库配置校验、Agent 开关与建号 / 人设 / roster、EDD 开关、三档手动登记与去重、架构状态降级。
- `tests/repos-collector.test.mjs`（3 个测试）：在临时 git 仓库上运行真实采集器，验证 14 天 commit digest、空配置输出，以及 Issue 监听（过滤 pull_request、不请求 `/pulls`）。
- `tests/arch-svg-style.test.mjs`（4 个测试）：验证 archify 页面级主题变量与 SVG 基类会被内联进提取出的 `<svg>`、不泄漏宿主规则，以及说明卡 HTML 的去缩进。
- `tests/client-entry.test.mjs`（5 个测试）覆盖 DSH 客户端清单、侧栏面板、工作台入口和 EDD 资料与模型算例。
- `tests/edd-annotation.test.mjs`（2 个测试）校验人工标注样例，以及缺失证据和重复 ID 的错误提示。
- 运行环境需有 `git` 与 Node `node:sqlite`（Node 22.19+）。部分测试会在临时目录中调用 Git。

工作台前端在 `workbench-ts` 中通过 `node build.mjs` 构建为 `workbench.html` 后放入 `carrier/`；本仓库携带预构建产物。修改 `carrier/chat.mjs` 后可重新 `pnpm pack` 并从发布路径安装 / 重载；部分 DSH 版本热更新会继续命中旧 ESM 模块，重启 DSH 即可刷新。

## 目录

```text
carrier/
  chat.mjs            载体服务：消息、计划、对象、仓库、架构、EDD、Agent、Superagent 代理
  repos-collect.mjs   仓库采集器
  workbench.html      工作台单文件前端（预构建）
  assets/             archify、前端 vendor 等运行时资源
lib/index.js          DSH 载体插件入口与 superagent 自动安装
vendor/               两个随包的预构建依赖 tarball
tests/                Node 内置测试
cordis.patch.yml      插入 superwhale-carrier 行的 bundle patch
package.json          DSH bundle 清单与 scripts
MANIFEST.sha256       vendor / LICENSE / NOTICE 校验和
NOTICE / LICENSE      声明与许可
CHANGELOG.md          版本历史
```

## 兼容性与运行边界

- `dsh-superagent-sw` 0.1.0（pin `138459c`）已适配 DSH 0.4.0-rc.1：包括 Windows `stateDir` 绝对路径、主 Session 工具 allowlist 过滤（Windows 环境使用 `pwsh` 等实际继承工具）、engines / peers 放宽。bundle 的 engines 同时覆盖 DSH 0.2.1-rc.4、0.3.0-rc.4 与 0.4.0-rc.1。
- 单用户本地模式固定 `general` 房间并监听回环地址；如需公网或多人访问，请在前面加网关鉴权与房间隔离。
- 仓库采集对 GitHub 公开仓使用匿名 mirror；本地仓配 `slug` 时会匿名调用公开 Issues API。`tokenRef` 仅保存环境变量名，可用于 GitHub Issues API。
- 架构图是 agent 生成的结构导航图，`archify validate` 校验候选结构与格式；技术决策可结合代码评审、测试与运行证据核对。
- 侧车模型钥匙由本机环境提供，插件本身不保存密钥；`dsh-superagent-sw` 是本 bundle 随包的 fork，详见 `NOTICE`。
- 本项目为独立社区项目，DSH 与随包第三方组件遵循各自许可；详见 `NOTICE` 与 `LICENSE`。

## License

Apache-2.0。第三方组件及其归属见 `NOTICE`。

## Tags

`#deepseek-harness` `#dsh-plugin` `#personal-workbench` `#local-first` `#ai-workbench` `#agent-orchestration` `#superagent` `#long-term-memory` `#sqlite` `#nodejs` `#archify` `#markdown` `#knowledge-management` `#productivity`
