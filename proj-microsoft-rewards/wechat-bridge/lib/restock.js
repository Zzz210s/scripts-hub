// 微软积分商城「兑换补货」监测的纯逻辑:解析商品页、判定有/缺货、比较两轮结果、生成提醒文案。
//
// 数据来自服务端渲染 HTML 里的 React flight 数据;HTML 字符串里引号被转义成 \" ,
// 所以下面的模式匹配的是「反斜杠 + 引号」。样例(节选):
//   \"items\":[{\"id\":\"000899036006\",\"title\":\"肯德基消费券\",...\"price\":19305,
//   ...\"href\":\"/redeem/sku/000899036006\",...\"isDisabled\":true,...\"fullTitle\":\"肯德基消费券 100元\"}]
// 判定口径:isDisabled 为 true 表示当前缺货(页面同时渲染「太受欢迎了,我们正在补货!敬请期待!」);
// 写成 "$undefined"、false 或缺省都表示有货。与账号余额无关。
export const WATCH_KEYWORDS = ['肯德基', '天猫超市', '沃尔玛']
export const REDEEM_BASE = 'https://rewards.bing.com'

const ITEM_START = /\\"id\\":\\"(\d+)\\",\\"title\\":\\"([^\\"]*)\\"/g

function field(chunk, key) {
    const hit = chunk.match(new RegExp('\\\\"' + key + '\\\\":(?:\\\\"([^\\\\"]*)\\\\"|([^,}]+))'))
    if (!hit) return undefined
    return hit[1] !== undefined ? hit[1] : hit[2]
}

/** 抽取页面 flight 数据里的商品对象(按 id 去重,后者覆盖前者)。 */
export function extractItems(html) {
    const text = String(html ?? '')
    const found = new Map()
    ITEM_START.lastIndex = 0
    let match
    while ((match = ITEM_START.exec(text))) {
        const next = text.indexOf('\\"id\\":\\"', match.index + match[0].length)
        let chunk = text.slice(match.index, next > 0 ? next : match.index + 5000)
        const descAt = chunk.indexOf('\\"descriptionHtml\\"')
        if (descAt > 0) chunk = chunk.slice(0, descAt)
        const href = field(chunk, 'href') ?? ''
        const price = Number(field(chunk, 'price'))
        found.set(match[1], {
            id: match[1],
            title: match[2],
            fullTitle: field(chunk, 'fullTitle') || match[2],
            href: href.startsWith('/') ? REDEEM_BASE + href : href,
            price: Number.isFinite(price) ? price : 0,
            inStock: field(chunk, 'isDisabled') !== 'true'
        })
    }
    return [...found.values()]
}

/** 页面里当前账号的积分余额;找不到返回 null。 */
export function extractBalance(html) {
    const hit = String(html ?? '').match(/\\"balance\\":(\d+)/)
    return hit ? Number(hit[1]) : null
}

/** 是否属于被关注的商品(肯德基 / 天猫超市 / 沃尔玛)。 */
export function matchesWatch(item) {
    const name = `${item?.title ?? ''} ${item?.fullTitle ?? ''}`
    return WATCH_KEYWORDS.some(word => name.includes(word))
}

/**
 * 补货判定:上一轮明确缺货、这一轮有货;或上一轮没出现、这一轮出现且有货。
 * 首轮没有上一轮状态时由调用方跳过(只落基线)。
 */
export function findRestocks(prevItems, curItems) {
    if (!prevItems) return []
    const list = Array.isArray(prevItems) ? prevItems : Object.values(prevItems)
    const prev = new Map(list.map(item => [item.id, item]))
    return curItems.filter(item => item.inStock && prev.get(item.id)?.inStock !== true)
}

/** 可兑换且有货:有货且余额明确够付。余额未知不算可兑换。 */
export function filterRedeemable(items, balance) {
    if (!Number.isFinite(balance)) return []
    return items.filter(item => item.inStock === true && balance >= item.price)
}

const NUMBER = new Intl.NumberFormat('en-US')

/** 用北京时间输出 'YYYY-MM-DD HH:MM'(宿主时区是什么都不影响)。 */
export function beijingStamp(date = new Date()) {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Shanghai',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23'
    }).formatToParts(date)
    const get = type => parts.find(part => part.type === type).value
    return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}`
}

export function beijingDay(date = new Date()) {
    return beijingStamp(date).slice(0, 10)
}

/** 补货提醒文案。每件一行标题 + 一行链接,余额不足写明还差多少分。不用圆括号。 */
export function buildRestockMessage({ items, balance = null, now = new Date() }) {
    const lines = [`微软积分 · 兑换补货 · ${beijingStamp(now)} · 补货提醒`, '']
    const sorted = [...items].sort((a, b) => a.price - b.price || a.id.localeCompare(b.id))
    for (const item of sorted) {
        const parts = [item.fullTitle, `${NUMBER.format(item.price)} 分`]
        if (balance !== null && Number.isFinite(balance)) {
            parts.push(balance >= item.price ? '够兑' : `差 ${NUMBER.format(item.price - balance)} 分`)
        }
        lines.push(parts.join(' · '))
        lines.push(item.href)
    }
    if (balance !== null && Number.isFinite(balance)) lines.push(`当前积分 ${NUMBER.format(balance)} 分`)
    return lines.join('\n')
}

/** 读不到目录时的 action 提醒;每天最多一条,频率由调用方控制。 */
export function buildFailureMessage({ reason, now = new Date() }) {
    return [
        `微软积分 · 兑换补货 · ${beijingDay(now)} · 需要你处理`,
        '',
        '请你:检查微软积分的登录会话是否还有效',
        `原因:兑换补货监测读不到商品目录 · ${reason}`,
        '不处理的后果:商品补货了也不会有提醒'
    ].join('\n')
}

/** 每件商品一行状态,写进运行日志便于事后核对。 */
export function describeItems(items) {
    return items.map(item => `${item.inStock ? '有货' : '缺货'} · ${item.id} · ${item.fullTitle} · ${item.price} 分`)
}
