# superwhale-bundle-personal 干净机 Quickstart

目标：未装过 SuperWhale 的机器上，15 分钟内用预构建产物装好并打开个人工作台（右侧 5 卡在）。

1. 准备 dsh 0.2.2-rc.5+（`dsh --version` 确认；`engines.dsh ^0.2.1-rc.4`）。`node >= 22.19.0`。
2. 取本包两件：`superwhale-bundle-personal-0.1.0.tgz` 与 `vendor/dsh-reme-lite-0.4.0-d4f3b92.tgz`（`bash verify-release.sh` 可先验 sha）。
3. 两步安装（不要用 git 源装，预构建产物不需 `prepare`）：
   ```
   dsh plugin --profile web add ./vendor/dsh-reme-lite-0.4.0-d4f3b92.tgz
   dsh plugin --profile web add ./superwhale-bundle-personal-0.1.0.tgz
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

## 验收记录模板（B4）

- 测试人（是否参与过本项目）：__________
- 开始/结束时间（CST）：
- 总耗时（目标 ≤15 分钟）：
- 卡点/报错原行：
- 右侧 5 卡截图/读数：
- dsh 版本 / OS / node：
