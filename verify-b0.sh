#!/usr/bin/env bash
# verify-b0.sh —— taskbook B0 §3（两步装版，master 实测口径）：一次性容器里用真 dsh 0.2.1-rc.4 校验 bundle。
# 约束：--rm、独立名（b0-verify-<pid>）、临时 DSH_HOME=/tmp/h、用完即删、不碰生产容器 superwhale-control。可重复跑。
# 网络：--network host + 宿主代理 127.0.0.1:7897（bundle 自身无依赖，但 reme-lite 的 peer 链要拉
#       schemastery/cosmokit；曾试 --network none，file:/peer 解析全断，故按实测换 host+代理）。
# 装：两步——先 add vendor 里的 reme-lite tgz，再 add bundle tgz（bundle 无 dependencies，见 README）。
# 前提布局（缺 vendor/ 则 step1 必 ENOENT——pnpm 按 /pack 根找路径）：
#   /tmp/b0/superwhale-bundle-personal-0.2.0.tgz
#   /tmp/b0/vendor/dsh-reme-lite-0.6.0-cf98b76.tgz      ← 与仓内 vendor/ 字节同（cmp 过）
# 三条硬断言（任一不满足脚本退 1）：
#   A1 dump-config-schema rc=0
#   A2 "complete": true 且 skippedBundles=0
#   A3 schema 里 "name": "dsh-reme-lite" 恰 1 处（防 lite 自带 patch 与 bundle patch 双重插入）
set -u
cd "$(dirname "$0")"

docker run --rm --network host --name "b0-verify-$$" \
  -v "$PWD:/b:ro" -v /tmp/b0:/pack:ro \
  -e DSH_HOME=/tmp/h \
  -e https_proxy=http://127.0.0.1:7897 -e http_proxy=http://127.0.0.1:7897 \
  --entrypoint sh \
  superwhale-control:window-a-20261204b -c '
    mkdir -p /tmp/h; cd /tmp || exit 1;
    dsh --version || exit 1;
    echo "--- 两步装 step1/2: reme-lite ---";
    dsh plugin --profile b0 add /pack/vendor/dsh-reme-lite-0.6.0-cf98b76.tgz 2>&1 | tail -5;
    echo "--- 两步装 step2/2: bundle ---";
    dsh plugin --profile b0 add /pack/superwhale-bundle-personal-0.2.0.tgz 2>&1 | tail -5;
    rc=0; dsh --profile b0 --dump-config-schema > /tmp/schema.json 2>/tmp/schema.err || rc=$?;
    echo "dump-config-schema rc=$rc";
    grep -o "\"complete\": *[a-z]*" /tmp/schema.json | head -1;
    tail -3 /tmp/schema.err;
    fail=0;
    [ "$rc" -eq 0 ] || { echo "ASSERT FAIL A1: dump-config-schema rc=$rc"; fail=1; };
    grep -q "\"complete\": *true" /tmp/schema.json || { echo "ASSERT FAIL A2a: complete != true"; fail=1; };
    sk=$(grep -c "skippedBundles" /tmp/schema.json || true);
    [ "$sk" -eq 0 ] || { echo "ASSERT FAIL A2b: skippedBundles=$sk"; fail=1; };
    rows=$(grep -c "\"name\": *\"dsh-reme-lite\"" /tmp/schema.json || true);
    echo "dsh-reme-lite name rows: $rows (期望恰 1)";
    [ "$rows" -eq 1 ] || { echo "ASSERT FAIL A3: dsh-reme-lite 插入 $rows 处"; fail=1; };
    echo "--- dsh plugin --profile b0 list ---";
    dsh plugin --profile b0 list 2>&1 | tail -5;
    [ "$fail" -eq 0 ] && echo "ASSERT: 3/3 PASS";
    exit $fail
  '
vrc=$?

echo "--- 跑完核容器已删：docker ps -a | grep b0-verify（期望为空） ---"
docker ps -a | grep b0-verify || echo "(empty：无 b0-verify 残留容器)"

exit $vrc
