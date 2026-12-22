# Changelog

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
