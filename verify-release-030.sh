#!/usr/bin/env bash
# verify-release-030.sh —— #221 (217-C) 0.3.0-rc.4 + Node >=24.22.3 一次性预飞读数
# 约束：一次性容器（--rm、独立名）、临时 DSH_HOME、不碰生产容器；--user 与宿主同 uid。
# 差异 vs verify-release.sh：镜像为本机预飞镜像（node 24.24.0 + dsh 0.3.0-rc.4 + pnpm10 + python3 + curl）；
#   0.3.0-rc.4 裸装 schema 基线 = rc=1 / complete=false / errors=6（#218），判据按 #220 重定：
#   schema 可解析 + entries 增（reme 条目在）+ errors 不超基线 6 + dump-config rc=0 + app-boot 兼容 MET。
# 用法：DSH_IMAGE=cc-local-preflight:node24.24-dsh030rc4 bash verify-release-030.sh
set -u
cd "$(dirname "$0")"
IMG="${DSH_IMAGE:-cc-local-preflight:node24.24-dsh030rc4}"
UIDG="$(id -u):$(id -g)"
TMP="$(mktemp -d)"
PACK="$TMP/pack"; HOME_T="$TMP/home"; OUT="$TMP/out"
mkdir -p "$PACK/vendor" "$HOME_T" "$OUT"
cleanup() { rm -rf "$TMP" 2>/dev/null || true; }
trap cleanup EXIT
fail=0; total=0
ok() { total=$((total+1)); if [ "$2" = "1" ]; then echo "PASS  $1"; else echo "FAIL  $1${3:+  ← $3}"; fail=$((fail+1)); fi; }
eq() { if [ "$2" = "$3" ]; then ok "$1" 1; else ok "$1" 0 "want=$3 got=$2"; fi; }

# ── 1. 主机：预构建产物 + 内容/校验和 ──
VERSION=$(node -p "require('./package.json').version")
pnpm pack --pack-destination "$PACK" >"$OUT/pack.log" 2>&1; rc=$?
eq "1.1 pnpm pack 预构建 tarball rc=0" "$rc" 0
TGZ="$PACK/superwhale-bundle-personal-${VERSION}.tgz"
[ -f "$TGZ" ] && ok "1.2 tarball 存在 $TGZ" 1 || ok "1.2 tarball 存在 $TGZ" 0
eq "1.3 tarball 无 prepare 脚本" "$(node -e "const p=require('./package.json'); process.stdout.write(p.scripts&&p.scripts.prepare?'has':'none')")" none
TARLIST="$OUT/tar-list.txt"; tar -tzf "$TGZ" > "$TARLIST" 2>/dev/null || true
for f in package/package.json package/lib/index.js package/cordis.patch.yml package/carrier/chat.mjs package/carrier/workbench.html package/vendor/dsh-reme-lite-0.6.0-cf98b76.tgz package/LICENSE package/NOTICE package/MANIFEST.sha256; do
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

# ── 2. 一次性容器：两步装 + list + schema（0.3.0 基线）+ dump + app-boot 兼容 ──
"${DOCKER[@]}" --name "b221-install-$$" "$IMG" -c '
set -e
echo NODE_VER=$(node --version)
echo DSH_VER=$(dsh --version)
dsh plugin --profile p add /pack/vendor/dsh-reme-lite-0.6.0-cf98b76.tgz >/tmp/add1.log 2>&1
dsh plugin --profile p add /pack/superwhale-bundle-personal-'"$VERSION"'.tgz >/tmp/add2.log 2>&1
echo STEP1_2_OK
dsh plugin --profile p list --json >/tmp/list.json 2>/dev/null || true
set +e
dsh --profile p --dump-config-schema >/tmp/schema.json 2>/tmp/schema.err
echo SCHEMA_RC=$?
dsh --profile p --dump-config >/tmp/cfg.yml 2>/dev/null
echo DUMP_RC=$?
set -e
echo LIST_JSON
cat /tmp/list.json
echo SCHEMA_BODY
cat /tmp/schema.json
echo CFG_BODY
cat /tmp/cfg.yml
echo REME_TOOL_COUNT=$(grep -c "memory_search" /dshhome/profiles/p/node_modules/dsh-reme-lite/lib/index.js 2>/dev/null || true)
echo PROFILE_NM=$(ls /dshhome/profiles/p/node_modules 2>/dev/null | tr "\n" ",")
node --input-type=module -e "import { pathToFileURL } from \"node:url\"; import fs from \"node:fs\"; const m = await import(pathToFileURL(\"/opt/dsh030/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js\").href); const rd=(p)=>JSON.parse(fs.readFileSync(p,\"utf8\")); const r1=m.evaluatePluginCompatibility(rd(\"/dshhome/profiles/p/node_modules/superwhale-bundle-personal/package.json\")); const r2=m.evaluatePluginCompatibility(rd(\"/dshhome/profiles/p/node_modules/dsh-reme-lite/package.json\")); console.log(\"APPBOOT_RUNTIME=\"+m.getDshRuntimeVersion()); console.log(\"APPBOOT_BUNDLE=\"+(r1?JSON.stringify(r1):\"MET\")); console.log(\"APPBOOT_REME=\"+(r2?JSON.stringify(r2):\"MET\"));"
' >"$OUT/install.out" 2>&1; rc=$?
eq "2.0 容器两步装+dump rc=0" "$rc" 0
eq "2.0a 预飞镜像 node >=24.22.3 口径（24.24.0）" "$(sed -n 's/^NODE_VER=//p' "$OUT/install.out" | head -1)" "v24.24.0"
eq "2.0b 预飞镜像 dsh=0.3.0-rc.4" "$(sed -n 's/^DSH_VER=//p' "$OUT/install.out" | head -1)" "0.3.0-rc.4"
if grep -q "^STEP1_2_OK$" "$OUT/install.out"; then ok "2.1 两步装（reme-lite 0.6.0 先、bundle 后）成功" 1; else ok "2.1 两步装成功" 0 "$(tail -5 "$OUT/install.out")"; fi
LIST="$OUT/list.json"; sed -n '/^LIST_JSON$/,/^SCHEMA_BODY$/p' "$OUT/install.out" | sed '1d;$d' > "$LIST"
node - "$LIST" <<'NODE' >"$OUT/list-check.txt" 2>&1
const fs=require('fs'); const raw=fs.readFileSync(process.argv[2],'utf8').trim();
const j=JSON.parse(raw); const deps=(j[0]&&j[0].dependencies)||{};
const got=Object.fromEntries(Object.entries(deps).map(([k,v])=>[k,v.version]));
console.log(JSON.stringify(got))
NODE
LISTCHECK=$(cat "$OUT/list-check.txt")
if echo "$LISTCHECK" | grep -q '"dsh-reme-lite":"0.6.0"' && echo "$LISTCHECK" | grep -q '"superwhale-bundle-personal":"'"$VERSION"'"'; then ok "2.2 dsh plugin list --json 与 manifest 对齐（reme-lite@0.6.0 + bundle@$VERSION）" 1; else ok "2.2 dsh plugin list 与 manifest 对齐" 0 "$LISTCHECK"; fi
SCHEMA="$OUT/schema.json"; sed -n '/^SCHEMA_BODY$/,/^CFG_BODY$/p' "$OUT/install.out" | sed '1d;$d' > "$SCHEMA"
eq "2.3 dump-config-schema rc=1（0.3.0-rc.4 基线；schema 仍产出）" "$(sed -n 's/^SCHEMA_RC=//p' "$OUT/install.out" | head -1)" 1
[ -s "$SCHEMA" ] && ok "2.3a schema 非空（$(wc -c < "$SCHEMA") B）" 1 || ok "2.3a schema 非空" 0
SC=$(node -e "const fs=require('fs');let s;try{s=JSON.parse(fs.readFileSync('$SCHEMA','utf8'))}catch(e){console.log('PARSE_ERR');process.exit(0)}const x=s['x-cordis']||{};const errs=(x.diagnostics||[]).filter(d=>d.level==='error').length;console.log([x.complete,(x.entries||[]).length,errs].join(','))")
eq "2.4 schema 基线 complete=false（0.3.0-rc.4，#218 已记，非 red）" "$(echo "$SC" | cut -d, -f1)" "false"
ENTRIES=$(echo "$SC" | cut -d, -f2); [ "${ENTRIES:-0}" -ge 100 ] && ok "2.4b schema entries=$ENTRIES（>=100；profile p 基线）" 1 || ok "2.4b schema entries" 0 "$SC"
ERRS=$(echo "$SC" | cut -d, -f3); [ "${ERRS:-9}" -le 6 ] && ok "2.4c schema errors=$ERRS（不超基线 6）" 1 || ok "2.4c schema errors" 0 "$SC"
ROWS=$(grep -o '"name": *"dsh-reme-lite"' "$SCHEMA" | wc -l | tr -d ' ')
eq "2.5 schema 里 dsh-reme-lite 恰 1 行（防双重插入）" "$ROWS" 1
CFG="$OUT/cfg.yml"; sed -n '/^CFG_BODY$/,/^REME_TOOL_COUNT=/p' "$OUT/install.out" | sed '1d;$d' > "$CFG"
grep -q 'id: node-memory' "$CFG" && grep -q 'id: superwhale-carrier' "$CFG" && ok "2.6 dump-config 含 node-memory + superwhale-carrier（bundle/lite patch 插入）" 1 || ok "2.6 dump-config 含 node-memory + superwhale-carrier" 0
TOOLC=$(sed -n 's/^REME_TOOL_COUNT=//p' "$OUT/install.out" | head -1)
[ "${TOOLC:-0}" -ge 1 ] && ok "2.7 reme-lite 0.6.0 memory_search 工具锚（count=$TOOLC）" 1 || ok "2.7 reme-lite memory_search 锚" 0
eq "2.8 app-boot 兼容：bundle 在 0.3.0-rc.4 判 MET" "$(sed -n 's/^APPBOOT_BUNDLE=//p' "$OUT/install.out" | head -1)" "MET"
eq "2.8a app-boot 兼容：reme-lite 在 0.3.0-rc.4 判 MET" "$(sed -n 's/^APPBOOT_REME=//p' "$OUT/install.out" | head -1)" "MET"
eq "2.8b app-boot runtimeVersion=0.3.0-rc.4" "$(sed -n 's/^APPBOOT_RUNTIME=//p' "$OUT/install.out" | head -1)" "0.3.0-rc.4"

# ── 3. 一次性容器：profile web 真起 → 载体插件三约束 + personal 裁剪 + 页面/回退 ──
"${DOCKER[@]}" --name "b221-boot-$$" "$IMG" -c '
set -e
dsh plugin --profile web add /pack/vendor/dsh-reme-lite-0.6.0-cf98b76.tgz >/tmp/a1.log 2>&1
dsh plugin --profile web add /pack/superwhale-bundle-personal-'"$VERSION"'.tgz >/tmp/a2.log 2>&1
dsh --profile web --host 127.0.0.1 --port 3199 --no-open >/tmp/web.log 2>&1 &
W=$!
for i in $(seq 1 120); do grep -q "superwhale-carrier] 启动" /tmp/web.log 2>/dev/null && break; kill -0 $W 2>/dev/null || break; sleep 0.25; done
for i in $(seq 1 60); do grep -q "dsh web:" /tmp/web.log 2>/dev/null && break; kill -0 $W 2>/dev/null || break; sleep 0.25; done
CPORT=$(grep -o "superwhale-carrier] 启动.*http://127.0.0.1:[0-9]*" /tmp/web.log | grep -o "[0-9]*$" | head -1 || true)
DTOK=$(grep -o "token=[A-Za-z0-9_-]*" /tmp/web.log | head -1 | cut -d= -f2 || true)
echo CPORT=$CPORT
echo DSH_TOKEN_LEN=${#DTOK}
echo CARRIER_LINES=$(grep -c "superwhale-carrier] 启动" /tmp/web.log || true)
echo WEBLOG_ERRS=$( (grep -iE "error|fatal|unhandled" /tmp/web.log | grep -vc "/dsh-home/logs") || true )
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
kill $W 2>/dev/null || true
sleep 0.4
echo CLOSED_LOG=$(grep -c "superwhale-carrier] 已关闭" /tmp/web.log || true)
' >"$OUT/boot.out" 2>&1; rc=$?
eq "3.0 容器起 web profile rc=0" "$rc" 0
CPORT=$(sed -n 's/^CPORT=//p' "$OUT/boot.out" | head -1)
[ -n "$CPORT" ] && ok "3.1 载体 port=0 自报实际端口（CPORT=$CPORT）" 1 || ok "3.1 载体 port=0 自报端口" 0 "$(tail -10 "$OUT/boot.out")"
eq "3.2 载体实例恰 1（instances=1 / 启动行恰 1）" "$(sed -n 's/^CARRIER_LINES=//p' "$OUT/boot.out" | head -1)" 1
eq "3.3 认证自建/personal 形态：features personal=true auth=false" "$(sed -n 's/^FEATURES=//p' "$OUT/boot.out" | head -1)" '{"personal":true,"auth":false,"user":"master"}'
eq "3.4 personal 裁剪：/accounts 403（admin 门既有，B1 §E 口径）" "$(sed -n 's/^ACCOUNTS=//p' "$OUT/boot.out" | head -1)" 403
eq "3.5 personal 裁剪：/rooms/general/members 404" "$(sed -n 's/^MEMBERS=//p' "$OUT/boot.out" | head -1)" 404
eq "3.6 个人版发消息 201 且可读回" "$(sed -n 's/^POSTMSG=//p' "$OUT/boot.out" | head -1)" 201
[ "$(sed -n 's/^MSGS=//p' "$OUT/boot.out" | head -1)" -ge 1 ] && ok "3.7 读回消息含 quickstart ping" 1 || ok "3.7 读回消息" 0
eq "3.8 工作台页 200 且字节=carrier/workbench.html（$PAGE_BYTES）" "$(sed -n 's/^PAGE=//p' "$OUT/boot.out" | head -1)" "200/$PAGE_BYTES"
FALLBACK=$(sed -n 's/^DSH_FALLBACK=//p' "$OUT/boot.out" | head -1)
echo "$FALLBACK" | grep -q '^200/' && ok "3.9 不抢 fallback：dsh web 首页仍由 frontend-static 200 提供（$FALLBACK）" 1 || ok "3.9 不抢 fallback：dsh web 首页 200" 0 "$FALLBACK"
eq "3.10 插件 dispose 关闭（已关闭日志 1）" "$(sed -n 's/^CLOSED_LOG=//p' "$OUT/boot.out" | head -1)" 1
eq "3.11 web boot 日志 error/fatal/unhandled=0" "$(sed -n 's/^WEBLOG_ERRS=//p' "$OUT/boot.out" | head -1)" 0
if grep -q "registerFallback\|webServer.register\|webServer.registerUpgrade" lib/index.js; then ok "3.12 源码零 webServer.register/registerUpgrade/registerFallback" 0; else ok "3.12 源码零 webServer.register/registerUpgrade/registerFallback" 1; fi

echo "SUMMARY PASS=$((total-fail)) FAIL=$fail (total=$total)"
exit $fail
