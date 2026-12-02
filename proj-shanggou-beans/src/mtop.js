// 只读的 mtop 客户端:签名、令牌刷新、重放。写操作一律不走这里 —— 领取/兑换的 act 会被判风控,
// 那是页面点击层的活。网关固定 waimai-guide.ele.me(guide-acs 会返回 x5sec 验证页)。
import crypto from 'node:crypto'

const APPKEY = '12574478'
const HOSTS = ['https://waimai-guide.ele.me/h5', 'https://acs.m.taobao.com/h5']
const UA = 'Mozilla/5.0 (Linux; Android 13; SM-G991B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36'

export const parseJar = (text) =>
  String(text)
    .split('; ')
    .map((one) => {
      const eq = one.indexOf('=')
      return eq > 0 ? { name: one.slice(0, eq).trim(), value: one.slice(eq + 1).trim() } : null
    })
    .filter((one) => one && one.name && one.value)

const tokenOf = (jar) => {
  const hit = jar.find((one) => one.name === '_m_h5_tk')
  return hit ? hit.value.split('_')[0] : ''
}

/** 把响应的 Set-Cookie 并进 jar。空值(服务端删 cookie)不许覆盖非空值 —— 否则令牌会被抹成空串。 */
function absorb(jar, headers) {
  const lines = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : []
  for (const line of lines) {
    const first = line.split(';')[0]
    const eq = first.indexOf('=')
    if (eq < 1) continue
    const name = first.slice(0, eq).trim()
    const value = first.slice(eq + 1).trim()
    if (!name || !value) continue
    const existing = jar.find((one) => one.name === name)
    if (existing) existing.value = value
    else jar.push({ name, value })
  }
}

export const jarText = (jar) => jar.map((one) => `${one.name}=${one.value}`).join('; ')

/** 调一次 mtop(自动处理令牌过期:换 token 后重签重放,最多 3 次)。 */
export async function call(api, data, { jar, version = '1.0', fetchImpl = fetch, host = HOSTS[0] } = {}) {
  let last = null
  let lastError = null
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const t = Date.now()
    const dataStr = JSON.stringify(data)
    const sign = crypto.createHash('md5').update(`${tokenOf(jar)}&${t}&${APPKEY}&${dataStr}`).digest('hex')
    const url = `${host}/${api}/${version}/?jsv=2.6.1&appKey=${APPKEY}&t=${t}&sign=${sign}&api=${api}&v=${version}&type=originaljson&dataType=json`
    let res
    try {
      res = await fetchImpl(url, {
        method: 'POST',
        headers: {
          Cookie: jarText(jar),
          'User-Agent': UA,
          'Content-Type': 'application/x-www-form-urlencoded',
          Referer: 'https://h5.ele.me/',
          Origin: 'https://h5.ele.me',
        },
        body: new URLSearchParams({ data: dataStr }).toString(),
      })
    } catch (error) {
      lastError = error
      continue
    }
    absorb(jar, res.headers)
    last = await res.json().catch(() => null)
    const ret = last?.ret?.[0] ?? ''
    if (!/TOKEN_EMPTY|TOKEN_EXOIRED|TOKEN_EXPIRED/i.test(ret)) return { json: last, ret, error: null }
  }
  return { json: last, ret: last?.ret?.[0] ?? '', error: lastError }
}

/** langrisser 查询的薄封装:一次问一个 resId。 */
export async function langrisser(resId, { jar, callSource = 'foodie_pea_main', data = {}, lng = 116.4074, lat = 39.9042 } = {}) {
  return call('mtop.alibaba.svip.langrisser.query', {
    callSource,
    lgrsRequestItems: JSON.stringify([{ resId: String(resId), data }]),
    extra: JSON.stringify({ source: 'mtop' }),
    longitude: lng,
    latitude: lat,
  }, { jar })
}

export const RES = {
  // 吃货豆频道-豆兑子频道-顶部信息:peaAccountBalance(豆余额)
  balance: '1541110',
  // 顶部红包兑换卡:type 201,amount/count/costFoodiePea/status/validDaysMsg
  hongbaoCard: '1540105',
  // 吃货豆频道-豆兑子频道-红包天天兑:商品混排(餐饮爆红包、支付红包、跑腿红包都在里面)
  beanShop: '1551011',
}
