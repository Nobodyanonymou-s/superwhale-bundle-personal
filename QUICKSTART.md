# superwhale-bundle-personal 干净机 Quickstart

目标：未装过 SuperWhale 的机器上，15 分钟内用预构建产物装好并打开个人工作台（右侧 5 卡在）。

1. 准备 dsh（`dsh --version` 确认；`engines.dsh ^0.2.1-rc.4 || ^0.3.0-rc.4 || ^0.4.0-rc.1`——0.3.0-rc.4 与 0.4.0-rc.1 已适配（0.4.0-rc.1 需 Node >= 24.22.3））。`node >= 22.19.0`。
2. 取本包：`superwhale-bundle-personal-0.2.9.tgz`（下载后 `tar -xzf` 即得 `package/vendor/`——reme-lite 与 fork 两件都在包内；`bash verify-release.sh` 可先验 sha）。
3. 两步安装（不要用 git 源装，预构建产物不需 `prepare`）：
   ```
   dsh plugin --profile web add ./vendor/dsh-reme-lite-0.6.0-cf98b76.tgz
   dsh plugin --profile web add ./superwhale-bundle-personal-0.2.9.tgz
   ```
4. 起 web profile（个人版默认 `PERSONAL=1`；数据默认 `~/.superwhale/chat.db`）：
   ```
   DSH_HOME="$HOME/.dsh-sw" dsh --profile web --host 127.0.0.1 --port 0
   ```
   （示例用独立 DSH_HOME 防污染；已有 profile 可省。）日志里找：
   ```
   [superwhale-carrier] 启动 personal=true http://127.0.0.1:<port>/ port=<port> instances=1
   ```
5. 浏览器打开该 `<port>` URL；确认：无房间切换/成员面板（个人裁剪），右侧 5 张卡（项目看板/仓库/archify 等）在，能发一条消息。
6. 仓库卡自动采集（v0.2.1 起随包，无需手工）：工作台设置页「仓库」一节添加仓库（本地路径或 GitHub slug，可选 `tokenRef: env:名字` 引用——明文不入库）后自动采集；`PUT /repos/config` 保存即触发（数秒出数），之后每小时自动采一次（`SUPERWHALE_REPOS_COLLECT_S` 可调）。也可直接 `curl -X PUT <port>/repos/config -d '{"v":1,"repos":[{"id":"my-repo","kind":"local","path":"/abs/path/to/repo"}],"primary":"my-repo"}'`。
7. （可选）@agent 唤起——dsh-superagent 侧车（v0.2.1 起随包；**#231 起默认随包自动装**——web 载体首启即自动完成「建档+装包+机器配置」，下面第一步通常无需手工）：
   - **自动装（#231 起，无需手工）**：起 web profile（第 4 步）后载体首启自动建专用 profile `superagent` 并装入 fork（`vendor/dsh-superagent-sw-0.1.0-5d2d9bb.tgz`）+ 代写机器配置（stateDir 缺省 `~/.superwhale/superagent-state/orchestrator`、webserver `127.0.0.1:3180`）。装过即跳过（幂等）；失败不拦载体启动（日志一行 `⚠ #231 自动装…失败`）。手工兜底（自动装失败时）：
     ```
     dsh --profile superagent --from-default-profile web --dump-config >/dev/null
     dsh plugin --profile superagent add ./vendor/dsh-superagent-sw-0.1.0-5d2d9bb.tgz
     ```
   - 要改机器配置（stateDir/端口）：编辑 `$DSH_HOME/profiles/superagent/cordis.patch.yml` 对应条目整块覆写。**注意**：新建档模板是封闭空数组 `[]`——把 `[]` 原地替换成条目列表，直接在 `[]` 后面接块式条目会让侧车起不来（YAML「document separator」解析错；自动装即按安全写法代写）：
     ```yaml
     - id: webserver
       config:
         host: 127.0.0.1
         port: 3180
     - id: dsh-superagent
       config:
         stateDir: <绝对路径，如 ~/.superwhale/superagent-state/orchestrator>
     ```
   - 前置：`export DEEPSEEK_API_KEY=…` 等模型钥匙（fork 用宿主默认模型）。
   - 个人版「新建 agent」入口默认关。开启：打开工作台顶栏 **`⚙ 控制台` → Agent → 勾选「启用 Agent 创建（@agent 唤起）」**，立即生效（无需重启/环境变量）；随后在同一处点「＋ 建号入册 general」建 agent `dsh`（或 `curl -X POST <port>/agents -d '{"name":"dsh","preset":"standard","room_id":"general"}'`）——**回包里的 `token` 只显示这一次**（这就是 agent 的票）。
   - 把 token 存成文件（600 权限）后起侧车（连的载体=上面 web 的实际端口；**带 `SW_SA_PANEL=1`——管理面板 API 的挂载开关，不带则 `/orchestrator/api/*` 一律 404**）：
     ```
     printf '%s\n' '<上面回的 token>' > ~/.superwhale/dsh-agent.token && chmod 600 ~/.superwhale/dsh-agent.token
     SUPERWHALE_URL="http://127.0.0.1:<载体端口>" SUPERWHALE_TOKEN_FILE=~/.superwhale/dsh-agent.token SW_SA_PANEL=1 \
       dsh --profile superagent --host 127.0.0.1 --port 3180 --no-open &
     ```
   - **配房间源（必经——不配则 `@dsh` 不会派单**：房间源缺省 `router:"router"` 对不上 `@dsh` 寻址，消息被静默跳过、派单不发生）：面板 `PUT http://127.0.0.1:3180/orchestrator/api/settings/source:room`（带 `x-orchestrator-request: 1` 头）载荷 `{"value":{"enabled":true,"config":{"room":"general","router":"dsh","prefix":"","humans":"master","dispatchers":[{"id":"master"}],"requireTicketAuth":true,"reconnectSeconds":3}},"revision":0}`。
   - 验证：房里 `@dsh 帮我 …` 发出后几秒内 `dsh` 会接活回帖（E2E 链路读数见 NOTICE §随包-2；侧车日志 `dispatch-audit … "decision":"admitted","reason":"dispatcher_whitelist"` 即派单生效）。提示：`@dsh` 后无 dispatch-audit 行=房间源没配（上一条必经）；出现「点名未接」=侧车没起或没配好；侧车日志在 `$DSH_HOME/logs/web.log`。
   - **#235 人设 / 系统提示词 agent**：在 `⚙ 控制台 → Agent` 建号表单填「人设 / 系统提示词」再建号（已建 agent 可在同一处列表里保存设定）。之后：① 直接 `@<agent名> …`——superagent room source 会识别该 agent，工单 worker 的系统提示追加其 persona；② 也可以 `@dsh` 让 superagent 从候选的 `available_workers` 里选一个已注册 persona agent 作为本票 worker。回帖仍由侧车账户 `dsh` 发出，权限/报告规则不变。

## 8. 架构图（按配置仓 · agent 绘制）

- 顶栏 ⚙ 控制台 ·「仓库」一节添加/修改仓库（`primary` 即「用于架构图」）并保存后，载体自动向 `@dsh` 发一条 `[arch-gen]` 任务（前提：已配置 `dsh` agent 与 superagent 侧车、房间源已按 §7 配好）；agent 只读仓库、先跑 archify validate，再 PUT `general/arch-candidate-<仓id>`（`by=dsh`）。完成后架构卡自动刷新。
- **不再用规则启发式**：`repos-collect.mjs` 不再自动生成结构图。启动时若已有仓库配置但只有旧 `repos-arch-gen` 稿（或无稿），启动 12s 后自动补触发一次 agent；旧启发式稿在触发成功后清除。
- 不重复触发：已有 agent 稿且仓库配置未变时，保存/启动都不必重画；控制台每仓的「agent 生成」按钮可手动重画（同仓 20s 冷却）；架构卡显示「架构图：agent (dsh) 绘制 / 旧规则启发式（待 agent 重画）」。
- 若 superagent 未连接或没有 `dsh` agent：配置照常保存、采集照常跑；保存提示会写明「架构图：未触发原因」，配置好侧车后点「agent 生成」重试即可。
- 已知边界（如实）：agent 画的是基于目录/README/关键文件的结构图，不是全仓语义证明；GitHub 仓能否读取决于 agent 可访问的克隆/工作区，建议先用本地绝对路径。

## 验收记录模板（B4）

- 测试人（是否参与过本项目）：__________
- 开始/结束时间（CST）：
- 总耗时（目标 ≤15 分钟）：
- 卡点/报错原行：
- 右侧 5 卡截图/读数：
- dsh 版本 / OS / node：
