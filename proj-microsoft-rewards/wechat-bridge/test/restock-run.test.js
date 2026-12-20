// 补货监测流程(基线 / 补货推送 / 静默 / 失败限频)的离线测试:依赖全部注入。
import assert from 'node:assert/strict'
import test from 'node:test'

import { runRestock } from '../lib/restock-run.js'

const item = (id, fullTitle, price, inStock) => ({
    id,
    title: fullTitle.split(' ')[0],
    fullTitle,
    price,
    href: `https://rewards.bing.com/redeem/sku/${id}`,
    inStock
})
const KFC_OUT = item('000899036006', '肯德基消费券 100元', 19305, false)
const KFC_IN = { ...KFC_OUT, inStock: true }
const TMALL200_IN = item('000899036018', '天猫超市礼品卡 200元', 38610, true)
const NOW = new Date('2026-12-20T11:45:00Z') // 北京时间 19:45

function harness({ prev = null, scan, now = NOW, dryRun = false } = {}) {
    const calls = { writes: [], broadcasts: [], logs: [], scans: 0 }
    const deps = {
        scan: async () => {
            calls.scans += 1
            if (scan instanceof Error) throw scan
            return scan
        },
        readState: () => prev,
        writeState: value => calls.writes.push(value),
        broadcast: async text => {
            calls.broadcasts.push(text)
            return ['企业微信: 成功']
        },
        dryRun,
        now,
        log: line => calls.logs.push(line)
    }
    return { calls, run: () => runRestock(deps) }
}

test('首次运行:只记基线不推送,落盘商品与余额', async () => {
    const { calls, run } = harness({ scan: { items: [KFC_OUT, TMALL200_IN], balance: 19618 } })
    const result = await run()
    assert.equal(result.ok, true)
    assert.equal(result.firstRun, true)
    assert.deepEqual(result.restocks, [])
    assert.equal(result.notified, false)
    assert.equal(calls.broadcasts.length, 0)
    assert.equal(calls.writes.length, 1)
    assert.equal(calls.writes[0].balance, 19618)
    assert.deepEqual(calls.writes[0].items.map(i => i.id), ['000899036006', '000899036018'])
    assert.ok(calls.logs.some(line => line.includes('首次运行:只记基线')))
})

test('补货且可兑换:只推余额够兑的那件,新状态两件都落盘', async () => {
    const prev = { items: [KFC_OUT], balance: 19618 }
    const { calls, run } = harness({ prev, scan: { items: [KFC_IN, TMALL200_IN], balance: 19618 } })
    const result = await run()
    assert.equal(result.notified, true)
    assert.deepEqual(result.restocks.map(i => i.id), ['000899036006', '000899036018'])
    assert.deepEqual(result.redeemable.map(i => i.id), ['000899036006'])
    assert.equal(calls.broadcasts.length, 1)
    const text = calls.broadcasts[0]
    assert.match(text, /^微软积分 · 兑换补货 · 2026-12-20 19:45 · 补货提醒\n\n/)
    assert.match(text, /肯德基消费券 100元 · 19,305 分 · 够兑\nhttps:\/\/rewards\.bing\.com\/redeem\/sku\/000899036006/)
    assert.doesNotMatch(text, /天猫超市|38,610/)
    assert.match(text, /当前积分 19,618 分$/)
    assert.doesNotMatch(text, /[()（）]/)
    assert.equal(calls.writes.length, 1)
    assert.deepEqual(calls.writes[0].items.map(i => i.inStock), [true, true])
    assert.ok(calls.logs.includes('[RESTOCK] 补货 2 件:肯德基消费券 100元 · 天猫超市礼品卡 200元'))
    assert.ok(calls.logs.includes('[RESTOCK] 可兑换且有货 1 件:肯德基消费券 100元'))
})

test('补货但积分不够兑或余额未知:不推送,仍更新状态,不会反复提醒', async () => {
    for (const balance of [19000, null, undefined]) {
        const prev = { items: [KFC_OUT], balance: 99999 }
        const { calls, run } = harness({ prev, scan: { items: [KFC_IN], balance } })
        const result = await run()
        assert.equal(result.ok, true)
        assert.equal(result.notified, false)
        assert.equal(result.restocks.length, 1)
        assert.deepEqual(result.redeemable, [])
        assert.equal(calls.broadcasts.length, 0)
        assert.equal(calls.writes.length, 1)
        assert.equal(calls.writes[0].items[0].inStock, true)
        assert.ok(calls.logs.includes('[RESTOCK] 补货商品积分不够兑或余额未知:不推送'))
    }
})

test('没有新补货:不推送,但仍更新状态', async () => {
    const prev = { items: [KFC_OUT, TMALL200_IN], balance: 19618 }
    const { calls, run } = harness({ prev, scan: { items: [KFC_OUT, TMALL200_IN], balance: 20000 } })
    const result = await run()
    assert.equal(result.ok, true)
    assert.equal(result.firstRun, false)
    assert.deepEqual(result.restocks, [])
    assert.equal(calls.broadcasts.length, 0)
    assert.equal(calls.writes.length, 1)
    assert.equal(calls.writes[0].balance, 20000)
    assert.ok(calls.logs.some(line => line.includes('没有新补货')))
})

test('--dry:预览补货文案但不发送、不写状态;首次运行同样不写', async () => {
    const prev = { items: [KFC_OUT] }
    const restock = harness({ prev, scan: { items: [KFC_IN], balance: 19618 }, dryRun: true })
    const result = await restock.run()
    assert.equal(result.ok, true)
    assert.match(result.text, /兑换补货/)
    assert.equal(restock.calls.broadcasts.length, 0)
    assert.equal(restock.calls.writes.length, 0)
    assert.ok(restock.calls.logs.some(line => line.includes('--dry 预览')))

    const baseline = harness({ prev: null, scan: { items: [KFC_OUT], balance: 1 }, dryRun: true })
    await baseline.run()
    assert.equal(baseline.calls.broadcasts.length, 0)
    assert.equal(baseline.calls.writes.length, 0)
})

test('读取失败:首次推一条 action,同一天不重复,次日再提醒', async () => {
    const first = harness({ prev: null, scan: new Error('HTTP 400') })
    const r1 = await first.run()
    assert.equal(r1.ok, false)
    assert.equal(r1.notified, true)
    assert.equal(first.calls.broadcasts.length, 1)
    assert.equal(first.calls.broadcasts[0].split('\n')[0], '微软积分 · 兑换补货 · 2026-12-20 · 需要你处理')
    assert.match(first.calls.broadcasts[0], /HTTP 400/)
    assert.equal(first.calls.writes.length, 1)
    assert.equal(first.calls.writes[0].failNotifiedDay, '2026-12-20')

    const sameDay = harness({ prev: first.calls.writes[0], scan: new Error('HTTP 502') })
    const r2 = await sameDay.run()
    assert.equal(r2.ok, false)
    assert.equal(r2.notified, false)
    assert.equal(sameDay.calls.broadcasts.length, 0)
    assert.equal(sameDay.calls.writes.length, 0)

    const nextDay = harness({
        prev: first.calls.writes[0],
        scan: new Error('页面里没有商品数据'),
        now: new Date('2026-12-21T02:00:00Z') // 北京时间 10:00
    })
    const r3 = await nextDay.run()
    assert.equal(r3.notified, true)
    assert.equal(nextDay.calls.broadcasts[0].split('\n')[0], '微软积分 · 兑换补货 · 2026-12-21 · 需要你处理')
})

test('失败提醒在 --dry 下不发送不写;失败后成功仍保留当日已提醒标记', async () => {
    const dry = harness({ prev: null, scan: new Error('HTTP 400'), dryRun: true })
    const r0 = await dry.run()
    assert.equal(r0.notified, false)
    assert.equal(dry.calls.broadcasts.length, 0)
    assert.equal(dry.calls.writes.length, 0)

    const prev = { items: [KFC_OUT], failNotifiedDay: '2026-12-20' }
    const ok = harness({ prev, scan: { items: [KFC_IN], balance: 19618 } })
    await ok.run()
    assert.equal(ok.calls.writes.length, 1)
    assert.equal(ok.calls.writes[0].failNotifiedDay, '2026-12-20')

    const noFlag = harness({ prev: { items: [KFC_OUT] }, scan: { items: [KFC_IN], balance: 19618 } })
    await noFlag.run()
    assert.equal('failNotifiedDay' in noFlag.calls.writes[0], false)
})

test('日志:每件商品一行状态,补货时记明细', async () => {
    const prev = { items: [KFC_OUT] }
    const { calls, run } = harness({ prev, scan: { items: [KFC_IN, TMALL200_IN], balance: 19618 } })
    await run()
    assert.ok(calls.logs.some(line => line === '[RESTOCK] 关注商品 2 件 · 有货 2 件 · 当前积分 19618'))
    assert.ok(calls.logs.includes('[RESTOCK] 有货 · 000899036006 · 肯德基消费券 100元 · 19305 分'))
    assert.ok(calls.logs.includes('[RESTOCK] 有货 · 000899036018 · 天猫超市礼品卡 200元 · 38610 分'))
    assert.ok(calls.logs.some(line => line.includes('补货 2 件:肯德基消费券 100元 · 天猫超市礼品卡 200元')))
    assert.ok(calls.logs.includes('[RESTOCK] 可兑换且有货 1 件:肯德基消费券 100元'))
})
