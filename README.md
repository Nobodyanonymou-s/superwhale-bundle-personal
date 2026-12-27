**非上游、非官方。** SuperWhale 个人版 bundle：团队页功能 + 去多人裁剪 + 周边插件（`superwhale-bundle-personal`，拼写钉死）。

基于 dsh 0.2.2-rc.5 / 0.3.0-rc.4 的 bundle 机制：清单 = `package.json` 的 `dsh.bundle`，插件行在 `cordis.patch.yml` 集中管理；本包自带载体插件 `superwhale-carrier`（`lib/index.js`，自持 listener、`port=0`、不抢 dsh webServer fallback）与 `carrier/` 静态资源（同源 `chat.mjs` + `workbench.html` + `assets/`）。完整性/版本锁见 `pnpm-lock.yaml` 与 `MANIFEST.sha256`；许可/上游声明见 `LICENSE` / `NOTICE`。

## 安装（两步；预构建产物，不走 git prepare）

```
dsh plugin --profile <p> add ./vendor/dsh-reme-lite-0.6.0-cf98b76.tgz
dsh plugin --profile <p> add ./superwhale-bundle-personal-0.2.2.tgz    # 或目录（预构建 tarball 优先）
```

**为什么不是一步**：bundle 的 `package.json` 刻意不带 `dependencies`——pnpm 对 tarball 依赖里的 `file:` 路径解析到 profile 安装目录而非包内（实测 dsh 0.2.1-rc.4 `dsh plugin add` 必 ENOENT，属 pnpm 对 tarball 依赖的既定行为），所以依赖件随包放在 `vendor/`、装 bundle 前先装 lite。reme-lite 未上 npm（404），故走 tarball 锁 commit+sha256。

`cordis.patch.yml` 只 insert 本包载体行 `superwhale-carrier`；`dsh-reme-lite` 的插件行由其包内自带 patch 插入（bundle 再 insert 同名包会双重插入——实测 schema 出现两行）。启动后看 `dsh` 日志中的：

```
[superwhale-carrier] 启动 personal=true http://127.0.0.1:<port>/ port=<port> instances=1
```

打开该 URL 即个人工作台（`PERSONAL=1` 默认：无多人房间/成员面，右侧 5 卡保留；`PERSONAL=0` 可翻团队形态）。`port=0` 由 OS 分配，日志自报实际端口。数据默认 `~/.superwhale/chat.db`（`CHAT_DB` 可覆盖）。

## 快捷上手

见 `QUICKSTART.md`（干净机步骤 + 计时模板）。

## 校验

```
bash verify-b0.sh        # 旧 B0 记录（历史保留）
bash verify-release.sh   # B2/B3 预构建产物两步装 + list/manifest 对齐 + reme-lite/memory_search 锚 + 载体插件三约束
```

## 读数（#52）

- **B0（dsh 0.2.1-rc.4，2026-12-04/05）**：远端 main `db1360e`；manifest=`package.json`（`dsh.bundle.patch`）；bundle 不嵌套 dependencies；`cordis.patch.yml` 顶层数组[]；vendor+MANIFEST；`verify-b0.sh` 3/3 PASS。
- **B1（2026-12-05，`dcd4ade`→`66424e9` 已合 blueprint main）**：`PERSONAL` 单一来源 + 路由级 404 + 工作台条件渲染；test-personal-mode 36/36、fixtures personal 24/0；生产 general 13/test 8 复核已闭（见 #52 卡）。
- **B2（2026-12-22 定版批）**：reme-lite 0.6.0（cf98b76 / sha256 `c76eeecca11e61d5…`；engines.dsh 并集 `^0.2.1-alpha.2 || ^0.3.0-rc.4`）随包；memory_search 锚；dsh-superagent **未纳入**（#110 S0 未过，见 NOTICE；**此为 v0.2.0 时点记录——v0.2.1 起已随包 #224-3、#231 起默认随包自动装**）；载体插件三约束见 `verify-release.sh` 读数。
- **B3（2026-12-22 定版批）**：`pnpm pack` 预构建 tarball（无 prepare）；装后 `dsh plugin --profile <p> list --json` 与 manifest 对齐；LICENSE/NOTICE/上游 pin 齐。
- **B4**：自动环境自测见 `verify-release.sh`；**「未参与过的人 15 分钟 quickstart」待真实新人验收**（本批不自证，留给 dsh/cc-local 指定人）。

## 读数（217-C / v0.2.0）

- `engines.dsh` 升 `^0.2.1-rc.4 || ^0.3.0-rc.4`（0.2.2-rc.5 与 0.3.0-rc.4 均满足 app-boot `semver.satisfies(...,{includePrerelease:true})`）；随包 reme-lite 升 0.6.0（cf98b76；engines `^0.2.1-alpha.2 || ^0.3.0-rc.4`），MANIFEST/NOTICE/CHANGELOG 同笔更新。
- 0.2.2 镜像 `verify-release.sh` 35/0 + 0.3.0-rc.4/Node24.24 预飞脚本 `verify-release-030.sh` 全绿（见 #221 报告 object）。

## 读数（v0.2.8）

- 架构图改由 agent 绘制并与仓库配置联动：仓库配置保存后自动 `@dsh [arch-gen]`（`POST /arch/agent` 手动重画），采集器不再调用规则启发式 `repos-arch-gen`；`/arch/status?repo=` 回 candidate 写者，架构卡显示「agent (dsh) 绘制 / 旧规则启发式（待重画）」。workbench 362,978 B（sha256 `33192569cf4d392a…`）。

## 读数（#232 / v0.2.3）

- DSH 0.4.0-rc.1 适配：`engines.dsh` 增补 `^0.4.0-rc.1`；vendor superagent 更新为 `5d2d9bb`（Windows `stateDir` 路径 schema + 0.4 主 Session `tools.restrict` 过滤 `pwsh` + #235 agent 人设/worker）；自动装改用当前 DSH 的 `lib/bin.js` + Electron-as-Node，不再依赖 PATH 旧 `dsh`。
- v0.2.7（#235）：控制台新建 agent 可填人设 / 系统提示词（`persona`，≤8000 字），已建 agent 可编辑；`@<agent名>` 直接调用，worker 系统提示带该 persona；orchestrator 可通过 `available_workers` / `worker_agent` 指定 persona agent 做本票 worker。
