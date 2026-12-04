# superwhale-bundle-personal

**非上游、非官方。** SuperWhale 个人版 bundle：团队页功能 + 去多人裁剪 + 周边插件。基于 dsh 0.2.1-rc.4 的 bundle 机制（清单 = `package.json` 的 `dsh.bundle`，插件行在 `cordis.patch.yml` 集中管理），完整性与锁复用 `pnpm-lock.yaml`，vendor 逐件 sha256 见 `MANIFEST.sha256`。

## 安装（两步）

```
dsh plugin --profile <p> add ./vendor/dsh-reme-lite-0.4.0-d4f3b92.tgz
dsh plugin --profile <p> add ./superwhale-bundle-personal-0.1.0.tgz    # 或 add ./superwhale-bundle-personal（目录）
```

**为什么不是一步**：bundle 的 `package.json` 刻意不带 `dependencies`——pnpm 对 tarball 依赖里的 `file:` 路径解析到 profile 安装目录而非包内（实测 dsh 0.2.1-rc.4 `dsh plugin add` 必 ENOENT，属 pnpm 对 tarball 依赖的既定行为），所以依赖件随包放在 `vendor/`、装 bundle 前先装 lite。B3 若发 npm 再收成一步。

`cordis.patch.yml` 现状不 insert 任何行：dsh-reme-lite 的插件行由其包内自带的 patch 插入，bundle 再 insert 同名包会双重插入（实测 schema 出现两行）。将来覆写 lite 的 config 用该文件里的整块覆写示例（`- id: xxx` 整块替换，config 不深合并）。

## 校验

```
bash verify-b0.sh    # 一次性容器（--rm、独立名、临时 DSH_HOME）真 dsh 0.2.1-rc.4 两步装 + 三条硬断言
```

## B0 读数

（留空——待 master 填）
