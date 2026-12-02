// 会话层:每次运行都用**一次性 profile**,cookie 文件是真源。
//
// 为什么不用常驻 profile:Chrome 被强杀(容器退出、超时)会把 profile 写坏,之后每次启动都
// 卡到 CDP 超时 —— 实测 2026-12-02 一天里坏了两回,而坏掉的 profile 和「登录过期」表现一样,
// 排查成本极高。改成:起临时 profile → 灌 cookie 文件的 cookie → 干完把刷新后的 cookie 写回文件
// → 删 profile。这样唯一的长期状态就是那个 600 权限的 cookie 文件。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { launch, injectCookies, emulateMobile, shutdown } from './cdp.js'

const IN_DOMAIN = (domain) => /(^|\.)(ele\.me|taobao\.com)$/.test(String(domain || '').replace(/^\./, ''))

/** 把浏览器里的 cookie 合并成一行:同名以 ele.me 的为准(接口认的是那份)。 */
export function jarLine(cookies) {
  const byName = new Map()
  for (const one of cookies.filter((c) => IN_DOMAIN(c.domain) && c.value)) {
    const preferEleme = /ele\.me$/.test(String(one.domain).replace(/^\./, ''))
    const previous = byName.get(one.name)
    if (!previous || preferEleme || !previous.preferEleme) byName.set(one.name, { name: one.name, value: one.value, preferEleme })
  }
  return [...byName.values()].map((one) => `${one.name}=${one.value}`).join('; ')
}

const readCookie = (file) => {
  try {
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : ''
  } catch {
    return ''
  }
}

/** 跑一段用浏览器的活:自动灌 cookie、跑 fn、回写 cookie、删 profile。 */
export async function withSession(config, account, fn, { port = config.port } = {}) {
  const cookieText = readCookie(account.cookieFile)
  const profile = path.join(os.tmpdir(), `shanggou-${account.id}-${process.pid}-${port}`)
  const { cdp, chrome } = await launch({ port, profile, headless: config.headless })
  let result = null
  let failure = null
  try {
    await cdp.send('Network.enable')
    await cdp.send('Page.enable')
    await cdp.send('Runtime.enable')
    if (cookieText) await injectCookies(cdp, cookieText)
    await emulateMobile(cdp, { longitude: config.lng, latitude: config.lat })
    result = await fn(cdp)
  } catch (error) {
    failure = error
  } finally {
    try {
      const { cookies } = await cdp.send('Network.getAllCookies')
      const line = jarLine(cookies ?? [])
      // 只在真的拿到登录态时才覆盖:cookie 文件被空串覆盖等于把账号弄丢。
      if (line && /(^|; )SID=/.test(line)) fs.writeFileSync(account.cookieFile, `${line}\n`, { mode: 0o600 })
    } catch { /* 拿不到就保留旧 cookie */ }
    await shutdown(cdp, chrome)
    try { fs.rmSync(profile, { recursive: true, force: true }) } catch { /* 系统回收 */ }
  }
  if (failure) throw failure
  return result
}
