// 支付红包:读状态(持有/到期/余额)、在兑红包页里找可兑的支付红包、点兑换。
// 读状态走只读 mtop(签名有效,写入才被风控);兑换走页面点击 —— 与领豆同一条路。
import { call, langrisser, RES } from './mtop.js'
import { evaluate, sleep } from './cdp.js'
import { PAGE_TEXT } from './probe.js'

export const SHOP_PAGE = 'https://air.tb.ele.me/app/conch-page/svip-foodie-page/home?pha=true&navType=4&status_bar_transparent=true&hideNavbar=1&insideWeb=1'

/**
 * 只读状态:持有张数、到期提示、豆余额、红包卡(超级吃货卡那种)。
 * 读失败时 beans/held 返回 **null**,绝不填 0 —— 「0 豆」和「读不到豆」在业务上是两件事,
 * 2026-12-02 就因为把失败渲染成 0,差点把一次正常状态误报成「豆被扣光了」。
 */
export async function readStatus(jar) {
  const home = await call('mtop.alsc.svip.foodie.queryhomepage', {}, { jar })
  const balance = await langrisser(RES.balance, { jar })
  const card = await langrisser(RES.hongbaoCard, { jar })
  const homeData = home.json?.data?.data
  const balanceValue = balance.json?.data?.data?.[RES.balance]?.data?.[0]?.peaAccountBalance
  const cardNode = card.json?.data?.data?.[RES.hongbaoCard]?.data?.[0]
  const supply = cardNode?.supplies?.[0]
  const homeOk = /^SUCCESS/.test(home.ret ?? '') && homeData
  const balanceOk = Number.isFinite(Number(balanceValue))
  const problems = []
  if (!homeOk) problems.push(`持有数读取失败(${home.ret || '无响应'})`)
  if (!balanceOk) problems.push(`豆余额读取失败(${balance.ret || '无响应'})`)
  return {
    ok: homeOk && balanceOk,
    errors: problems,
    held: homeOk ? Number(homeData.couponAssert?.available ?? 0) : null,
    notice: homeData?.couponAssert?.notice ?? '',
    expiryText: homeData?.expireNoticeVO?.text ?? '',
    beans: balanceOk ? Number(balanceValue) : null,
    card: supply
      ? {
          title: supply.title ?? '',
          amount: supply.amount ?? null,
          count: supply.count ?? null,
          cost: cardNode?.costFoodiePea ?? null,
          lack: cardNode?.peaLack ?? null,
          status: supply.status ?? '',
          validDaysMsg: supply.validDaysMsg ?? '',
        }
      : null,
    ret: home.ret,
  }
}

/**
 * 页面里的卡片自己是数据源:每张卡带 data-ltracker-datalist,里面写着
 * supply_name=支付红包^price_pea=499^planid=...^supply_id=...。
 * 面额(¥1/¥0.5)在卡片里是图片,textContent 取不到 —— 所以用豆价当「面额大小」的代理:
 * 同一类红包里豆价越高,面额越大(实测 ¥1=499 豆、¥0.5=199 豆)。
 */
const SCAN = `(() => {
  const out = [];
  for (const node of document.querySelectorAll('[data-ltracker-datalist]')) {
    const raw = node.getAttribute('data-ltracker-datalist') || '';
    // 属性长这样: supply_id=...^coupon_status=1^supply_name=支付红包^price_pea=499^planid=...
    // 用 split 拆键值,不写正则 —— 省掉一层转义,改版时也好读。
    const parts = {};
    for (const segment of raw.split('^')) {
      const eq = segment.indexOf('=');
      if (eq > 0) parts[segment.slice(0, eq)] = segment.slice(eq + 1);
    }
    if (!parts.supply_name) continue;
    const r = node.getBoundingClientRect();
    out.push({
      name: parts.supply_name,
      beans: Number(parts.price_pea || 0),
      supplyId: parts.supply_id || '',
      planId: parts.planid || '',
      couponStatus: parts.coupon_status || '',
      x: Math.round(r.left + r.width / 2),
      y: Math.round(r.top + r.height / 2),
      w: Math.round(r.width), h: Math.round(r.height),
    });
  }
  const seen = new Map();
  for (const one of out) {
    const key = one.name + '|' + one.beans + '|' + one.supplyId;
    if (!seen.has(key)) seen.set(key, one);
  }
  return [...seen.values()];
})()`

const EXPIRY_DAYS = Number(process.env.SHANGGOU_EXPIRY_WARN_DAYS || 3)

/** 「12.31日到期」→ 距离今天还有几天;解析不出来返回 null。 */
export function daysUntil(text, now = new Date()) {
  const matched = /(\d{1,2})\s*[.\-月]\s*(\d{1,2})\s*日?\s*到期/.exec(String(text ?? ''))
  if (!matched) return null
  const month = Number(matched[1])
  const day = Number(matched[2])
  let year = now.getFullYear()
  let target = new Date(year, month - 1, day, 23, 59, 59)
  if (target.getTime() < now.getTime() - 86400000) target = new Date(year + 1, month - 1, day, 23, 59, 59)
  return Math.round((target.getTime() - now.getTime()) / 86400000)
}

export const expiryWarning = (text, now) => {
  const days = daysUntil(text, now)
  return days === null ? null : { days, warn: days <= EXPIRY_DAYS }
}

/** 打开兑红包页、滚到底,列出可兑的支付红包(豆价降序 = 面额降序)。 */
export async function findPayCoupons(cdp, { scrolls = 6, only = '支付红包' } = {}) {
  await cdp.send('Page.navigate', { url: SHOP_PAGE })
  await sleep(9000)
  const found = new Map()
  for (let i = 0; i <= scrolls; i += 1) {
    const batch = (await evaluate(cdp, SCAN)) ?? []
    for (const one of batch) {
      const key = `${one.name}|${one.beans}|${one.supplyId}`
      if (!found.has(key)) found.set(key, one)
    }
    await evaluate(cdp, 'window.scrollBy(0, Math.round(window.innerHeight * 0.85)); 1')
    await sleep(1600)
  }
  const all = [...found.values()]
  const pay = all.filter((one) => one.name === only).sort((a, b) => b.beans - a.beans)
  return {
    list: pay,
    all,
    short: pay.map((one) => `${one.name}@${one.beans}豆`),
    others: [...new Set(all.map((one) => one.name))],
  }
}
