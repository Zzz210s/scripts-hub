// 页面点击层:把坐标点、找按钮、兑一张这三件事从 coupons.js 拆出来。
// 拆的原因很实际:一个文件放状态读取 + 扫描 + 点击会超过 200 行,而这三块改的频率完全不同。
import { evaluate, sleep } from './cdp.js'

/**
 * 把某张卡滚到视口中央再取坐标。必须分两步:scrollIntoView 之后布局还没算完,
 * 同一次 evaluate 里读 rect 会拿到滚动前的位置 —— 点下去就落空了(实测两次都点偏)。
 */
export async function centerOf(cdp, supplyId) {
  const found = await evaluate(cdp, `(() => {
    const node = [...document.querySelectorAll('[data-ltracker-datalist]')]
      .find((one) => (one.getAttribute('data-ltracker-datalist') || '').includes('supply_id=${supplyId}'));
    if (!node) return false;
    node.scrollIntoView({ block: 'center' });
    return true;
  })()`)
  if (!found) return null
  await sleep(1200)
  return evaluate(cdp, `(() => {
    const node = [...document.querySelectorAll('[data-ltracker-datalist]')]
      .find((one) => (one.getAttribute('data-ltracker-datalist') || '').includes('supply_id=${supplyId}'));
    if (!node) return null;
    const r = node.getBoundingClientRect();
    if (r.width < 20 || r.height < 20) return null;
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  })()`)
}

const FIND_CLICKABLE = (pattern, minW) => `(() => {
  const re = new RegExp(${JSON.stringify(pattern)});
  const nodes = [...document.querySelectorAll('button,div,span,a')];
  for (const node of nodes) {
    const label = (node.innerText || '').trim();
    if (!label || label.length > 24) continue;
    const flat = label.replace(/\s+/g, '');
    if (!re.test(flat)) continue;
    const r = node.getBoundingClientRect();
    if (r.width < ${minW} || r.height < 24 || r.top < 0 || r.bottom > window.innerHeight) continue;
    return { label, x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  }
  return null;
})()`

/**
 * 兑一张:点卡片 → 详情页底部的「499兑换」 → 可能还有一层「确认兑换」。
 * 只点一次,不重试 —— 兑换不可逆,重复点的代价是重复扣豆。
 */
export async function redeem(cdp, target) {
  const click = async (x, y) => {
    for (const type of ['mousePressed', 'mouseReleased']) {
      await cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 })
    }
  }
  // 兑换结果只能看接口回话:豆数与持有数都要等异步刷新,而且「今日已兑换过」这种拒绝
  // 既不扣豆也不发券(实测 2026-12-02),光看数字会误判成「点没生效」。
  const acts = new Map()
  let punish = false
  cdp.onEvent = (method, params) => {
    if (method !== 'Network.responseReceived') return
    const url = params.response.url
    if (/langrisser\.act/.test(url)) acts.set(params.requestId, params.response.status)
    // 风控惩罚页:punishTextFetch / newslidecaptcha 一出现,页面就变成「出错了」,点什么都白点
    if (/_____tmd_____\/(punish|newslidecaptcha)/.test(url)) punish = true
  }

  // 列表里的坐标是文档坐标:不先滚到视口中央,点下去会落在屏幕外
  const before = await evaluate(cdp, 'location.href')
  const center = await centerOf(cdp, target.supplyId)
  if (!center) return { ok: false, step: 'center-missing' }
  await click(center.x, center.y)
  await sleep(5000)
  // 卡片点击偶尔不跳转(懒加载列表里的图层错位):再点一次卡片标题作为兜底
  if ((await evaluate(cdp, 'location.href')) === before) {
    const title = await evaluate(cdp, `(() => {
      const card = [...document.querySelectorAll('[data-ltracker-datalist]')]
        .find((one) => (one.getAttribute('data-ltracker-datalist') || '').includes('supply_id=${target.supplyId}'));
      if (!card) return null;
      const label = [...card.querySelectorAll('div')].find((one) => one.id && one.id.endsWith('_itemTitle'));
      const node = label || card;
      node.scrollIntoView({ block: 'center' });
      const r = node.getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
    })()`)
    if (title) {
      await sleep(900)
      await click(title.x, title.y)
      await sleep(6000)
    }
  }

  // 详情页底部按钮的文字常是「499兑换」(金额与动词在同一行),所以匹配要宽松
  const first = await evaluate(cdp, FIND_CLICKABLE('兑换$', 120))
  if (!first) return { ok: false, step: 'no-redeem-button', href: await evaluate(cdp, 'location.href') }
  await click(first.x, first.y)
  await sleep(4000)

  const second = await evaluate(cdp, FIND_CLICKABLE('^(确认兑换|确定|确认)$', 60))
  if (second) {
    await click(second.x, second.y)
    await sleep(5000)
  }
  await sleep(3000)

  if (punish) return { ok: false, step: 'punish', msgInfo: '页面被风控惩罚(滑块验证)', msgCode: null }

  let answer = null
  for (const [id] of acts) {
    try {
      const { body } = await cdp.send('Network.getResponseBody', { requestId: id })
      const parsed = JSON.parse(body)
      const data = parsed?.data ?? {}
      answer = { msgCode: String(data.msgCode ?? ''), msgInfo: data.msgInfo ?? '', success: data.success === true }
    } catch { /* 响应体已被回收 */ }
  }
  return {
    ok: answer?.success === true,
    msgCode: answer?.msgCode ?? null,
    msgInfo: answer?.msgInfo ?? null,
    firstLabel: first.label,
    secondLabel: second?.label ?? null,
  }
}
