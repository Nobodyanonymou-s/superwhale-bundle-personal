// superwhale-carrier —— #52 B2 个人版载体插件（自持 listener 形；设计 r4 §0 选 ②）
// 约束：① 认证自建（载体自有票/无票面，不依赖 dsh browser cookie）；② 不抢 dsh-host-webserver 的
// fallback 唯一席位；只注册一个 exact `/superwhale` 入口重定向（给 DSH 客户端左上角按钮用）；
// ③ 端口与实例：port=0 由 OS 分配，start() 回实际端口并自报
// （instances=1），dispose 时关闭释放。配置只在 import carrier/chat.mjs 前写 process.env，start settle 后还原
// （原本没有的键删掉）——防宿主派生子进程继承（设计 r4 细则 2）。
import path from 'node:path'
import os from 'node:os'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const name = 'superwhale-carrier'
export const inject = []

const PKG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const carrierPath = path.join(PKG_ROOT, 'carrier', 'chat.mjs')
const FORK_TGZ = path.join(PKG_ROOT, 'vendor', 'dsh-superagent-sw-0.1.0-138459c.tgz')
const ENV_KEYS = ['PERSONAL', 'CHAT_AUTH', 'CHAT_DB', 'CARRIER_CHAT_PORT', 'CARRIER_CHAT_HOST']

const sh = (args) => new Promise((resolve) => {
  // Use the CLI of the DSH that is actually running (the PATH `dsh` can be an older
  // global/npm shim and is not executable via execFile on Windows). In a packaged
  // Desktop host process.execPath is Electron, so turn it into Node explicitly.
  const cli = process.env.DSH_INSTALL_DIR ? path.join(process.env.DSH_INSTALL_DIR, 'lib', 'bin.js') : ''
  const useCurrent = cli !== '' && existsSync(cli)
  const command = useCurrent ? process.execPath : args[0]
  const commandArgs = useCurrent ? [cli, ...args.slice(1)] : args.slice(1)
  const env = useCurrent ? { ...process.env, ELECTRON_RUN_AS_NODE: '1' } : process.env
  execFile(command, commandArgs, { timeout: 300_000, encoding: 'utf8', env, windowsHide: true }, (err, stdout, stderr) =>
    resolve({ err, stdout: stdout ?? '', stderr: stderr ?? '' }))
})

/**
 * #231（master 2026-12-27 裁「默认随包自动装/启用」）：dsh-superagent-sw 随包自动装——首次启动检测
 * 专用 profile `superagent` 未装 fork ⇒ 建档 + 装包 + 写机器配置（stateDir 默认=os.homedir() 派生绝对路径——
 * fork 无 stateDir 拒起，静态 YAML 写不了跨机默认，载体进程内能算）。专用 profile 是 fork 文档纪律
 * （docs/006：插件改进程级 PATH/git 设置，须独立进程——不进 web/载体进程）；侧车启动仍走 §7 的
 * env/token/面板三步（不自动起——那要 LLM key 与 agent 号，是用户步骤）。
 * 失败 fail-visible 一行日志，不拦载体启动；幂等（装过即跳过）。
 */
async function ensureSuperagentSidecar() {
  try {
    if (!existsSync(FORK_TGZ)) throw new Error(`vendor tgz 不存在: ${FORK_TGZ}`)
    const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
    const profDir = path.join(dshHome, 'profiles', 'superagent')
    if (existsSync(path.join(profDir, 'node_modules', 'dsh-superagent-sw'))) return   // 已装（幂等）
    const r1 = await sh(['dsh', '--profile', 'superagent', '--from-default-profile', 'web', '--dump-config'])
    if (r1.err) throw new Error(`建档失败: ${(r1.stderr || String(r1.err)).slice(0, 160)}`)
    const r2 = await sh(['dsh', 'plugin', '--profile', 'superagent', 'add', FORK_TGZ])
    if (r2.err) throw new Error(`装包失败: ${(r2.stderr || String(r2.err)).slice(0, 160)}`)
    const stateDir = path.join(os.homedir(), '.superwhale', 'superagent-state', 'orchestrator')
    const patchYml = path.join(profDir, 'cordis.patch.yml')
    // 模档是封闭空数组 `[]`（流式收口）——块式条目直接 append 顶在它后面 = 第二份文档无分隔符，
    // 侧车 boot 即 YAMLException「document separator is expected」。故 `[]` 占位原地展开为条目；
    // 已有条目（非 `[]`）则块式条目与既有数组同层 append 即合法。
    const items = [
      '# #231 默认随包自动装（载体首启代写——机器配置默认值；要改 stateDir/端口整块覆写本段）',
      '- id: webserver',
      '  config:',
      '    host: 127.0.0.1',
      '    port: 3180',
      '- id: dsh-superagent',
      '  config:',
      `    stateDir: ${stateDir}`,
    ].join('\n') + '\n'
    const prev = existsSync(patchYml) ? readFileSync(patchYml, 'utf8') : ''
    writeFileSync(patchYml, prev.includes('[]')
      ? prev.replace('[]', items)
      : prev + (prev.endsWith('\n') ? '' : '\n') + items)
    console.error(`[superwhale-carrier] #231: dsh-superagent-sw 已自动装入 profile superagent（stateDir=${stateDir}；启动侧车与配置见 README「Superagent 侧车」——env/token/面板三步）`)
  } catch (e) {
    console.error(`[superwhale-carrier] ⚠ #231 自动装 dsh-superagent-sw 失败：${e?.message || e}——载体照常启动；可按 README「Superagent 侧车」手工两步装`)
  }
}

const snapshotEnv = () => {
  const snap = new Map()
  for (const k of ENV_KEYS) snap.set(k, Object.prototype.hasOwnProperty.call(process.env, k) ? process.env[k] : undefined)
  return snap
}
const restoreEnv = (snap) => {
  for (const [k, v] of snap) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
}

/** 启动载体（导出供 test/预飞直调）：personal 缺省 true（个人版 bundle；PERSONAL=0 翻团队）；port 缺省 0。 */
export async function startCarrier(opts = {}) {
  const personal = opts.personal !== undefined ? !!opts.personal : process.env.PERSONAL !== '0'
  const portEnv = String(opts.port ?? process.env.SW_CARRIER_PORT ?? '0')
  const portNum = Number(portEnv)
  if (!Number.isFinite(portNum) || portNum < 0 || portNum > 65535) throw new Error(`SW_CARRIER_PORT 不合法: ${portEnv}`)
  const snap = snapshotEnv()
  process.env.PERSONAL = personal ? '1' : '0'
  process.env.CHAT_AUTH = personal ? '0' : (process.env.CHAT_AUTH || '1')
  process.env.CARRIER_CHAT_PORT = portEnv
  process.env.CARRIER_CHAT_HOST = '127.0.0.1'
  if (opts.db) process.env.CHAT_DB = opts.db
  try {
    let pkgVersion = '0'
    try { pkgVersion = JSON.parse(readFileSync(path.join(PKG_ROOT, 'package.json'), 'utf8')).version || '0' } catch { /* keep cache key */ }
    // The host re-applies the bundle entry on hot reload, but Node caches nested ESM imports by URL.
    // Key chat.mjs by package version so a newly installed bundle's workbench/backend is actually loaded.
    const mod = await import(pathToFileURL(carrierPath).href + '?v=' + encodeURIComponent(pkgVersion))
    if (typeof mod.start !== 'function') throw new Error('carrier/chat.mjs 缺 start() 导出')
    const { server, port } = await mod.start({ port: portNum, host: '127.0.0.1' })
    return { server, port, personal }
  } finally {
    restoreEnv(snap)
  }
}

export function apply(ctx) {
  let disposed = false
  let server = null
  let carrierPort = null
  const webServer = ctx.get('webServer')
  if (webServer && typeof webServer.register === 'function') {
    ctx.effect(() => webServer.register({
      kind: 'exact',
      path: '/superwhale',
      auth: 'anonymous',
      handler(_req, res) {
        if (disposed || !server || !carrierPort) {
          res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
          res.end('SuperWhale workbench is starting')
          return
        }
        res.writeHead(302, { location: `http://127.0.0.1:${carrierPort}/`, 'cache-control': 'no-store' })
        res.end()
      },
    }), 'superwhaleCarrier.webEntry()')
  }
  if (webServer && typeof webServer.tapIndex === 'function') {
    ctx.effect(() => webServer.tapIndex((html) => {
      if (typeof html !== 'string' || html.includes('name="superwhale-entry-url"')) return html
      let entryUrl
      try { entryUrl = webServer.getOrigin() + '/superwhale' } catch { return html }
      const content = entryUrl.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
      const meta = `<meta name="superwhale-entry-url" content="${content}">`
      return /<\/head>/i.test(html) ? html.replace(/<\/head>/i, meta + '</head>') : meta + html
    }), 'superwhaleCarrier.webEntryMeta()')
  }
  ctx.effect(() => {
    // #231（个人形态默认）：随包自动装 dsh-superagent-sw 进专用 profile superagent（fire-and-forget 不拦载体启动；
    //   团队形态不装——团队侧车走部署仓自己的形态；PERSONAL 判定同 loadCarrier：PERSONAL !== '0'）。
    (process.env.PERSONAL !== '0') && void ensureSuperagentSidecar()
    startCarrier()
      .then(({ server: srv, port, personal }) => {
        if (disposed) { try { srv.close() } catch { /* disposed during start */ } ; return }
        server = srv
        carrierPort = port
        console.error(`[superwhale-carrier] 启动 personal=${personal} http://127.0.0.1:${port}/ port=${port} instances=1（自持 listener；/superwhale → 工作台）`)
      })
      .catch((err) => {
        console.error(`[superwhale-carrier] 启动失败：${err?.stack || err}`)
      })
    return () => {
      disposed = true
      if (server) {
        try { server.closeAllConnections?.(); server.close() } catch { /* best effort */ }
        server = null
      }
      carrierPort = null
      console.error('[superwhale-carrier] 已关闭（port 释放）')
    }
  }, 'superwhaleCarrier.lifecycle()')
}
