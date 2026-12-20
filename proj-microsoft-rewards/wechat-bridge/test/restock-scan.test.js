// 补货监测取数层(会话 cookie 与目录扫描)的离线测试,不联网。
import assert from 'node:assert/strict'
import test from 'node:test'

import { SHOP_URL, cookieHeader, scanCatalog } from '../lib/restock-scan.js'

const escapeFlight = value => JSON.stringify(value).replaceAll('"', '\\"')
const makeItem = ({ id, title, fullTitle, price, isDisabled }) => {
    return { id, title, price, href: `/redeem/sku/${id}`, fullTitle, isVariable: false, ...(isDisabled !== undefined ? { isDisabled } : {}), descriptionHtml: '<div>x</div>' }
}
const pageHtml = (items, balance = 19618) =>
    `...\\"balance\\":${balance},\\"items\\":${escapeFlight(items)},\\"tail\\":1`

const KFC100 = makeItem({ id: '000899036006', title: '肯德基消费券', fullTitle: '肯德基消费券 100元', price: 19305, isDisabled: true })
const TMALL100 = makeItem({ id: '000899036014', title: '天猫超市礼品卡', fullTitle: '天猫超市礼品卡 100元', price: 19305, isDisabled: true })
const TMALL200 = makeItem({ id: '000899036018', title: '天猫超市礼品卡', fullTitle: '天猫超市礼品卡 200元', price: 38610 })
const WALMART100 = makeItem({ id: '000899036015', title: '沃尔玛礼品卡', fullTitle: '沃尔玛礼品卡 100元', price: 19305, isDisabled: true })
const WALMART200 = makeItem({ id: '000899036016', title: '沃尔玛礼品卡', fullTitle: '沃尔玛礼品卡 200元', price: 38610 })
const METRO = makeItem({ id: '000899036001', title: '麦德龙超市消费券', fullTitle: '麦德龙超市消费券', price: 19305 })

const SESSION = JSON.stringify({
    cookies: [
        { name: 'wr', value: 'a', domain: '.bing.com' },
        { name: 'ms', value: 'b', domain: '.microsoft.com' },
        { name: 'live', value: 'c', domain: 'live.com' },
        { name: 'other', value: 'd', domain: 'example.com' },
        { name: 'evil', value: 'e', domain: 'evilbing.com' }
    ]
})

test('cookie 只挑 bing / microsoft / live 域;坏 JSON 返回空串', () => {
    assert.equal(cookieHeader(SESSION), 'wr=a; ms=b; live=c')
    assert.equal(cookieHeader('not json'), '')
    assert.equal(cookieHeader('{}'), '')
    assert.equal(cookieHeader({ cookies: [{ name: 'x', value: '1', domain: 'bing.com' }] }), 'x=1')
})

test('扫目录:过滤关注商品,再抓各自 SKU 页补齐同款面额', async () => {
    const fetched = []
    const pages = {
        [SHOP_URL]: pageHtml([KFC100, TMALL100, WALMART100, METRO]),
        'https://rewards.bing.com/redeem/sku/000899036006': pageHtml([KFC100]),
        'https://rewards.bing.com/redeem/sku/000899036014': pageHtml([TMALL100, TMALL200]),
        'https://rewards.bing.com/redeem/sku/000899036015': pageHtml([WALMART100, WALMART200])
    }
    const fetchImpl = async (url, options) => {
        fetched.push(url)
        assert.match(options.headers.Cookie, /^wr=a; ms=b; live=c$/)
        return { ok: true, status: 200, text: async () => pages[url] ?? '' }
    }
    const result = await scanCatalog([{ storage_state: SESSION }, { storage_state: '{}' }], { fetchImpl })
    assert.equal(result.balance, 19618)
    const byId = new Map(result.items.map(item => [item.id, item]))
    assert.deepEqual([...byId.keys()].sort(), ['000899036006', '000899036014', '000899036015', '000899036016', '000899036018'])
    assert.equal(byId.get('000899036006').inStock, false)
    assert.equal(byId.get('000899036014').inStock, false)
    assert.equal(byId.get('000899036018').inStock, true)
    assert.equal(byId.get('000899036016').inStock, true)
    assert.deepEqual(fetched, [
        SHOP_URL,
        'https://rewards.bing.com/redeem/sku/000899036006',
        'https://rewards.bing.com/redeem/sku/000899036014',
        'https://rewards.bing.com/redeem/sku/000899036015'
    ])
})

test('第一个会话失效就换下一个;某个 SKU 页失败也整体换下一个会话', async () => {
    const calls = []
    const fetchImpl = async (url, options) => {
        calls.push([url, options.headers.Cookie])
        if (options.headers.Cookie.includes('first=1')) return { ok: true, status: 200, text: async () => '<html>登录页</html>' }
        if (url === SHOP_URL) return { ok: true, status: 200, text: async () => pageHtml([KFC100]) }
        if (url.endsWith('000899036006') && options.headers.Cookie.includes('second=1')) {
            return { ok: false, status: 503, text: async () => '' }
        }
        return { ok: true, status: 200, text: async () => pageHtml([KFC100, { ...KFC100, isDisabled: false }]) }
    }
    const sessions = [
        { storage_state: { cookies: [{ name: 'first', value: '1', domain: '.bing.com' }] } },
        { storage_state: { cookies: [{ name: 'second', value: '1', domain: '.bing.com' }] } },
        { storage_state: SESSION }
    ]
    const logs = []
    const result = await scanCatalog(sessions, { fetchImpl, log: line => logs.push(line) })
    assert.equal(result.items.length, 1)
    assert.equal(result.items[0].inStock, true)
    assert.ok(logs.some(line => line.includes('目录页') || line.includes('页面里没有商品数据')))
    assert.ok(logs.some(line => line.includes('HTTP 503')))
    assert.ok(calls.some(([, cookie]) => cookie === 'wr=a; ms=b; live=c'))
})

test('所有会话都失败:抛错并带上最后一次原因', async () => {
    const fetchImpl = async () => ({ ok: false, status: 401, text: async () => '' })
    await assert.rejects(
        scanCatalog([{ storage_state: SESSION }], { fetchImpl }),
        /HTTP 401/
    )
    await assert.rejects(scanCatalog([], { fetchImpl }), /没有可用的桌面端会话/)
})
