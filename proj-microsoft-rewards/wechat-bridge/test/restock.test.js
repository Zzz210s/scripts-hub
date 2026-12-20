// 微软积分兑换补货监测:解析 / 补货判定 / 文案 / 会话 cookie / 目录扫描 的离线测试。
//   cd proj-microsoft-rewards/wechat-bridge && node --test test/
import assert from 'node:assert/strict'
import test from 'node:test'

import {
    buildFailureMessage,
    buildRestockMessage,
    extractBalance,
    extractItems,
    filterRedeemable,
    findRestocks,
    matchesWatch
} from '../lib/restock.js'
import { SHOP_URL, cookieHeader, scanCatalog } from '../lib/restock-scan.js'

const escapeFlight = value => JSON.stringify(value).replaceAll('"', '\\"')
const makeItem = ({ id, title, fullTitle, price, isDisabled, href = `/redeem/sku/${id}` }) => {
    const obj = {
        id, title, description: 'desc', price, originalPrice: price,
        isCouponEligible: true, href, order: 60, isShowcase: '$undefined',
        fullTitle, group: id, isVariable: false, ...(isDisabled !== undefined ? { isDisabled } : {}),
        descriptionHtml: '<div>hello</div>'
    }
    return obj
}
const pageHtml = (items, balance = 19618) =>
    `<html><script>self.__next_f.push([1,"...\\"balance\\":${balance},\\"isSignedIn\\":true,` +
    `\\"items\\":${escapeFlight(items)},\\"after\\":0"])</script></html>`

const KFC100 = makeItem({ id: '000899036006', title: '肯德基消费券', fullTitle: '肯德基消费券 100元', price: 19305, isDisabled: true })
const TMALL100 = makeItem({ id: '000899036014', title: '天猫超市礼品卡', fullTitle: '天猫超市礼品卡 100元', price: 19305, isDisabled: true })
const TMALL200 = makeItem({ id: '000899036018', title: '天猫超市礼品卡', fullTitle: '天猫超市礼品卡 200元', price: 38610 })
const WALMART200 = makeItem({ id: '000899036016', title: '沃尔玛礼品卡', fullTitle: '沃尔玛礼品卡 200元', price: 38610, isDisabled: false })
const METRO = makeItem({ id: '000899036001', title: '麦德龙超市消费券', fullTitle: '麦德龙超市消费券', price: 19305 })

test('解析商品页:isDisabled=true 是缺货;true 以外的写法都算有货', () => {
    const html = pageHtml([KFC100, TMALL200, WALMART200, { ...METRO, isDisabled: '$undefined' }])
    const items = extractItems(html)
    assert.equal(items.length, 4)
    const byId = new Map(items.map(item => [item.id, item]))
    assert.equal(byId.get('000899036006').inStock, false)
    assert.equal(byId.get('000899036006').fullTitle, '肯德基消费券 100元')
    assert.equal(byId.get('000899036006').price, 19305)
    assert.equal(byId.get('000899036006').href, 'https://rewards.bing.com/redeem/sku/000899036006')
    assert.equal(byId.get('000899036018').inStock, true) // isDisabled 缺省
    assert.equal(byId.get('000899036016').inStock, true) // isDisabled=false
    assert.equal(byId.get('000899036001').inStock, true) // "$undefined"
    assert.equal(extractBalance(html), 19618)
    assert.deepEqual(extractItems(''), [])
    assert.equal(extractBalance(''), null)
})

test('只关注肯德基 / 天猫超市 / 沃尔玛,麦德龙不算', () => {
    assert.equal(matchesWatch(KFC100), true)
    assert.equal(matchesWatch(TMALL100), true)
    assert.equal(matchesWatch(WALMART200), true)
    assert.equal(matchesWatch(METRO), false)
})

test('补货判定:缺货→有货才算;一直有货 / 变缺货 / 首次都不算', () => {
    assert.deepEqual(findRestocks(null, [KFC100]), [])
    const prev = [
        { id: '000899036006', inStock: false },
        { id: '000899036014', inStock: true },
        { id: '000899036016', inStock: true }
    ]
    const cur = [
        { id: '000899036006', inStock: true },
        { id: '000899036014', inStock: false },
        { id: '000899036016', inStock: true },
        { id: '000899036018', inStock: true } // 上次没有 → 新出现且有货
    ]
    const restocks = findRestocks(prev, cur).map(item => item.id)
    assert.deepEqual(restocks, ['000899036006', '000899036018'])
    // 新出现的、但当前缺货 → 不算
    assert.deepEqual(findRestocks(prev, [...cur, { id: '000899036009', inStock: false }]).map(i => i.id), restocks)

    const restored = findRestocks([{ id: '000899036006', inStock: false }], [
        { id: '000899036006', title: '肯德基消费券', fullTitle: '肯德基消费券 100元', price: 19305, href: 'https://rewards.bing.com/redeem/sku/000899036006', inStock: true }
    ])
    assert.equal(restored.length, 1)
})

test('可兑换筛选:有货且余额够才留;余额未知、差一分、缺货都不留', () => {
    const items = [
        { id: '1', price: 19305, inStock: true },
        { id: '2', price: 38610, inStock: true },
        { id: '3', price: 1, inStock: false }
    ]
    assert.deepEqual(filterRedeemable(items, 19618).map(i => i.id), ['1'])
    assert.deepEqual(filterRedeemable(items, 19305).map(i => i.id), ['1'])
    assert.deepEqual(filterRedeemable(items, 19304), [])
    assert.deepEqual(filterRedeemable(items, null), [])
    assert.deepEqual(filterRedeemable(items, undefined), [])
    assert.deepEqual(filterRedeemable(items, 38610).map(i => i.id), ['1', '2'])
})

test('补货文案:北京时间标题 + 每件标题价格与链接 + 余额够/差', () => {
    const now = new Date('2026-12-20T11:45:00Z') // 北京时间 19:45
    const text = buildRestockMessage({
        items: [
            { id: '000899036018', fullTitle: '天猫超市礼品卡 200元', price: 38610, href: 'https://rewards.bing.com/redeem/sku/000899036018' },
            { id: '000899036006', fullTitle: '肯德基消费券 100元', price: 19305, href: 'https://rewards.bing.com/redeem/sku/000899036006' }
        ],
        balance: 19618,
        now
    })
    const lines = text.split('\n')
    assert.equal(lines[0], '微软积分 · 兑换补货 · 2026-12-20 19:45 · 补货提醒')
    assert.equal(lines[1], '')
    assert.equal(lines[2], '肯德基消费券 100元 · 19,305 分 · 够兑')
    assert.equal(lines[3], 'https://rewards.bing.com/redeem/sku/000899036006')
    assert.equal(lines[4], '天猫超市礼品卡 200元 · 38,610 分 · 差 18,992 分')
    assert.equal(lines[5], 'https://rewards.bing.com/redeem/sku/000899036018')
    assert.equal(lines[6], '当前积分 19,618 分')
    assert.doesNotMatch(text, /[()（）]/)
})

test('余额未知或缺省:不编够/差,也不留余额行;余额刚好等于价格算够兑', () => {
    const item = { id: '1', fullTitle: '肯德基消费券 100元', price: 19305, href: 'https://x' }
    const unknown = buildRestockMessage({ items: [item], now: new Date('2026-12-20T11:45:00Z') })
    assert.match(unknown, /肯德基消费券 100元 · 19,305 分\n/)
    assert.doesNotMatch(unknown, /够兑|差 |当前积分/)
    const exact = buildRestockMessage({ items: [item], balance: 19305, now: new Date('2026-12-20T11:45:00Z') })
    assert.match(exact, /肯德基消费券 100元 · 19,305 分 · 够兑\n/)
    assert.match(exact, /当前积分 19,305 分/)
})

test('读不到目录的提醒:action 格式,纯日期,带原因', () => {
    const text = buildFailureMessage({ reason: 'HTTP 400', now: new Date('2026-12-20T11:45:00Z') })
    const lines = text.split('\n')
    assert.equal(lines[0], '微软积分 · 兑换补货 · 2026-12-20 · 需要你处理')
    assert.equal(lines[1], '')
    assert.match(lines[2], /^请你:/)
    assert.match(lines[3], /^原因:.*HTTP 400$/)
    assert.match(lines[4], /^不处理的后果:/)
})
