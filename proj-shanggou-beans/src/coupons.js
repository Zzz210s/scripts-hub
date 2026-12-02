// 支付红包:读状态(持有/到期/余额)、在兑红包页里找可兑的支付红包、点兑换。
// 读状态走只读 mtop(签名有效,写入才被风控);兑换走页面点击 —— 与领豆同一条路。
import { call, langrisser, RES } from './mtop.js'
import { evaluate, sleep } from './cdp.js'
import { PAGE_TEXT } from './probe.js'

export const SHOP_PAGE = 'https://air.tb.ele.me/app/conch-page/svip-foodie-page/home?pha=true&navType=4&status_bar_transparent=true&hideNavbar=1&insideWeb=1'

/** 只读状态:持有张数、到期提示、豆余额、红包卡(超级吃货卡那种)。 */
export async function readStatus(jar) {
  const home = await call('mtop.alsc.svip.foodie.queryhomepage', {}, { jar })
  const data = home.json?.data?.data ?? {}
  const balance = await langrisser(RES.balance, { jar })
  const card = await langrisser(RES.hongbaoCard, { jar })
  const cardNode = card.json?.data?.data?.[RES.hongbaoCard]?.data?.[0]
  const supply = cardNode?.supplies?.[0]
  return {
    held: Number(data.couponAssert?.available ?? 0),
    notice: data.couponAssert?.notice ?? '',
    expiryText: data.expireNoticeVO?.text ?? '',
    beans: Number(balance.json?.data?.data?.[RES.balance]?.data?.[0]?.peaAccountBalance ?? 0),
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
    ok: home.ret?.startsWith('SUCCESS') || home.ret === '',
    ret: home.ret,
  }
}

/** 页面里的支付红包卡片:「¥1满0可用支付红包499」。正则取面额与豆价,不依赖 class 名。 */
const SCAN = `(() => {
  const out = [];
  const re = /¥\\s*([\\d.]+)\\s*满\\s*(\\d+)\\s*可用\\s*支付红包\\s*(\\d+)/;
  const nodes = [...document.querySelectorAll('div,span,a,p,li')];
  for (const node of nodes) {
    const label = (node.innerText || '').trim().replace(/\\s+/g, ' ');
    if (label.length > 60) continue;
    const hit = re.exec(label);
    if (!hit) continue;
    const r = node.getBoundingClientRect();
    if (r.width < 20 || r.height < 12) continue;
    out.push({
      amount: Number(hit[1]), threshold: Number(hit[2]), beans: Number(hit[3]),
      x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2),
      text: label,
    });
  }
  // 同一张卡会被父子节点重复命中:按 (面额,豆价) 去重,留最外层的坐标
  const seen = new Map();
  for (const one of out) {
    const key = one.amount + '|' + one.beans;
    if (!seen.has(key)) seen.set(key, one);
  }
  return [...seen.values()].sort((a, b) => b.amount - a.amount);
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

/** 打开兑红包页、滚到底,列出可兑的支付红包(面额降序)。 */
export async function findPayCoupons(cdp, { scrolls = 5 } = {}) {
  await cdp.send('Page.navigate', { url: SHOP_PAGE })
  await sleep(9000)
  for (let i = 0; i < scrolls; i += 1) {
    await evaluate(cdp, 'window.scrollBy(0, Math.round(window.innerHeight * 0.85)); 1')
    await sleep(1600)
  }
  const list = (await evaluate(cdp, SCAN)) ?? []
  const text = await evaluate(cdp, PAGE_TEXT)
  return { list, text, short: list.map((one) => `¥${one.amount}/${one.beans}豆`) }
}

/**
 * 兑一张:点卡片 → 若有二次确认就点确认 → 等结算页退回来。
 * 只点一次,不重试 —— 兑换是不可逆的写操作,重复点的代价是重复扣豆。
 */
export async function redeem(cdp, target) {
  const click = async (x, y) => {
    for (const type of ['mousePressed', 'mouseReleased']) {
      await cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 })
    }
  }
  await click(target.x, target.y)
  await sleep(4000)

  const confirm = await evaluate(cdp, `(() => {
    const nodes = [...document.querySelectorAll('button,div,span,a')];
    for (const node of nodes) {
      const label = (node.innerText || '').trim();
      if (!/^(确认兑换|确定兑换|立即兑换|确认|兑换)$/.test(label)) continue;
      const r = node.getBoundingClientRect();
      if (r.width < 20 || r.height < 10) continue;
      return { label, x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
    }
    return null;
  })()`)
  if (confirm) {
    await click(confirm.x, confirm.y)
    await sleep(4000)
  }
  return { confirmLabel: confirm?.label ?? null, href: await evaluate(cdp, 'location.href') }
}
