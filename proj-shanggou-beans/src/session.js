// 会话层:每个账号一个**常驻 profile**(设备身份稳定)+ cookie 文件作备份与冷启动种子。
//
// 两件事曾经同时出问题,根因是同一个:
//   1. cookie 老是要重导 —— 每次运行都换一个全新的临时 profile,等于每次都是「新设备登录」,
//      阿里侧会把上一次会话判成异常登录并回收。
//   2. 主副号从没真正并存 —— 同上:两台「新设备」轮流登录同一批账号,互相把对方顶掉。
// 所以这里改成:profile 常驻(data/profile-<id>),只在该登录而没有登录态时才用 cookie 文件补一次;
// 跑完把刷新后的 cookie 写回文件当备份。profile 打不开(被强杀写坏)时自动隔离,再按新装流程重建。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execSync } from 'node:child_process'
import { launch, injectCookies, emulateMobile, shutdown, evaluate } from './cdp.js'

const IN_DOMAIN = (domain) => /(^|\.)(ele\.me|taobao\.com)$/.test(String(domain || '').replace(/^\./, ''))
const LOGGED_OUT = /未登录|去登录/

export const profileDir = (config, account) => path.join(config.stateDir, `profile-${account.id}`)

/** 把浏览器里的 cookie 合成一行:同名以 ele.me 的为准(接口认的是那份)。 */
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

/** 只杀占着这个 profile 目录的 chromium,不动别人的浏览器。 */
function killProfileChrome(dir) {
  try {
    execSync(`pkill -f -- '--user-data-dir=${dir}' || true`, { stdio: 'ignore', shell: '/bin/bash' })
  } catch { /* 没有 pkill 就算了 */ }
}

const isLoggedIn = async (cdp) => {
  const text = await evaluate(cdp, `(() => (document.body ? document.body.innerText : '').slice(0, 400))()`)
  return typeof text === 'string' && text.length > 0 && !LOGGED_OUT.test(text)
}

/** 打开该账号的常驻 profile;打不开就隔离坏目录、重建。返回 { cdp, chrome, fresh, repaired }。 */
async function openProfile(config, account, port) {
  const dir = profileDir(config, account)
  const fresh = !fs.existsSync(path.join(dir, 'Default')) && !fs.existsSync(path.join(dir, 'Local State'))
  fs.mkdirSync(dir, { recursive: true })
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const opened = await launch({ port, profile: dir, headless: config.headless })
      return { ...opened, fresh, repaired: false }
    } catch {
      killProfileChrome(dir)
      await new Promise((resolve) => setTimeout(resolve, 1500))
    }
  }
  // 两轮都起不来:profile 坏了(强杀留下的半截状态)。隔离它,按新装走。
  const graveyard = `${dir}.broken-${new Date().toISOString().slice(5, 10).replace('-', '')}-${Date.now() % 10000}`
  try { fs.renameSync(dir, graveyard) } catch { /* 挪不动就算了 */ }
  fs.mkdirSync(dir, { recursive: true })
  const opened = await launch({ port, profile: dir, headless: config.headless })
  return { ...opened, fresh: true, repaired: true, graveyard }
}

/**
 * 跑一段用浏览器的活。自动处理:冷启动灌 cookie、未登录时补一次 cookie、结束后回写 cookie。
 * 返回 fn 的结果,并附带 session 信息(session.fresh / session.repaired / session.reloginNeeded)。
 */
export async function withSession(config, account, fn, { port = config.port } = {}) {
  const opened = await openProfile(config, account, port)
  const { cdp, chrome } = opened
  const cookieText = readCookie(account.cookieFile)
  const meta = { fresh: opened.fresh, repaired: opened.repaired ?? false, graveyard: opened.graveyard ?? null, injected: false, reloginNeeded: false }
  let result = null
  let failure = null
  try {
    await cdp.send('Network.enable')
    await cdp.send('Page.enable')
    await cdp.send('Runtime.enable')
    await emulateMobile(cdp, { longitude: config.lng, latitude: config.lat })
    // 新 profile 或 profile 里没登录态时才灌 cookie —— 每次覆盖会把浏览器自己刷新的新 cookie 打回旧的
    if (cookieText && (meta.fresh || meta.repaired)) {
      const { injected } = await injectCookies(cdp, cookieText)
      meta.injected = injected > 0
    }
    // 常驻 profile 也会过期:先确认页面真登录着,过期了才补灌一次(补灌还不行 = 要人重导)
    if (!(await isLoggedIn(cdp))) {
      const revived = await ensureLogin(cdp, account, meta)
      meta.reloginNeeded = !revived.ok
    }
    result = await fn(cdp, meta)
  } catch (error) {
    failure = error
  } finally {
    try {
      const { cookies } = await cdp.send('Network.getAllCookies')
      const line = jarLine(cookies ?? [])
      if (line && /(^|; )SID=/.test(line)) fs.writeFileSync(account.cookieFile, `${line}\n`, { mode: 0o600 })
    } catch { /* 拿不到就保留旧 cookie */ }
    await shutdown(cdp, chrome)
  }
  if (failure) throw failure
  return result
}

/** withSession 的返回包装:结果与 session 元信息一起带回,便于消息里写「profile 自愈了 / 需要重导」。 */
export async function withSessionMeta(config, account, fn, options) {
  const meta = {}
  const result = await withSession(config, account, (cdp, inner) => { Object.assign(meta, inner); return fn(cdp, inner) }, options)
  return { result, meta }
}

/** 页面级自检:当前 profile 是否登录着。需要的话补灌一次 cookie 再判断。 */
export async function ensureLogin(cdp, account, meta) {
  await cdp.send('Page.navigate', { url: 'https://h5.ele.me/svip/task-list' })
  await new Promise((resolve) => setTimeout(resolve, 6000))
  if (await isLoggedIn(cdp)) return { ok: true }
  const cookieText = readCookie(account.cookieFile)
  if (!cookieText) return { ok: false, reason: 'cookie 文件为空' }
  await injectCookies(cdp, cookieText)
  meta.injected = true
  await cdp.send('Page.reload', { ignoreCache: false })
  await new Promise((resolve) => setTimeout(resolve, 6000))
  const ok = await isLoggedIn(cdp)
  meta.reloginNeeded = !ok
  return { ok, reason: ok ? null : 'cookie 也已失效,需要重新导' }
}
