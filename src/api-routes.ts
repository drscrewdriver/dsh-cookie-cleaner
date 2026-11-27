/**
 * dsh-cookie-cleaner — 卡片到宿主的桥路由（三个端点，全部 POST-only）。
 *
 * 为什么走 `/api` 而不是 typert RPC：第三方卡片的宿主侧数据面在 perm-gate/free-search 上
 * 已跑通这一形态（`webServer.register({kind:'exact'})` + fetch POST），且面板只需几个
 * 幂等动作，不值得为它引入 remote 服务面。
 *
 * **没有端口写端点**（用户裁决 2026-11-05）：本插件只改配置里的 cookie 有效期，
 * 端口属启动行为面，面板与命令面都不再提供写入（面板不调它时留个写端点只是攻击面）。
 *
 * 路由派生式与 `src/client/routes.ts` **必须逐字符一致**，由 `tests/api-routes.test.js`
 * 用同一段字面量在两份源里双向核对——两半各持一份派生式而测试不钉，是 URL 漂移的老坑。
 */

/** 命名空间 = npm 包名（settings ns、卡 id、桥路径三处同串）。 */
export const NS = 'dsh-cookie-cleaner'

/** 桥路由：体检 / 修复 / 回滚 + 运行期守护读/写。（端口写入面板不提供，不开端点） */
import type { IncomingMessage, ServerResponse } from 'node:http'

export function bridgeRoutesFor(ns: string = NS) {
  return Object.freeze({
    check: `/api/${ns}/patch/check`,
    fix: `/api/${ns}/patch/fix`,
    revert: `/api/${ns}/patch/revert`,
    guardGet: `/api/${ns}/guard/get`,
    guardSet: `/api/${ns}/guard/set`,
    // v0.7.1：历史注入残留（旧版写进 profile 的 port 表达式）的读 / 清。
    legacyGet: `/api/${ns}/legacy/get`,
    legacyClean: `/api/${ns}/legacy/clean`,
  })
}

const MAX_BODY_BYTES = 64 * 1024

function sendJson(res: ServerResponse, code: number, body: unknown): void {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-cache' })
  res.end(JSON.stringify(body))
}

/** 读 JSON body（有上限，超限直接拒——面板不该发大东西）。 */
function readJsonBody(req: IncomingMessage): Promise<any> {
  return new Promise<any>((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        reject(new Error('body too large'))
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (chunks.length === 0) { resolve({}); return }
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))) }
      catch (e) { reject(new Error(`invalid json body: ${(e as Error).message}`)) }
    })
    req.on('error', reject)
  })
}

/**
 * cookie 库现状只留卡片需要看的字段。
 * 读得到就带真实条数与请求头占用折算（`header`），并带出它是实时还是借句柄快照；
 * 读不到才只给 verdict/reason，不能谎报条数。
 * @param {() => any} [stat]
 */
export function cookieBrief(stat: (() => any) | undefined): Record<string, unknown> | undefined {
  if (typeof stat !== 'function') return undefined
  try {
    const s = stat()
    if (s === undefined || s === null) return undefined
    return {
      verdict: s.verdict,
      reason: s.reason,
      path: s.path,
      authCookies: s.authCookies,
      totalCookies: s.totalCookies,
      bytes: s.bytes,
      header: s.header,
      source: s.source,
      snapshot: s.snapshot === true,
      liveUnavailable: s.liveUnavailable === true,
      liveReason: s.liveReason,
    }
  } catch { return undefined }
}

/**
 * 注册路由。
 * @param {unknown} webServer `webServer` 服务实例（只要求有 register）
 * @param {{check:(o:object)=>object, plan:(o:object)=>object, fix:(o:object)=>Promise<object>, revert:()=>Promise<object>}} guard
 * @param {{lang?:string, targetDays?:number, guardMode?:string, cookie?:() => any}} [defaults] 宿主设置里的默认档
 * @returns {Array<() => void>} 注销函数
 */
export function registerPatchRoutes(webServer: unknown, guard: { check: (o: any) => any; plan?: (o: any) => any; fix: (o: any) => Promise<any>; revert: () => Promise<any> }, defaults: { ns?: string; lang?: string; targetDays?: number; guardMode?: string; cookie?: () => any; getGuard?: () => any; setGuard?: (b: any) => any; getLegacy?: () => any; cleanLegacy?: () => any } = {}): any[] {
  const ws = webServer as { register?: (...a: any[]) => any } | undefined
  const register = typeof ws?.register === 'function' ? ws.register.bind(ws) : undefined
  if (register === undefined) return []
  const routes = bridgeRoutesFor(defaults.ns ?? NS)
  const offs: any[] = []

  /** 统一的一跳：POST-only、参数从 body 取、异常包成结构化错误。 */
  const endpoint = (path: string, run: (options: any, body: any) => any) => {
    offs.push(register({
      kind: 'exact',
      path,
      handler: (rawReq: IncomingMessage, rawRes: ServerResponse) => {
        const req = rawReq
        const res = rawRes
        if (req.method !== 'POST') {
          sendJson(res, 405, { ok: false, code: 'method-not-allowed' })
          return
        }
        readJsonBody(req).then(async (body: any) => {
          const options = {
            targetDays: Number.isInteger(body?.targetDays) && body.targetDays >= 1 ? body.targetDays : defaults.targetDays,
            guardMode: body?.guardMode === 'expression' ? 'expression' : defaults.guardMode,
            lang: typeof body?.lang === 'string' ? body.lang : defaults.lang,
          }
          const value = await run(options, body)
          sendJson(res, 200, { ok: true, value })
        }).catch((e: unknown) => {
          sendJson(res, 200, { ok: false, code: 'internal', message: String(e instanceof Error ? e.message : e) })
        })
      },
    }))
  }

  endpoint(routes.check, (options: any) => {
    const result = guard.check(options)
    const cookie = cookieBrief(defaults.cookie)
    // 目标寿命跟结果同屏：面板要说清「修复按钮写的是哪个值」，不让用户去猜设置里那一格
    const withTarget = { ...result, targetDays: options.targetDays ?? defaults.targetDays }
    return cookie === undefined ? withTarget : { ...withTarget, cookie }
  })
  endpoint(routes.fix, (options: any) => guard.fix(options))
  endpoint(routes.revert, () => guard.revert())
  // 运行期守护：读当前生效值 / 写入白名单四键（走 guard 的 configEditor 编辑通道）
  endpoint(routes.guardGet, () => (typeof defaults.getGuard === 'function' ? defaults.getGuard() : { available: false }))
  endpoint(routes.guardSet, (_options, body) => (typeof defaults.setGuard === 'function' ? defaults.setGuard(body ?? {}) : { kind: 'no-entry' }))
  // 历史注入残留：读现状 / 清理（清理本身还要过 canCleanLegacy 的能力闸）
  endpoint(routes.legacyGet, () => (typeof defaults.getLegacy === 'function' ? defaults.getLegacy() : { available: false, found: false }))
  endpoint(routes.legacyClean, () => (typeof defaults.cleanLegacy === 'function' ? defaults.cleanLegacy() : { kind: 'no-editor' }))
  return offs
}
