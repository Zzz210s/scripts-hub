// 一次运行:守卫 → 抢锁 → 每个账号开一次浏览器 → 页面里点领取 → 记账 → 通知。
// 一个账号失败不影响另一个;退出码只反映「有没有硬失败」,跳过一律 0。
import fs from 'node:fs'
import path from 'node:path'
import { loadConfig } from './config.js'
import { guard } from './guards.js'
import { acquireLock, releaseLock } from './lock.js'
import { logicalDay, formatLocal } from './clock.js'
import { claimedToday, dayRecord, loadState, recordRun, saveState } from './state.js'
import { sendWecom } from './notify.js'
import { claimInPage } from './page.js'
import { withSessionMeta } from './session.js'
import { couponStep } from './redeem.js'

const logLine = (file, text) => {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.appendFileSync(file, `[${formatLocal()}] ${text}\n`, 'utf8')
  } catch { /* 日志写不动不该让任务失败 */ }
}

/** 单账号:起浏览器 → 进页面 → 点 → 收。返回 {ok, reason, before, after, delta, clicks, captcha}。 */
async function runAccount(config, account, day, out) {
  const shot = path.join(config.shotDir, `claim-${day}-${account.id}.png`)
  const { result, meta } = await withSessionMeta(config, account, async (cdp) => {
    const claimed = await claimInPage(cdp, {
      maxClicks: config.maxClicks,
      onShot: shot,
      log: (event) => logLine(out.log, `${account.id} ${JSON.stringify(event)}`),
    })
    return claimed
  })
  logLine(out.log, `${account.id} 会话 ${JSON.stringify(meta)}`)
  return { ...result, shot, session: meta }
}

/** 任务那一行只讲结果,不讲过程。 */
const taskText = (result) => {
  if (result.reason === 'captcha') return '撞上人机验证,已停手'
  if (!result.ok && result.reason && result.reason !== 'nothing-to-do') return `失败(${result.reason})`
  if (result.delta > 0) return `+${result.delta} 豆(${result.before} → ${result.after})`
  if (result.clicked > 0) return `点了 ${result.clicked} 次,豆数未变`
  return '无可领任务'
}

/** 红包那一行:一句话说清「有没有、能不能兑、兑没兑」。 */
const couponLine = (coupon) => {
  if (coupon.action === 'status-failed') return `状态暂时读不到,本次不兑(${(coupon.errors ?? []).join('; ')})`
  const held = coupon.held === null || coupon.held === undefined ? '?' : coupon.held
  const beans = coupon.beans === null || coupon.beans === undefined ? '?' : coupon.beans
  const expiry = coupon.warnDays !== null && coupon.warnDays !== undefined && coupon.warnDays <= 3
    ? ` · ${coupon.warnDays} 天后到期` : ''
  switch (coupon.action) {
    case 'redeemed': return `兑了 ${coupon.note} 支付红包,剩 ${coupon.after?.beans ?? '?'} 豆${expiry}`
    case 'blocked-risk': return `持有 ${held} 张 · 兑换被风控拦下(滑块验证),本次没兑${expiry}`
    // 说人话:接口确实回了 1006,但账上没券、豆也没减,所以不写成「额度已用」这种结论
    case 'rejected-1006': return `持有 ${held} 张 · 兑换被拒(接口说"今日已兑换过",但豆没扣、也没见券)${expiry}`
    case 'none-available': return `持有 ${held} 张 · 货架上暂时没有支付红包(豆 ${beans})${expiry}`
    case 'not-affordable': return `持有 ${held} 张 · 买不起(${coupon.note},豆 ${beans})${expiry}`
    case 'attempts-exhausted': return `持有 ${held} 张 · 今天已试过 ${coupon.note ?? ''},不再兑(豆 ${beans})${expiry}`
    case 'unconfirmed': return `兑换结果未确认,看截图 ${coupon.shot}`
    case 'held-cap': return `持有 ${held} 张(已达上限,不兑)${expiry}`
    default: return `持有 ${held} 张 · 豆 ${beans}${expiry}`
  }
}

export async function run(options = {}) {
  const config = options.config ?? loadConfig(process.cwd())
  const now = options.now ?? new Date()
  const day = logicalDay(now, config.boundaryHour)
  const out = { log: path.join(config.stateDir, 'runner.log'), lines: [] }

  if (!config.accounts.length) {
    const text = '淘宝闪购:没有配置账号(secrets/accounts.json 或 ACCOUNT_n_COOKIE_FILE)'
    logLine(out.log, text)
    return { code: 1, text, skipped: false }
  }

  const { state } = loadState(config.stateDir)
  const verdict = guard({ config, state, day, now, claimedToday })
  if (verdict.skip) {
    logLine(out.log, `跳过:${verdict.reason}`)
    return { code: 0, text: `跳过:${verdict.reason}`, skipped: true }
  }

  fs.mkdirSync(config.stateDir, { recursive: true })
  const lock = acquireLock(config.stateDir, { now })
  if (!lock.ok) {
    logLine(out.log, `跳过:另一个实例正在跑(${JSON.stringify(lock.holder)})`)
    return { code: 0, text: '跳过:另一个实例正在跑', skipped: true }
  }

  const lines = []
  let hardFail = 0
  try {
    for (const account of verdict.accounts) {
          let result = null
      try {
        result = await runAccount(config, account, day, out)
      } catch (error) {
        lines.push(`${account.name}:运行出错 ${error?.message ?? error}`)
        logLine(out.log, `${account.id} 出错:${error?.stack ?? error}`)
        hardFail += 1
        continue
      }

      const note = result.reason ?? (result.clicked ? 'claimed' : 'nothing-to-do')
      recordRun(state, {
        day, id: account.id, clicks: result.clicked ?? 0,
        before: result.before, after: result.after, delta: result.delta, note,
      })
      saveState(config.stateDir, state)
      logLine(out.log, `${account.id} 结果 ${JSON.stringify({ ok: result.ok, reason: result.reason, clicked: result.clicked, before: result.before, after: result.after, delta: result.delta })}`)

      if (result.reason === 'captcha' || (!result.ok && result.reason !== 'nothing-to-do')) hardFail += 1

      // 未登录:一行说清,别再去打红包接口(页面都读不到,读只会触发风控)
      if (result.reason === 'not-logged-in' || result.session?.reloginNeeded) {
        lines.push(`${account.name}  未登录 · 需要重新导 cookie(${path.basename(account.cookieFile)})`)
        hardFail += 1
        continue
      }
      if (result.session?.repaired) lines.push(`${account.name}  profile 坏了已重建(旧的挪到 ${path.basename(result.session.graveyard ?? '')})`)
      lines.push(`${account.name}  豆 ${result.before ?? result.after ?? '?'} · ${taskText(result)}`)

      try {
        const coupon = await couponStep(config, account, day, state, out)
        const key = `${account.id}:exchange`
        if (['redeemed', 'unconfirmed', 'none-available', 'not-affordable', 'blocked-risk'].includes(coupon.action)) {
          dayRecord(state, day)[key] = (dayRecord(state, day)[key] ?? 0) + 1
          saveState(config.stateDir, state)
        }
        lines.push(`        红包 ${couponLine(coupon)}`)
        if (coupon.action === 'status-failed') hardFail += 1
      } catch (error) {
        lines.push(`        红包检查失败 ${error?.message ?? error}`)
        logLine(out.log, `${account.id} 红包出错:${error?.stack ?? error}`)
        hardFail += 1
      }
    }
  } finally {
    releaseLock(config.stateDir)
  }

  const text = `淘宝闪购吃货豆 ${day}\n${lines.join('\n')}`
  // 发消息的三条理由:有变化 / 有失败 / 当天还没发过。第三条是心跳 —— 静默会让人以为没跑。
  // 2026-12-02 那次「没有触发」就是这么来的:程序跑了、退出码 0,只是没说话。
  const changed = hardFail > 0 || lines.some((line) => line.includes('+'))
  const dayState = dayRecord(state, day)
  const pinged = dayState.__pinged === true
  const worthNotifying = changed || (!pinged && config.dailyPing)
  if (worthNotifying && !config.dryRun) {
    const sent = await sendWecom(text, { webhookFile: config.webhookFile })
    logLine(out.log, `通知 ${sent.ok ? '已发' : `失败:${sent.error}`}`)
    if (sent.ok) {
      dayState.__pinged = true
      saveState(config.stateDir, state)
    }
  }
  return { code: hardFail ? 1 : 0, text, skipped: false, hardFail, notified: worthNotifying }
}

/** seed:自检 cookie 文件是否还能读到豆数。cookie 文件是真源,不需要写 profile。 */
export async function seed(cwd = process.cwd(), accountId) {
  const config = loadConfig(cwd)
  const account = config.accounts.find((one) => one.id === accountId) ?? config.accounts[0]
  if (!account) return { code: 1, text: '没有配置账号' }
  if (!fs.existsSync(account.cookieFile)) return { code: 1, text: `cookie 文件不存在:${account.cookieFile}` }
  const { readText, readPea } = await import('./page.js')
  const result = await withSession(config, account, async (cdp) => {
    await cdp.send('Page.navigate', { url: 'https://h5.ele.me/svip/task-list' })
    await new Promise((resolve) => setTimeout(resolve, 7000))
    return { pea: await readPea(cdp), text: await readText(cdp) }
  })
  const ok = typeof result.pea === 'number' && !/未登录/.test(result.text)
  return {
    code: ok ? 0 : 1,
    text: `豆 ${result.pea ?? '?'} · ${ok ? 'cookie 可用' : '仍是未登录,重新导 cookie'} · ${account.cookieFile}`,
  }
}
