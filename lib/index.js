// superwhale-carrier —— #52 B2 个人版载体插件（自持 listener 形；设计 r4 §0 选 ②）
// 约束：① 认证自建（载体自有票/无票面，不依赖 dsh browser cookie）；② 不抢 dsh-host-webserver 的
// fallback 唯一席位，也不注册任何 webServer 路由；③ 端口与实例：port=0 由 OS 分配，start() 回实际端口并自报
// （instances=1），dispose 时关闭释放。配置只在 import carrier/chat.mjs 前写 process.env，start settle 后还原
// （原本没有的键删掉）——防宿主派生子进程继承（设计 r4 细则 2）。
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const name = 'superwhale-carrier'
export const inject = []

const PKG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const carrierPath = path.join(PKG_ROOT, 'carrier', 'chat.mjs')
const ENV_KEYS = ['PERSONAL', 'CHAT_AUTH', 'CHAT_DB', 'CARRIER_CHAT_PORT', 'CARRIER_CHAT_HOST']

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
    const mod = await import(pathToFileURL(carrierPath).href)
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
  ctx.effect(() => {
    startCarrier()
      .then(({ server: srv, port, personal }) => {
        if (disposed) { try { srv.close() } catch { /* disposed during start */ } ; return }
        server = srv
        console.error(`[superwhale-carrier] 启动 personal=${personal} http://127.0.0.1:${port}/ port=${port} instances=1（自持 listener；未注册 dsh webServer/fallback）`)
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
      console.error('[superwhale-carrier] 已关闭（port 释放）')
    }
  }, 'superwhaleCarrier.lifecycle()')
}
