#!/usr/bin/env bash
# verify-release.sh —— #52 B2/B3/B4 自动读数（预构建产物 → 两步装 → list/manifest → reme-lite/memory_search → 载体插件三约束）
# 约束：一次性容器（--rm、独立名）、临时 DSH_HOME、不碰生产容器；--user 与宿主同 uid（临时目录可回收）。
# 用法：bash verify-release.sh            # DSH_IMAGE 可覆盖（缺省本地 0.2.2-rc.5 镜像）
set -u
cd "$(dirname "$0")"
IMG="${DSH_IMAGE:-superwhale-control:window-20261221-frontend-v2}"
UIDG="$(id -u):$(id -g)"
TMP="$(mktemp -d)"
PACK="$TMP/pack"; HOME_T="$TMP/home"; OUT="$TMP/out"
mkdir -p "$PACK/vendor" "$HOME_T" "$OUT"
cleanup() { rm -rf "$TMP" 2>/dev/null || true; }
trap cleanup EXIT
fail=0; total=0
ok() { total=$((total+1)); if [ "$2" = "1" ]; then echo "PASS  $1"; else echo "FAIL  $1${3:+  ← $3}"; fail=$((fail+1)); fi; }
eq() { if [ "$2" = "$3" ]; then ok "$1" 1; else ok "$1" 0 "want=$3 got=$2"; fi; }

# ── 1. 主机：预构建产物（pnpm pack；无 prepare）+ 内容/校验和 ──
VERSION=$(node -p "require('./package.json').version")
pnpm pack --pack-destination "$PACK" >"$OUT/pack.log" 2>&1; rc=$?
eq "1.1 pnpm pack 预构建 tarball rc=0" "$rc" 0
TGZ="$PACK/superwhale-bundle-personal-${VERSION}.tgz"
[ -f "$TGZ" ] && ok "1.2 tarball 存在 $TGZ" 1 || ok "1.2 tarball 存在 $TGZ" 0
eq "1.3 tarball 无 prepare 脚本（package.json scripts 无 prepare）" "$(node -e "const p=require('./package.json'); process.stdout.write(p.scripts&&p.scripts.prepare?'has':'none')")" none
TARLIST="$OUT/tar-list.txt"; tar -tzf "$TGZ" > "$TARLIST" 2>/dev/null || true
for f in package/package.json package/lib/index.js package/cordis.patch.yml package/carrier/chat.mjs package/carrier/repos-collect.mjs package/carrier/workbench.html package/vendor/dsh-reme-lite-0.6.0-cf98b76.tgz package/vendor/dsh-superagent-sw-0.1.0-5d2d9bb.tgz package/LICENSE package/NOTICE package/MANIFEST.sha256; do
  if grep -qx "$f" "$TARLIST"; then ok "1.4 tarball 含 $f" 1; else ok "1.4 tarball 含 $f" 0; fi
done
MAN="$OUT/manifest.txt"; if sha256sum -c MANIFEST.sha256 >"$MAN" 2>&1; then ok "1.5 MANIFEST.sha256 逐字节校验（reme-lite vendor）" 1; else ok "1.5 MANIFEST.sha256 逐字节校验" 0 "$(cat "$MAN")"; fi
eq "1.6 engines.dsh 并集 ^0.2.1-rc.4 || ^0.3.0-rc.4 || ^0.4.0-rc.1" "$(node -p "require('./package.json').engines.dsh")" '^0.2.1-rc.4 || ^0.3.0-rc.4 || ^0.4.0-rc.1'
eq "1.7 README 首行含「非上游、非官方」" "$(head -1 README.md | grep -c '非上游、非官方')" 1
cp vendor/dsh-reme-lite-0.6.0-cf98b76.tgz "$PACK/vendor/"
PAGE_BYTES=$(stat -c%s carrier/workbench.html)

PROXY=()
[ -n "${https_proxy:-}" ] && PROXY+=(-e "https_proxy=$https_proxy" -e "http_proxy=${http_proxy:-$https_proxy}")
[ -n "${no_proxy:-}" ] && PROXY+=(-e "no_proxy=$no_proxy")
DOCKER=(docker run --rm --user "$UIDG" --network host -v "$PACK:/pack:ro" -v "$HOME_T:/dshhome" -e DSH_HOME=/dshhome -e HOME=/dshhome "${PROXY[@]}" --entrypoint sh)

# ── 2. 一次性容器：两步装 + list 对齐 + schema/reme + memory_search 锚 ──
"${DOCKER[@]}" --name "b52-install-$$" "$IMG" -c '
set -e
dsh plugin --profile p add /pack/vendor/dsh-reme-lite-0.6.0-cf98b76.tgz >/tmp/add1.log 2>&1
dsh plugin --profile p add /pack/superwhale-bundle-personal-'"$VERSION"'.tgz >/tmp/add2.log 2>&1
echo STEP1_2_OK
dsh plugin --profile p list --json >/tmp/list.json 2>/dev/null || true
dsh --profile p --dump-config-schema >/tmp/schema.json 2>/tmp/schema.err
echo SCHEMA_RC=$?
dsh --profile p --dump-config >/tmp/cfg.yml 2>/dev/null
echo LIST_JSON
cat /tmp/list.json
echo SCHEMA_BODY
cat /tmp/schema.json
echo CFG_BODY
cat /tmp/cfg.yml
echo REME_TOOL_COUNT=$(grep -c "memory_search" /dshhome/profiles/p/node_modules/dsh-reme-lite/lib/index.js 2>/dev/null || true)
' >"$OUT/install.out" 2>&1; rc=$?
eq "2.0 容器两步装+dump rc=0" "$rc" 0
if grep -q "^STEP1_2_OK$" "$OUT/install.out"; then ok "2.1 两步装（reme-lite 先、bundle 后）成功" 1; else ok "2.1 两步装成功" 0 "$(tail -5 "$OUT/install.out")"; fi
LIST="$OUT/list.json"; sed -n '/^LIST_JSON$/,/^SCHEMA_BODY$/p' "$OUT/install.out" | sed '1d;$d' > "$LIST"
node - "$LIST" <<'NODE' >"$OUT/list-check.txt" 2>&1
const fs=require('fs'); const raw=fs.readFileSync(process.argv[2],'utf8').trim();
const j=JSON.parse(raw); const deps=(j[0]&&j[0].dependencies)||{};
const got=Object.fromEntries(Object.entries(deps).map(([k,v])=>[k,v.version]));
console.log(JSON.stringify(got))
NODE
LISTCHECK=$(cat "$OUT/list-check.txt")
if echo "$LISTCHECK" | grep -q '"dsh-reme-lite":"0.6.0"' && echo "$LISTCHECK" | grep -q '"superwhale-bundle-personal":"'"$VERSION"'"'; then ok "2.2 dsh plugin list --json 与 manifest 对齐（reme-lite@0.6.0 + bundle@$VERSION）" 1; else ok "2.2 dsh plugin list 与 manifest 对齐" 0 "$LISTCHECK"; fi
grep -q '^SCHEMA_RC=0$' "$OUT/install.out" && ok "2.3 dump-config-schema rc=0" 1 || ok "2.3 dump-config-schema rc=0" 0
SCHEMA="$OUT/schema.json"; sed -n '/^SCHEMA_BODY$/,/^CFG_BODY$/p' "$OUT/install.out" | sed '1d;$d' > "$SCHEMA"
grep -q '"complete": *true' "$SCHEMA" && ok "2.4 schema complete=true" 1 || ok "2.4 schema complete=true" 0
ROWS=$(grep -o '"name": *"dsh-reme-lite"' "$SCHEMA" | wc -l | tr -d ' ')
eq "2.5 schema 里 dsh-reme-lite 恰 1 行（防双重插入）" "$ROWS" 1
CFG="$OUT/cfg.yml"; sed -n '/^CFG_BODY$/,$p' "$OUT/install.out" | sed '1d' > "$CFG"
grep -q 'id: node-memory' "$CFG" && grep -q 'id: superwhale-carrier' "$CFG" && ok "2.6 dump-config 含 node-memory + superwhale-carrier（bundle patch 插入）" 1 || ok "2.6 dump-config 含 node-memory + superwhale-carrier" 0
TOOLC=$(sed -n 's/^REME_TOOL_COUNT=//p' "$OUT/install.out" | head -1)
[ "${TOOLC:-0}" -ge 1 ] && ok "2.7 reme-lite 随包 memory_search 工具锚（count=$TOOLC）" 1 || ok "2.7 reme-lite memory_search 锚" 0

# ── 3. 一次性容器：profile web 真起 → 载体插件三约束 + personal 裁剪 + 页面/回退 ──
"${DOCKER[@]}" --name "b52-boot-$$" "$IMG" -c '
set -e
dsh plugin --profile web add /pack/vendor/dsh-reme-lite-0.6.0-cf98b76.tgz >/tmp/a1.log 2>&1
dsh plugin --profile web add /pack/superwhale-bundle-personal-'"$VERSION"'.tgz >/tmp/a2.log 2>&1
dsh --profile web --host 127.0.0.1 --port 3199 --no-open >/tmp/web.log 2>&1 &
W=$!
for i in $(seq 1 80); do grep -q "superwhale-carrier] 启动" /tmp/web.log 2>/dev/null && break; kill -0 $W 2>/dev/null || break; sleep 0.25; done
for i in $(seq 1 60); do grep -q "dsh web:" /tmp/web.log 2>/dev/null && break; kill -0 $W 2>/dev/null || break; sleep 0.25; done
CPORT=$(grep -o "superwhale-carrier] 启动.*http://127.0.0.1:[0-9]*" /tmp/web.log | grep -o "[0-9]*$" | head -1 || true)
DTOK=$(grep -o "token=[A-Za-z0-9_-]*" /tmp/web.log | head -1 | cut -d= -f2 || true)
echo CPORT=$CPORT
echo DSH_TOKEN_LEN=${#DTOK}
echo CARRIER_LINES=$(grep -c "superwhale-carrier] 启动" /tmp/web.log || true)
grep -E "superwhale-carrier|carrier-chat|dsh web:" /tmp/web.log | head -5
if [ -n "$CPORT" ]; then
  echo FEATURES=$(curl --noproxy "*" -s -m 5 "http://127.0.0.1:$CPORT/features")
  echo PAGE=$(curl --noproxy "*" -s -m 5 -o /tmp/page.html -w "%{http_code}/%{size_download}" "http://127.0.0.1:$CPORT/")
  echo ACCOUNTS=$(curl --noproxy "*" -s -m 5 -o /dev/null -w "%{http_code}" "http://127.0.0.1:$CPORT/accounts")
  echo MEMBERS=$(curl --noproxy "*" -s -m 5 -o /dev/null -w "%{http_code}" "http://127.0.0.1:$CPORT/rooms/general/members")
  echo POSTMSG=$(curl --noproxy "*" -s -m 5 -o /tmp/post.json -w "%{http_code}" -H "content-type: application/json" -d "{\"sender\":\"master\",\"text\":\"quickstart ping\"}" "http://127.0.0.1:$CPORT/rooms/general/messages")
  echo MSGS=$(curl --noproxy "*" -s -m 5 "http://127.0.0.1:$CPORT/rooms/general/messages?limit=5" | grep -c "quickstart ping" || true)
fi
if [ -n "$DTOK" ]; then
  echo DSH_FALLBACK=$(curl --noproxy "*" -s -m 5 -L -c /tmp/jar -b /tmp/jar -o /tmp/dsh.html -w "%{http_code}/%{size_download}" "http://127.0.0.1:3199/?token=$DTOK")
fi
# #231 默认随包自动装（web 载体首启触发）：等完成行（建档+装包+机器配置，最长 200s）→ 档清单/机器配置断言
for i in $(seq 1 200); do grep -qE "#231: dsh-superagent-sw 已自动装入|#231 自动装 dsh-superagent-sw 失败" /tmp/web.log 2>/dev/null && break; kill -0 $W 2>/dev/null || break; sleep 1; done
echo SA231_LINE=$(grep -c "#231: dsh-superagent-sw 已自动装入" /tmp/web.log || true)
echo SA231_LIST=$(dsh plugin --profile superagent list 2>&1 | grep -c "dsh-superagent-sw" || true)
echo SA231_STATEDIR=$(grep -c "    stateDir:" "$DSH_HOME/profiles/superagent/cordis.patch.yml" 2>/dev/null || true)
echo SA231_BRACKET=$(grep -c "^\[\]$" "$DSH_HOME/profiles/superagent/cordis.patch.yml" 2>/dev/null || true)
kill $W 2>/dev/null || true
sleep 0.4
echo CLOSED_LOG=$(grep -c "superwhale-carrier] 已关闭" /tmp/web.log || true)
' >"$OUT/boot.out" 2>&1; rc=$?
eq "3.0 容器起 web profile rc=0" "$rc" 0
CPORT=$(sed -n 's/^CPORT=//p' "$OUT/boot.out" | head -1)
[ -n "$CPORT" ] && ok "3.1 载体 port=0 自报实际端口（CPORT=$CPORT）" 1 || ok "3.1 载体 port=0 自报端口" 0 "$(tail -10 "$OUT/boot.out")"
eq "3.2 载体实例恰 1（instances=1 / 启动行恰 1）" "$(sed -n 's/^CARRIER_LINES=//p' "$OUT/boot.out" | head -1)" 1
# 3.3（v0.2.1 批内期望更新，dsh 10476 裁定）：0.2.0 口径三键 {"personal":true,"auth":false,"user":"master"} 被 #54 O1 八键
#     取代（#224-2：canCreateAgent 个人=OPEN_AGENT、默认关全 false 形态；agentPresets 白名单仅在 SW_OPEN_AGENT=1 时非空）。
#     改前断言：FEATURES == '{"personal":true,"auth":false,"user":"master"}'（verify-release @v0.2.0 e4dbf70 原行）
eq "3.3 认证自建/personal 形态：features 八键（0.2.1 口径；0.2.0 三键断言随 #224 刷新必红、dsh 10476 批内取代）" "$(sed -n 's/^FEATURES=//p' "$OUT/boot.out" | head -1)" '{"personal":true,"auth":false,"user":"master","openAgent":false,"openApi":false,"openCard":false,"canCreateAgent":false,"agentPresets":[]}'
eq "3.4 personal 裁剪：/accounts 403（admin 门既有，B1 §E 口径）" "$(sed -n 's/^ACCOUNTS=//p' "$OUT/boot.out" | head -1)" 403
eq "3.5 personal 裁剪：/rooms/general/members 404" "$(sed -n 's/^MEMBERS=//p' "$OUT/boot.out" | head -1)" 404
eq "3.6 个人版发消息 201 且可读回" "$(sed -n 's/^POSTMSG=//p' "$OUT/boot.out" | head -1)" 201
[ "$(sed -n 's/^MSGS=//p' "$OUT/boot.out" | head -1)" -ge 1 ] && ok "3.7 读回消息含 quickstart ping" 1 || ok "3.7 读回消息" 0
eq "3.8 工作台页 200 且字节=carrier/workbench.html（$PAGE_BYTES）" "$(sed -n 's/^PAGE=//p' "$OUT/boot.out" | head -1)" "200/$PAGE_BYTES"
FALLBACK=$(sed -n 's/^DSH_FALLBACK=//p' "$OUT/boot.out" | head -1)
echo "$FALLBACK" | grep -q '^200/' && ok "3.9 不抢 fallback：dsh web 首页仍由 frontend-static 200 提供（$FALLBACK）" 1 || ok "3.9 不抢 fallback：dsh web 首页 200" 0 "$FALLBACK"
eq "3.10 插件 dispose 关闭（已关闭日志 1）" "$(sed -n 's/^CLOSED_LOG=//p' "$OUT/boot.out" | head -1)" 1
# 源码断言：插件零 webServer 注册/fallback 占用
if grep -q "registerFallback\|webServer.register\|webServer.registerUpgrade" lib/index.js; then ok "3.11 源码零 webServer.register/registerUpgrade/registerFallback" 0; else ok "3.11 源码零 webServer.register/registerUpgrade/registerFallback" 1; fi
# #231 默认随包自动装断言（改前断言：无此行——0.2.1 verify-release 35 项口径；#231 批新增四项）
eq "3.12 #231 自动装首启完成行恰 1（web boot 触发、装进专用 superagent 档）" "$(sed -n 's/^SA231_LINE=//p' "$OUT/boot.out" | head -1)" 1
eq "3.13 #231 superagent 档插件清单含 dsh-superagent-sw" "$(sed -n 's/^SA231_LIST=//p' "$OUT/boot.out" | head -1)" 1
eq "3.14 #231 机器配置 stateDir 条目恰 1（代写默认值）" "$(sed -n 's/^SA231_STATEDIR=//p' "$OUT/boot.out" | head -1)" 1
eq "3.15 #231 模档 [] 占位零残留（原地展开写法——盲 append 会致侧车 YAML 解析炸）" "$(sed -n 's/^SA231_BRACKET=//p' "$OUT/boot.out" | head -1)" 0

echo "SUMMARY PASS=$((total-fail)) FAIL=$fail (total=$total)"
exit $fail
