// 探针:打开任意页面,记录它自己发出的 XHR(URL / 请求体 / 返回体),必要时按可见文字点一下。
// 页面一改版,resId、接口路径、兑换入口都可能变;与其猜,不如让它自己说。
import { evaluate, sleep } from './cdp.js'

const WATCH_MS = Number(process.env.PROBE_MS || 12000)

const LIST_ANCHORS = `(() => {
  const out = [];
  for (const node of document.querySelectorAll('a, [href], [data-href]')) {
    const href = node.getAttribute('href') || node.getAttribute('data-href') || '';
    const text = (node.innerText || '').trim().replace(/\\s+/g, ' ').slice(0, 30);
    if (!href || href.startsWith('javascript')) continue;
    if (/豆|兑换|红包|权益|会员|商城/.test(text + href)) out.push({ text, href: href.slice(0, 120) });
  }
  return out.slice(0, 25);
})()`

export const PAGE_TEXT = `(() => {
  const clone = document.body ? document.body.cloneNode(true) : null;
  if (!clone) return '';
  for (const bad of clone.querySelectorAll('script,style,svg')) bad.remove();
  return (clone.innerText || '').replace(/\\n{2,}/g, '\\n').trim().slice(0, 1200);
})()`

const INTERESTING = /\/h5\/mtop\.|restapi\//
const STATIC = /\.(png|jpe?g|svg|woff2?|css|gif|webp|js)(\?|$)/
const WANT_BODY = /foodie|weapon|exchange|sale|langrisser|coupon|packet/

/** 开始采集:返回 {calls, dump}。dump 把接口与返回体一起打出来(返回体才是真信息)。 */
export function startCapture(cdp, log = () => {}) {
  const calls = new Map()
  cdp.onEvent = (method, params) => {
    if (method === 'Network.requestWillBeSent') {
      const target = params.request.url
      if (!INTERESTING.test(target) || STATIC.test(target)) return
      const api = /\/h5\/([^/]+)\//.exec(target)?.[1] ?? target.replace(/^https?:\/\/[^/]+/, '').split('?')[0]
      calls.set(params.requestId, { api, method: params.request.method, body: params.request.postData ?? null })
    }
    if (method === 'Network.responseReceived') {
      const one = calls.get(params.requestId)
      if (one) one.status = params.response.status
    }
  }
  const dump = async (limit = 2200) => {
    log(`== 接口 ${calls.size} 个:`)
    for (const [id, one] of calls.entries()) {
      log(`- ${one.status ?? '?'} ${one.method} ${one.api}${one.body ? `  body=${String(one.body).slice(0, 200)}` : ''}`)
      if (!WANT_BODY.test(one.api)) continue
      try {
        const { body, base64Encoded } = await cdp.send('Network.getResponseBody', { requestId: id })
        const text = base64Encoded ? Buffer.from(body, 'base64').toString('utf8') : body
        if (text && text.length > 2) log(`    resp: ${text.slice(0, limit)}`)
      } catch { /* XHR 已被回收 */ }
    }
  }
  return { calls, dump }
}

export async function probe(cdp, url, { log = () => {} } = {}) {
  const { calls, dump } = startCapture(cdp, log)
  await cdp.send('Page.navigate', { url })
  await sleep(WATCH_MS)
  const href = await evaluate(cdp, 'location.href')
  const text = await evaluate(cdp, PAGE_TEXT)
  const anchors = (await evaluate(cdp, LIST_ANCHORS)) ?? []
  log(`== 落地: ${href}`)
  log(`== 文本:\n${text}`)
  log(`== 相关链接: ${JSON.stringify(anchors)}`)
  await dump()
  return { href, text, anchors, calls: [...calls.values()] }
}

const findText = (wanted) => `(() => {
  const nodes = [...document.querySelectorAll('div,span,button,a,p')];
  for (const node of nodes) {
    const label = (node.innerText || '').trim().replace(/\\s+/g, ' ');
    if (!label.includes(${JSON.stringify(wanted)}) || label.length > 40) continue;
    const r = node.getBoundingClientRect();
    if (r.width < 10 || r.height < 8) continue;
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), label };
  }
  return null;
})()`

/** 打开页面 → 按可见文字点一下 → 看落到哪、发了什么。兑换入口是 JS 路由,只能点不能猜 URL。 */
export async function clickText(cdp, url, text, { log = () => {}, settleMs = 9000 } = {}) {
  const { dump } = startCapture(cdp, log)
  await cdp.send('Page.navigate', { url })
  await sleep(settleMs)
  const hit = await evaluate(cdp, findText(text))
  log(`== 目标文字「${text}」: ${hit ? `${hit.label} @ ${hit.x},${hit.y}` : '没找到'}`)
  if (hit) {
    for (const type of ['mousePressed', 'mouseReleased']) {
      await cdp.send('Input.dispatchMouseEvent', { type, x: hit.x, y: hit.y, button: 'left', clickCount: 1 })
    }
    await sleep(settleMs)
  }
  log(`== 落地: ${await evaluate(cdp, 'location.href')}`)
  log(`== 文本:\n${await evaluate(cdp, PAGE_TEXT)}`)
  await dump(900)
  return { ok: Boolean(hit), href: await evaluate(cdp, 'location.href') }
}

const dumpNodes = (pattern) => `(() => {
  const re = new RegExp(${JSON.stringify(pattern)});
  const out = [];
  const nodes = [...document.querySelectorAll('div,span,button,a,p,img')];
  for (const node of nodes) {
    const label = (node.innerText || '').trim().replace(/\s+/g, ' ');
    if (!re.test(label) || label.length > 80) continue;
    const r = node.getBoundingClientRect();
    if (r.width < 8 || r.height < 6) continue;
    const btns = [...node.querySelectorAll('button,span,div')]
      .map((one) => (one.innerText || '').trim())
      .filter((text) => /^(兑换|去兑换|立即兑换|领取|已抢光|去使用)$/.test(text));
    out.push({
      tag: node.tagName, cls: String(node.className).slice(0, 40),
      x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2),
      w: Math.round(r.width), h: Math.round(r.height), label: label.slice(0, 60), btns: [...new Set(btns)],
    });
  }
  return out.slice(0, 20);
})()`

/** 把命中某段文字的元素连同它的按钮文字一起列出来,用于设计点击坐标。 */
export async function dumpNodesAt(cdp, url, pattern, { log = () => {}, settleMs = 10000, scrolls = 4 } = {}) {
  await cdp.send('Page.navigate', { url })
  await sleep(settleMs)
  // 列表是懒加载的:不滚到下面,支付红包那几张卡根本不在 DOM 里
  for (let i = 0; i < scrolls; i += 1) {
    await evaluate(cdp, 'window.scrollBy(0, Math.round(window.innerHeight * 0.8)); 1')
    await sleep(1800)
  }
  const nodes = (await evaluate(cdp, dumpNodes(pattern))) ?? []
  log(`== 命中「${pattern}」${nodes.length} 个:`)
  for (const one of nodes) log(`- ${JSON.stringify(one)}`)
  log(`== 落地: ${await evaluate(cdp, 'location.href')}`)
  return nodes
}
