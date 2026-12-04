// 红包这一步:读状态 → 判断要不要兑 → 找最大面额的支付红包 → 点兑换 → 读回校验。
// 从 src/run.js 拆出来,让调度层只负责「领豆 → 红包 → 记账 → 通知」的编排。
import fs from 'node:fs'
import path from 'node:path'
import { findPayCoupons, readStatus, expiryWarning } from './coupons.js'
import { redeem } from './click.js'
import { parseJar } from './mtop.js'
import { withSession } from './session.js'
import { sleep } from './cdp.js'

const logLine = (file, text) => {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.appendFileSync(file, `[${new Date().toLocaleString('zh-CN', { hour12: false })}] ${text}
`, 'utf8')
  } catch { /* 日志写不动不该让任务失败 */ }
}

/**
 * 红包:先读状态;持有 >=1 不动;持有 0 时找可兑的支付红包,挑最大面额兑一张。
 * 兑换只跑有限次数(默认 2 次/逻辑日),把「08:00 与 15:00 各试一次」交给调度实现。
 */
export async function couponStep(config, account, day, state, out) {
  const jar = parseJar(fs.readFileSync(account.cookieFile, 'utf8').trim())
  const status = await readStatus(jar)
  if (!status.ok) {
    logLine(out.log, `${account.id} 红包状态读取失败:${status.errors.join('; ')}`)
    return { action: 'status-failed', held: status.held, beans: status.beans, errors: status.errors, expiry: '' }
  }
  // 到期只看**手上真有的红包**:没持有时 expireNoticeVO 给的是卡的有效期(2027.04.09 那种),
  // 拿它算「还有几天到期」会一直显示几百天,没有意义。
  const warn = status.held > 0 ? expiryWarning(status.expiryText) : null
  out.lines = out.lines ?? []
  const summary = {
    held: status.held,
    beans: status.beans,
    expiry: status.expiryText,
    warnDays: warn?.days ?? null,
  }
  logLine(out.log, `${account.id} 红包状态 ${JSON.stringify(summary)}`)

  if (status.held >= 1) {
    return { ...summary, action: 'held-cap', note: `已持有 ${status.held} 张,不再兑换` }
  }

  const attempts = (state.days?.[day]?.[`${account.id}:exchange`] ?? 0)
  if (attempts >= config.exchangeAttempts) {
    return { ...summary, action: 'attempts-exhausted', note: `今天已试 ${attempts} 次` }
  }

  const shot = path.join(config.shotDir, `exchange-${day}-${account.id}.png`)
  return withSession(config, account, async (cdp) => {
    const { list, short } = await findPayCoupons(cdp)
    logLine(out.log, `${account.id} 可兑支付红包 ${list.length} 个 ${JSON.stringify(short)}`)
    if (!list.length) return { ...summary, action: 'none-available', note: '今天没有可兑支付红包' }

    const affordable = list.filter((one) => one.beans <= status.beans)
    if (!affordable.length) {
      return { ...summary, action: 'not-affordable', note: `最便宜 ¥${list[list.length - 1].amount} 要 ${list[list.length - 1].beans} 豆` }
    }
    const target = affordable[0]
    const result = await redeem(cdp, target)
    await sleep(2500)
    const after = await readStatus(jar)
    const ok = result.ok || after.held > status.held
    // 1006 = 今日已兑换过:不重试,今天到此为止(这个拒绝不扣豆也不发券)
    // 1006 说是「今日已兑换过」,但账上没券、豆也没减 —— 不能据此断言是额度问题
    const quotaUsed = result.msgCode === '1006'
    const blockedRisk = result.step === 'punish'
    logLine(out.log, `${account.id} 兑换 ${JSON.stringify({ target: target.beans, result, heldAfter: after.held, beansAfter: after.beans, ok, quotaUsed })}`)
    return {
      ...summary,
      action: ok ? 'redeemed' : blockedRisk ? 'blocked-risk' : quotaUsed ? 'rejected-1006' : 'failed',
      note: `¥${target.amount}`,
      beans: target.beans,
      msg: result.msgInfo ?? '',
      ok,
      after: { held: after.held, beans: after.beans },
      shot,
    }
  }, { port: config.port + 1 })
}

