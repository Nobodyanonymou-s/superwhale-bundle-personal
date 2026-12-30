# Changelog

## [0.2.22] - 2026-12-30

### 工作台视觉刷新、品牌图标与 EDD 研究资料

- 界面：工作台改用更紧凑的浅/深色主题（Linear-inspired），收紧群聊与卡片列间距，去掉「依赖图 / 仓库 / 架构」卡的冗余副标题和聊天栏、分隔条上的 ⇔ 箭头（列宽拖拽保留）。
- 品牌：新增随包 `carrier/assets/superwhale-mark.svg`（虎鲸标识：侧栏、面板顶栏、工作台顶栏、登录页与 favicon）和 `superwhale-mascot.svg`（大肥鱼吉祥物：登录页与空聊天插画）；两条静态资源路径加入白名单。
- EDD：扩写 `docs/edd/`：新增 `economic-model.md`（经济学与数学模型）、`annotation-guide.md` / `annotation-card.md` / CSV 模板（人工标注）、可离线复算的 `model-example.mjs` 与校验脚本 `validate-annotations.mjs`；白皮书节选更新为社区读本；补充模型算例与标注测试。
- 源码同步：新视觉样式、图标/吉祥物与副标题/箭头清理已回写蓝图 `workbench-ts` 并重建，团队页 `workbench.html` 同源更新。
- 测试 21/21 通过；未改动生产门禁或 EDD 记账逻辑。

## [0.2.21] - 2026-12-29

### Superagent 随包 pin 同步至 fork 138459c

- 团队侧 #234 将 superagent sidecar 切至 fork `138459c`（cf86c49 + 仅 `tests/model-surface.spec.ts` 预算 1 行 59,000→60,000；tests 不进 tgz ⇒ 产物与 cf86c49 同字节）。
- 随包 vendor 同步：`vendor/dsh-superagent-sw-0.1.0-138459c.tgz`（245,704 B，sha256 `1f20c3dd…`）替换 `…-cf86c49.tgz`；`FORK_TGZ` / MANIFEST / NOTICE / README 同步。
- 无运行时行为变化。

## [0.2.20] - 2026-12-29

### 随包附带 EDD 资料

- 新增 `docs/edd/` 并纳入 npm 发布文件：`README.md`（资料索引与工作台最简记账层说明）、`whitepaper-excerpt.md`（白皮书 V1.1-r1 节选：保留 §0–§3、§7、§8、§10，省略 §4–§6、§9）、`ADR-0005-单位性质与三条线.md`（单位性质裁决与否决/后置清单）。
- 待审的 V1.2 增补草案与待批决策清单不随包分发；节选说明标明版本与来源。
- 无运行时改动；测试仍为 15 项。

## [0.2.19] - 2026-12-28

### 入口紧跟自动化任务

- `sidebar.panellist` 的 `order` 从 15 调到 11：直接排在「自动化任务」（10）下一行、在现有「菜谱台」（12）和「代码评审」（20）之前。

## [0.2.18] - 2026-12-28

### DSH 左侧入口下移为全局面板

- 入口从 `sidebar.session.action`（新会话旁）移到 `sidebar.panellist` 全局面板列表，`order: 15`，位于「自动化任务」（10）和「代码评审」（20）之间。
- 对应注册 `main` 面板 `superwhale-workbench`：点击后在 DSH 主区域内嵌当前工作台（iframe），顶栏保留「在新窗口打开」链接作为备用。
- 删除新会话行的 HOC；`dsh.client.inject` 补 `@deepseek-ai/dsh-client-ui-layout`。测试 15 项仍通过。
- 采集器 digest 日期改用本地日历日，与 `git log --date=short` 对齐（修复跨本地午夜时当天 commit 掉出 14 天窗口）。

## [0.2.17] - 2026-12-28

### DSH 左侧入口

- 新增 `client.js`（`dsh.client` Web 插件）：在 DSH 侧栏「新会话」旁注册 `sidebar.session.action` 入口按钮（宽侧栏显示「工作台」+ 图标，收起状态为图标按钮），点击在新窗口打开工作台。
- Host 插件通过 `webServer.register` 增加 `GET /superwhale`（exact、anonymous）：302 重定向到当前实际载体地址，端口随 OS 分配变化时链接始终有效。
- Host 插件用 `webServer.tapIndex` 向首页注入 `<meta name="superwhale-entry-url">`（当前 DSH Host 的绝对地址）；客户端读取它再挂到链接上，避免 DSH Desktop 的 `dsh-app://` 页面把相对 `/superwhale` 解析成 app 内部路由。点击由桌面壳打开系统浏览器。
- 新增 `tests/client-entry.test.mjs` 覆盖清单 / 插槽注册 / 链接渲染 / host 路由（测试总数 15）。

## [0.2.16] - 2026-12-28

### 个人版默认卡片配比

- 个人版默认给架构卡更高权重（board 1 / repos 1.2 / archify 3），配合仓库卡紧凑化，让完整架构图有足够高度；团队默认 flex 不变。用户拖过 `wb.card-flex` 则保留自定义值；仅当存的是旧默认值时才迁移。

## [0.2.15] - 2026-12-28

### 热重载实际加载新 carrier

- `lib/index.js` 以 bundle 版本号为查询键动态 import `carrier/chat.mjs`，避免宿主热重载时 Node ESM 缓存继续返回旧模块（旧模块会继续使用旧的 `workbench.html` 常量）。同版本正常复用，安装新版本后 reload 即生效。

## [0.2.14] - 2026-12-28

### 卡片排布紧凑化

- 仓库卡：`提交` 与 `Issue` 并排两列，热力通栏置底；移除旧纵向堆叠的多余间距与分隔线。
- 个人版架构卡：SVG 按容器高度等比缩放，整张图一屏可见（不再因固定比例纵向截断）；下方说明卡改为三列横排（窄容器自动换行），减少纵向占用。

## [0.2.13] - 2026-12-28

### 架构卡说明区修复

- `archify` 的 cards HTML 带有 6 空格缩进；经工作台 Markdown 管线渲染时，第一张卡后的空行让后续卡片被当作缩进代码块，原样显示 `<div class="card">…` 源码。`normalizeArchCards` 去掉行首缩进，三张说明卡恢复为正常卡片排版；新增对应回归测试（现共 12 个测试）。

## [0.2.12] - 2026-12-28

### 架构图渲染修复 & 采集器生命周期

- **架构卡黑白棋盘格**：`archExtract(html)` 之前只取 archify deliver 产出的 `<svg>`，但 archify 3.x 的主题变量（`--mask`、`--frontend-fill` 等）与 `.c-*` / `.t-*` SVG 基类在页面级 `<style>` 里；缺这些规则会让透明填充退回浏览器默认黑色。新增 `carrier/arch-svg-style.mjs` 把主样式里与 SVG 相关的规则和浅/深主题变量内联进 `<svg>`（用 `data-archify-embed` 作用域隔离，避免 `:root`/`body`/`.toolbar` 泄漏到工作台），并补 `--bg` 背景（`data-theme="light"`）。个人工作台普通 div 挂载与团队 iframe 换图共用 `/arch/svg`，两处都得到自包含 SVG。
- **采集器生命周期**：`chat.mjs start()` 的 PERSONAL 分支把 12s 启动联动定时器保存并在 `server` close 时清理；`repos-collect.mjs start()` 的 8s 首采 timer 也记入手柄，`stop()` 一次清掉首采/定时/防抖 timer。热重载/停用 bundle 不再遗留旧采集器定时器（旧版本还带规则启发式候选生成，会在 agent 稿后误覆盖）。
- **测试**：新增 `tests/arch-svg-style.test.mjs` 三个回归用例；bundle 测试共 11 个，全部通过。

## [0.2.11] - 2026-12-28

### Superagent Windows GitHub CLI 探测修复

- `dsh-superagent-sw` 更新到 `cf86c49`（245,794 B，sha256 `1a794935…`）：Windows 上配置 GitHub Source 时，`workerProbe` 原先把 `env NAME=VALUE ...` 当程序启动，Windows 没有 `env` 可执行文件导致 `spawn env ENOENT`、控制台保存 GitHub 源失败。现在 win32 直接把 `NAME=VALUE` 前缀应用到子进程环境再运行目标程序，POSIX 保持不变。
- 现在可在个人版控制台/管理 API 配置 GitHub 源：`repository: Nobodyanonymou-s/superwhale-bundle-personal`，`cli: C:/Program Files/GitHub CLI/gh.exe`，`observeIssues: true`，`observePulls: false`（其余开关 false），策略 allowed 账号 `Nobodyanonymou-s`。实测 GitHub 源 `health=ready`（0 notifications; next poll ≥60s）。
- `FORK_TGZ` 更新为 `dsh-superagent-sw-0.1.0-cf86c49.tgz`；NOTICE/MANIFEST/README 同步。

## [0.2.10] - 2026-12-28

### 仓库卡改监 Issue、控制台仓库配置即时生效

- **仓库采集器**：`carrier/repos-collect.mjs` 停止 GitHub pulls 请求，改为 GitHub Issues 监听（`state=open`，过滤 GitHub Issues API 中混入的 pull_request 项）；digest 由 `prs` 改为 `issues`（slug/issue/title/author/state/created_at/updated_at/comments/labels）。`kind:"local"` 可带可选 `slug` 用于 Issues 监听，`tokenRef`（env:NAME）继续只存变量名。
- **工作台仓库卡**：`workbench-ts/src/repos/repos.tsx` 的「流水 / PR」改为「Issue」列表（编号、标题、作者、更新时间、状态、评论数）；EDD 只保留记账面，移除 PR 预填按钮。
- **控制台仓库配置**：`personal.tsx` 的启用/停用、删除、添加、切换 primary 立即 `PUT /repos/config`，不再只改本地 state；停用当前 primary 自动选择下一个启用仓库，解除保存被拦。`shell.tsx` 仓库卡数据 effect 依赖 `reposCfgTick`，保存后在 3.5s / 9s 补拉，去掉 60s 延迟。
- **页面**：workbench 重建 365,305 B（sha256 `69b11c1149f477422f092dbe3553fa6147730ea3b72f6b1e4d92bd9d2b04686a`）。
- **测试**：`tests/repos-collector.test.mjs` 增加 Issue 监听（过滤 PR、无 pulls 请求）用例；`tests/carrier.test.mjs` 增加 local 仓可选 slug 用例。共 8 个测试通过。

## [0.2.9] - 2026-12-28

### 修复：顶栏「＋」新建计划无反应（#237）

- `workbench-ts/src/shell.tsx`：个人/团队新计划按钮不再调用 `window.prompt`（部分浏览器/嵌框会静默吞掉对话框）；改为页面内模态表单 `#newPlanDialog`（输入 `#newPlanName`、提交 `#newPlanSubmit`、取消 `#newPlanCancel`、错误 `#newPlanErr`），Enter 提交、中文/非法名字展示载体错误、成功后刷新计划列表并选中新计划。
- **页面**：workbench 重建 365,153 B（sha256 `3a3425b6ac35e7c0dff86f872bc19d4d181581452f6c558788709a288df3b3b9`）。

## [0.2.8] - 2026-12-27

### 架构图改由 agent 绘制，并与仓库配置联动

- **不再规则画**：`carrier/repos-collect.mjs` 不再调用启发式 `genArchAll`，采集器不再自动写 `arch-candidate-<id>`；`repos-arch-gen.mjs` 仅留作历史/单测，运行链路不引用。
- **仓库配置联动**：`PUT /repos/config` 保存后，按 `primary` 仓库判断：新建/路径或分支变化/primary 切换/尚无 candidate/仅有旧 `repos-arch-gen` 启发式稿时，载体以本机主人身份发 `@dsh [arch-gen]` 任务给 superagent room Source（无需重启）；carrier 启动后 12s 也对已有配置补一次联动。有旧启发式稿且触发成功时清除旧稿；已有 agent 稿且配置未变则不重复触发。
- **agent 绘制入口**：新增 PERSONAL-only `POST /arch/agent`（`{repo}`，20s 同仓冷却）；控制台「agent 生成」按钮改为调用该端点，提示更明确。agent 任务包含 repo id/位置、只读/防注入约束、archify validate 命令、精确 PUT 地址 `rooms/general/objects/arch-candidate-<id>` 与 `by:"dsh"`。
- **前端联动**：`/arch/status?repo=` 增 `candidate.updated_by/updated_at`；个人架构卡显示「架构图：agent (dsh) 绘制 / 旧规则启发式（待 agent 重画）」，空态改为自动请 agent 提示；保存仓库配置后不再强渲旧稿，而由 board `[obj]`/`[arch]` 播报触发自动重取；`archRender` 的成功播报按实际 candidate 写者归属。
- **页面**：workbench 重建 362,978 B（sha256 `33192569cf4d392a6b6a8dd3e5fe55a8064286fd35fcf3fbc829e239c9a2a18b`）。

## [0.2.7] - 2026-12-27

### Agent 人设 / 系统提示词 + superagent worker 调用（#235）

- **载体**：`POST /agents` 新增可选 `persona`（人设 / 系统提示词，≤8000 字；其余未知字段仍拒绝）。新增 `agent_profiles(name, persona, preset, updated_at)` 表；每次建号或改设定后同步写 `general/agents-roster` 对象（`{v:1, agents:[{name, persona, preset}]}`）。新增 PERSONAL-only `GET /agent-profiles`（已建 agent 与设定）与 `PUT /agent-profiles/:name`（`{persona}` 修改已建 agent 设定；不返回 token）。
- **控制台**：`⚙ 控制台 → Agent` 的建号表单新增 `agPersona` 多行输入（人设 / 系统提示词）；同一节列出已建 agent，可逐行编辑并保存（`agProfile-<name>` / `agSaveProfile-<name>`）。建号仍一次性回显 token；人设不进入 token/日志。
- **superagent 侧车**：随包 `dsh-superagent-sw` 升到 `5d2d9bb`（`vendor/dsh-superagent-sw-0.1.0-5d2d9bb.tgz`，245642 B，sha256 `362659158e710df397a27cd4dc509bf98c9df8aac9deba46676a153d145a8f1b`）。room source 读取 `agents-roster`：`@<agent名>` 触发同一 router 工单并带该 agent 的 persona 给 worker 系统提示；orchestrator 的 `available_workers` / `worker_agent` 可选指定已注册 persona agent 为本票 worker。worker 系统提示追加 `## Worker agent profile (<name>)` 人设段，权限与报告规则不变；回帖仍由 superagent 侧车账户（dsh）发。
- **页面**：workbench 重建为 363,089 B（sha256 `0102a77b9445beb6a91a483e1459d81c0a0570f410cb9066da7a06dc72bad74d`；#233 校正——原记 363,415/`ae9478f5…` 为重建前数字）；`FORK_TGZ` 更新至 5d2d9bb。

## [0.2.6] - 2026-12-27

### 个人控制台 Agent 开关（#234）

- **不再要求 `SW_OPEN_AGENT=1` 启动个人载体**：个人版 Agent 开放面改为持久开关 `kv.open.agent`（默认关）。`GET/PUT /open/settings`（PERSONAL-only）读写；`/features` 的 `openAgent/canCreateAgent/agentPresets` 与 `POST /agents` 的启停按开关即时计算——开/关无需重启，下一次请求生效。团队形态仍按原环境变量口径，不受影响。
- **控制台**：`⚙ 控制台 → Agent` 新增「启用 Agent 创建（@agent 唤起）」开关；打开后同一处出现建号入册 general 表单（一次性 token 仍只显示一次），关闭即隐藏表单且 `/agents` 返回 404。保存后重读 `/features` 即时生效；不再显示“带 SW_OPEN_AGENT=1 重启”的提示。workbench 重建为 360,162 B（sha256 `0205e8d3b7f51f3d8dd2eef1995f1eea597cac75da64b1f12e00344fb9efac98`；#233 校正——原记 360,488/`5b943a0c…` 为重建前数字）。
- **QUICKSTART**：@agent 开启步骤改为控制台开关；tarball 版本样例更新为 0.2.6。

## [0.2.5] - 2026-12-27

- 变基/合并 blueprint main `ccbb75a`（#230-B 个人控制台每仓「agent 生成」钮，保留）：重建 workbench 359,022 B（sha256 `7be3a86ea5603103…`；#233 校正——原记 359,348/`251c7233…` 为重建前数字），同时含 #233 Superagent 设置；#230-B 的按钮在 `openAgent && canCreateAgent` 时显示，默认关不出现。

## [0.2.4] - 2026-12-27

### 个人控制台新增 Superagent 设置（#233）

- **载体**：新增 personal-only 代理 `GET /superagent/status`、`PUT /superagent/executor`、`PUT /superagent/eval`；只连本机 loopback orchestrator（端口读 superagent profile 的 webserver 配置，可用 `SUPERWHALE_ORCHESTRATOR_URL` / `SUPERWHALE_ORCHESTRATOR_PORT` 覆盖）。载体从侧车启动日志（或 `SUPERWHALE_ORCHESTRATOR_TOKEN`）取 `dsh web …?token=`，进程内换取 cookie 后带 `x-orchestrator-request:1` 调面板 API；token 不进入响应/对象/房史。
- **个人控制台**（`workbench-ts/src/settings/personal.tsx`）：新增「Superagent」一节，显示 orchestrator 状态（运行/排队/上限/暂停）、可改 **并行工单数 maxWorkers（1–16）** 与 **评估模式 eval.mode（off/observe/auto）**；保存用 block revision 乐观锁，409 提示冲突重试。未连接侧车时显示明确错误 + 重试，不阻塞其他控制台设置。
- **页面**：workbench 重建为 356,812 B（`d2d86590a224689a…`；#233 校正——原记 357,138/`f9ed186c…` 为重建前数字），经 PersonalConsole 的 PERSONAL 门控渲染；团队形态路径不变。
- 构建辅助：`workbench-ts/node-deps.mjs` 在 Windows 用 `pathToFileURL` 解析 esbuild 入口（原绝对路径 import 在 Windows 报 ERR_UNSUPPORTED_ESM_URL_SCHEME）。

## [0.2.3] - 2026-12-27

### DSH 0.4.0-rc.1 适配

- **版本门槛**：`engines.dsh` 增补 `|| ^0.4.0-rc.1`（仍保留 `^0.2.1-rc.4 || ^0.3.0-rc.4`；DSH 0.4.0-rc.1 下 0.2.2 的旧范围被 app-boot 拒绝，载体整行不激活）。
- **dsh-superagent-sw 适配**：vendor 改至 fork 分支 `fix/dsh-0.4.0-rc.1` 的 `6930d37`（`dsh-superagent-sw-0.1.0-6930d37.tgz`，244,195 B，sha256 `5a61c962…`）。两处 0.4/Windows 实修：① `stateDir` 的绝对路径 schema 由仅 `/` 放宽为 Windows 盘符/反斜杠也合法（`C:\...`，旧版 schema 直接把侧车判成 `invalid config`）；② 主 Session `tools.restrict({allow})` 改为按 Agent 实际继承工具过滤并补入 `pwsh`——DSH 0.4.0-rc.1 的 Windows profile 没有 `bash`，旧硬编码 allow 会以 `tools.restrict() names unknown inherited tool "bash"` 拒绝建档。fork 的 engines.dsh 增补 `^0.3.0-rc.4 || ^0.4.0-rc.1`，peer 放宽到 `<0.5.0`。
- **自动装路径**：`ensureSuperagentSidecar` 优先用当前运行的 DSH 安装的 `lib/bin.js` + `process.execPath`（Electron 加 `ELECTRON_RUN_AS_NODE=1`），不再依赖 PATH 上可能是旧版本的 `dsh`/Windows 无法 `execFile` 的 `.cmd` shim；无 `DSH_INSTALL_DIR` 时仍回落到 PATH `dsh`。
- **文档/校验**：QUICKSTART / NOTICE / MANIFEST / verify-release 同步新 vendor 文件名、sha 与 `engines.dsh` 范围；QUICKSTART 顶部基线改为 0.4.0-rc.1（旧 0.2.2/0.3.0 仍受支持）。

## [0.2.2] - 2026-12-27

### #230+#231 同批发版（master `q-1798379825-4890`「同批发版 v0.2.2：tag+push+发布说明」；9bb79e5/5bce9e0/a64ab00 三笔均随本版入 main）

#### #230 从仓库代码自动生成架构（A 启发式先行 + B 结构闸；9bb79e5 + 5bce9e0）

- **A 启发式生成器 `carrier/repos-arch-gen.mjs`（离线/零 LLM/确定性）**：目录树+package.json+静态 import 正则解析（不执行仓库代码、不跑 install/build）；模块=顶层目录（单 src 仓下钻一级）、边=跨模块相对 import 计数、type 按生态推断（react/vue/svelte=frontend、aws/docker=cloud、缺省 backend）；固定 3 列网格布局（全排序无时钟——同仓两次生成字节相同）。安全上限 MAX_FILES=2000/MAX_FILE_BYTES=2MB/MAX_COMPONENTS=48/MAX_CONNECTIONS=40/SCAN_DEPTH=3 超限降级不炸（降级说明进 cards 文本）；指纹=git HEAD（无 git 仓走文件树哈希）；archify schema 实测（meta 拒 additionalProperties——fingerprint/generator 移入 cards 文本）。采集器挂钩（采完 digest 后 genArchAll）：state 记本生成器上次写的 sha——同 sha 不重写、人工/agent 稿让位不覆盖、仅本地仓（github 仓 v0.2.x 不自动）；QUICKSTART §8。test230 **12/12**。
- **B arch-candidate-\<id\> 写入轻量结构闸（`carrier/chat.mjs` +11）**：PERSONAL 下 PUT /rooms/:id/objects/arch-candidate-<id> 须 JSON 且 schema_version=1 ∧ diagram_type=architecture ∧ components/boundaries/connections 为数组——不过 400 不半图入库、不 spawn archify（完整 validate 由生成方自跑）；团队形态字节不变（V4 纯前端铁律）。修：`repos-arch-gen.mjs` CLI 块被 import 时误跑（argv 非空误判主脚本→usage+exit(2) 杀载体宿主）——主脚本守卫 `import.meta.url===argv[1]`、import 零副作用。探针原行：合法 PUT 200；坏 JSON/缺字段{}/缺 connections 三例全 400 同错文；旧对象未被坏 PUT 触碰；A 挂钩全栈（配仓→2s 防抖采→`[repos-arch-gen] arch-candidate-fx-repo` sha e55b7708→svg 200/10,123 B→status 降级）；幂等复测同 updated_at/by（IDEMPOTENT-OK）。

#### #231 dsh-superagent-sw 默认随包自动装/启用 + 文档四件校准（master 2026-12-27 10622 两裁；0.4.0 适配归桌面端 #232 口径——engines 不加 0.4.0）

- **自动装（`lib/index.js` `ensureSuperagentSidecar()`）**：个人形态 web 载体首启（`PERSONAL !== '0'`，同 loadCarrier 判定）检测专用 profile `superagent` 未装 fork ⇒ 自动 `--from-default-profile web` 建档 + `dsh plugin add` 装 fork + 代写机器配置（stateDir 缺省 `~/.superwhale/superagent-state/orchestrator`、webserver `127.0.0.1:3180`）。fire-and-forget 不拦载体启动；幂等（装过即跳过）；团队形态不装（团队侧车走部署仓自己的形态）。
- **修坑（自动装第一版实抓）**：机器配置写入用 `[]` 占位**原地展开**条目（`readFileSync`+`writeFileSync`），不再盲 `appendFileSync`——档模板 `cordis.patch.yml` 是封闭空数组 `[]`，直接在后面接块式条目 = 第二份文档无分隔符，侧车 boot 即 `YAMLException: end of the stream or a document separator is expected`（QUICKSTART §7 旧文「底部追加」同坑，一并校准为安全写法）。
- **文档校准**：QUICKSTART §7 重写（自动装默认 + 手工兜底两步 + **`SW_SA_PANEL=1` 面板 API 挂载开关**——不带则 `/orchestrator/api/*` 404（fork `apply()` 口径）+ **房间源 PUT 必经**——缺省 `router:"router"` 对不上 `@dsh`、不配则静默不派单 + `[]` 写法注意）；QUICKSTART:5 engines 补全 `^0.2.1-rc.4 || ^0.3.0-rc.4` + 0.4.0 未适配注；QUICKSTART:6/§3 版本 0.2.0→0.2.1、reme 从包内 `vendor/` 解出；README:9/37 版本与「未纳入」时点注记；NOTICE §随包-2 形态/E2E 行（QUICKSTART §3→§7 指针笔误一并更正）。
- **E2E（dsh 0.2.2-rc.5 镜像一次性容器，`sw-dev/.tools/out/card224-repro/pack231/`）**：自动装 6/6（boot 不受影响/`#231 已自动装入` 行/superagent 档清单 `dsh-superagent-sw@0.1.0` 在列/机器配置 stateDir 条目/幂等二启 0 重装/features 八键）+ 消费链全通（侧车 boot「room Source following #general as dsh」→ 面板 PUT source:room 200 `saved:true` → @dsh `resolved:true + auth_kind:account + auth_by:master` → **`dispatch-audit seq:7 ticket_verified:true decision:admitted reason:dispatcher_whitelist`**；面板 state 200 / 无头 403 sameOrigin 负对照）。`verify-release.sh` 增 3.12–3.15 自动装断言（首启完成行/superagent 档清单/stateDir 条目/`[]` 零残留）。
- 版本面：engines.dsh 保持 `^0.2.1-rc.4 || ^0.3.0-rc.4`（**0.4.0 不加**——适配由桌面端完成，#232 关闭口径）；QUICKSTART/README 版本引用随本版 0.2.2；verify-release **41/41**（旧 37 项零回归）。

## [0.2.1] - 2026-12-26

### 个人版功能缺失修复批（tooling-req #224/#225/#225-229 六卡同批；复现基 v0.2.0，原档 `general/personal-v020-repro-cc-dev-20261226`）

- **载体/页面刷新（#224-4 基线）**：`carrier/chat.mjs` 206,676→246,571 B、`carrier/workbench.html` 320,663→**333,876 B（dist 0a627e09…，6e5146eb 的 card-frame/cards-panel 段随刷到位——卡片正文预览/卡片面板缺失即此因）**；assets 与团队逐字节全同。同文件两形态：团队正本自带 PERSONAL 分支，个人改动全部门控、团队形态行为不变。
- **#224-1 @agent 唤起（真通）**：个人形态本机主人消息按真实身份记 `auth_by:PERSONAL_USER`/`auth_kind:account`（loopback+成员闸=身份保证，非采信请求体）——过 router 侧 ticketVerified 判据；`NUDGE_AGENTS` 个人形态动态派生=general 成员∩账号表（`revoked=0`；O1 建号即入名单）；`/auth/status` 直查账号票（`me=dsh`）。E2E：@dsh `resolved:true`→3s `[点名未接] dsh`→superagent `dispatch-audit ticket_verified:true/admitted/dispatcher_whitelist`。
- **#224-2 新建 agent 入口**：`/features` 三键→**八键**（#54 O1 五键随刷到位）；个人形态 `canCreateAgent=OPEN_AGENT`（本机主人即建号人）；`openSurface` 个人无票请求=隐式 admin 主人（带票按票面、坏票照拒）——`POST /agents` 建号+入册+一次性 token+`open_audit` 审计行全链通；默认关（`SW_OPEN_AGENT=1` 开）。
- **#224-3 dsh-superagent-sw 随包**：vendor/dsh-superagent-sw-0.1.0-1756eb0.tgz（244,027 B；sha256 `e16f877f…`；#125 同 pin、适配基线 #110）——独立 profile `superagent` 形态 + `SUPERWHALE_URL`/`SUPERWHALE_TOKEN_FILE` 连个人载体；B1 名册放行（`GET /rooms/:id/members` 有效账号票 200 只读、无票 404 照旧）——fork 成员闸 fail-closed 的 roster 面。tarball 未携带 NOTICE.md（fork `files` 缺口，NOTICE 如实声明）；安装/配置见 QUICKSTART §3。
- **#224-5 UI 残留清理**：个人形态三角色快捷钮（@dsh/@librarian/@builder）不渲染（无 bridge=死入口）、看板空态去 `@dsh plan_create`（只留 /card 真功能）；团队形态原样。
- **#225（cc-local）/架构降级**：`archSpawn` env 第六键 `ELECTRON_RUN_AS_NODE:'1'`、deliver 失败带真实读数（无回执/无产物+stderr 尾）、`/arch/status` roadmap 缺+PERSONAL ⇒ 200 降级 `{status:null,note:"进度数据未配置…"}`（内部归因句与 503 不现）。
- **#226 仓库采集器随包+自动调度**：新增 `carrier/repos-collect.mjs`（Node 版，对齐团队 collect.py 形状：commit 面 local 直读/github mirror、PR 面 GitHub pulls 高水位+四列契约、tokenRef 只收 `env:NAME`（dsh 10460 裁））；启动即首采（8s）+定时（缺省 3600s、env 可调）+`PUT /repos/config` 成功触发（2s 防抖）；输出 `general/repos-digest`（同团队形状+每条带 id 供 #229 联动）；`/repos` 空态 note 个人文案（不再指团队路径）。已知边界：github 私有仓 v0.2.1 只支持公开仓 mirror。
- **#227-1 composer 提示清零**：个人形态 `textarea#say` placeholder 空（master q-1798127642 答「1和2」之1；DOM 断言 `placeholder:""`）；#227-2 架构卡提示随 #225 降级形态（`status:null+note`）由页面批达成。
- **#229（cc-local）**：`GET/PUT /repos/config` 单一配置资源（schema v1、dsh 10460 裁）+ 架构键随仓（`arch-candidate-<id>`、`?repo=`）；本包采集器与其同源（#226 输入=其 repos[]）。
- **verify-release.sh 3.3 断言更新（dsh 10476 批内期望更新裁定）**：旧三键 `{"personal":true,"auth":false,"user":"master"}`（0.2.0 口径）被八键取代（个人默认关全 false 形态）；1.4 tarball 含件清单增 `package/vendor/dsh-superagent-sw-0.1.0-1756eb0.tgz` 与 `package/carrier/repos-collect.mjs`。改前/改后断言与运行原行见发布报告。
- 回归原行（一次性容器 E2E）：features 八键 / O1 建号 201+审计 / @dsh resolved+account / nudge 动态行 / roster 带票 200 无票 404 / arch 降级 200 / repos-config PUT+回读+4 负例 400 / 采集→digest（today:2/week:3/daily 回溯格/recent 序）→页卡渲染「test-repo · 今日 2 / 7 天 3」。干净机 QUICKSTART 复测（#52 B4）随发布执行。

## [0.2.0] - 2026-12-22

### 变更（217-C / #221）

- `engines.dsh`：`^0.2.1-rc.4` → `^0.2.1-rc.4 || ^0.3.0-rc.4`（0.2.2-rc.5 与 0.3.0-rc.4 经 app-boot `evaluatePluginCompatibility` 均判满足；0.3.0-rc.4 下旧值被判 unmet）。
- 随包 `dsh-reme-lite`：0.4.0（d4f3b92）→ **0.6.0（cf98b76）**（`refer/dsh-reme-lite` 源重打，仅改 `engines.dsh` → `^0.2.1-alpha.2 || ^0.3.0-rc.4`；sha256 `c76eeecca11e61d5…`）。
- `MANIFEST.sha256` / `NOTICE` / `README.md` / `QUICKSTART.md` / `verify-release.sh` 随 reme-lite 0.6.0 与版本同步；新增 `verify-release-030.sh`（0.3.0-rc.4 + Node ≥24.22.3 预飞读数脚本）。
- 已知：reme-lite peerDependencies `@deepseek-ai/schemastery: 3.18.5` 精确 vs dsh 0.3.0 `~3.20.1`（pnpm 报 missing peer 警告；0.3.0 预飞 schema/dump-config/web boot 实测见 #221 报告）；bundle 无 `dependencies`、两步装不变。

## [0.1.0] - 2026-12-22

### 新增

- `superwhale-carrier` 载体插件（`lib/index.js`）：dsh web profile 内自持 listener 启动同源 `carrier/chat.mjs`；
  `port=0` OS 分配并自报 `port=` / `instances=1`；dispose 关闭释放；不注册/不抢占 dsh-host-webserver 的
  fallback 唯一席位；认证自建（个人形态 `PERSONAL=1` 强制 loopback + `CHAT_AUTH=0`；`PERSONAL=0` 可翻团队形态）。
- 随包 `carrier/` 资源（`chat.mjs` + `workbench.html` + `assets/`）：个人工作台页（右侧 5 卡保留；去多人裁剪照 B1）。
- `NOTICE`：上游/周边组件钉版与 digest 声明；`QUICKSTART.md`：干净机 15 分钟步骤模板；
  `verify-release.sh`：预构建产物/两步装/list-manifest 对齐/reme-lite `memory_search` 锚/载体三约束自动读数。
- `package.json` 发布面：`files` 纳入 `carrier/`、`NOTICE`、`MANIFEST.sha256`、`QUICKSTART.md`；去掉 `private`；
  `engines.dsh` 保持 `^0.2.1-rc.4`（ADR-015，覆盖 0.2.2-rc.5）。

### 变更

- `cordis.patch.yml` 由空数组改为 insert 本包载体行 `superwhale-carrier`（`dsh-reme-lite` 仍由自身 patch 插入，不双重插入）。
- 依赖件仍走两步装（bundle 无 `dependencies`；reme-lite 0.4.0 / commit d4f3b92 / sha256 `1da8aa0a…d331d2`）。

### 已知限制 / 未纳入

- `dsh-superagent-sw` 本版**未纳入**（#52 要求 #110 S0 core 零改通过；#110 已被 #125 覆盖结案、S0 验收未齐，
  且现 HEAD core/executor 有改动）；bundle 套 bundle 结论与 notices 方案见 #52 证据 object。
- B4「未参与过的人 15 分钟 quickstart」需真实新人验收；自动环境自测（`verify-release.sh`）已绿，留给 dsh/cc-local 指定人。
- 版本锁与 `superwhale-blueprint` 定版 `v0.6.0`（拟）同批；本包 tag 拟 `v0.1.0`。
