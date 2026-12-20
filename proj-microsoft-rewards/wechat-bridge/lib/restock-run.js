// 补货监测的流程:扫描 → 与上次状态比较 → 有补货就推送 → 落盘。
// 依赖全部注入,便于离线单测(不碰网络、不碰磁盘、不真发消息)。
import { beijingDay, buildFailureMessage, buildRestockMessage, describeItems, filterRedeemable, findRestocks } from './restock.js'

const errorText = error => String(error?.message ?? error ?? '未知错误').slice(0, 120)

export async function runRestock({
    scan,
    readState,
    writeState,
    broadcast,
    dryRun = false,
    now = new Date(),
    log = () => {}
}) {
    const prev = readState() ?? null
    let catalog
    try {
        catalog = await scan()
    } catch (error) {
        const reason = errorText(error)
        log(`[RESTOCK] 读取失败 · ${reason}`)
        const day = beijingDay(now)
        const notified = !dryRun && prev?.failNotifiedDay !== day
        if (notified) {
            writeState({ ...(prev ?? {}), failNotifiedDay: day, updatedAt: now.toISOString() })
            const text = buildFailureMessage({ reason, now })
            log(text)
            for (const line of await broadcast(text)) log(line)
        }
        return { ok: false, firstRun: false, restocks: [], redeemable: [], notified, text: null }
    }

    const items = catalog.items ?? []
    const firstRun = !prev?.items
    const restocks = firstRun ? [] : findRestocks(prev.items, items)
    const redeemable = filterRedeemable(restocks, catalog.balance)
    log(`[RESTOCK] 关注商品 ${items.length} 件 · 有货 ${items.filter(item => item.inStock).length} 件 · 当前积分 ${catalog.balance ?? '未知'}`)
    for (const line of describeItems(items)) log(`[RESTOCK] ${line}`)
    if (firstRun) log('[RESTOCK] 首次运行:只记基线,不推送')
    else if (!restocks.length) log('[RESTOCK] 没有新补货')
    else {
        log(`[RESTOCK] 补货 ${restocks.length} 件:${restocks.map(item => item.fullTitle).join(' · ')}`)
        if (redeemable.length) log(`[RESTOCK] 可兑换且有货 ${redeemable.length} 件:${redeemable.map(item => item.fullTitle).join(' · ')}`)
        else log('[RESTOCK] 补货商品积分不够兑或余额未知:不推送')
    }

    let notified = false
    let text = null
    if (redeemable.length) {
        text = buildRestockMessage({ items: redeemable, balance: catalog.balance, now })
        if (dryRun) {
            log('[RESTOCK] --dry 预览,不发送也不写状态')
            log(text)
            return { ok: true, firstRun, restocks, redeemable, notified: false, text }
        }
        log(text)
        const lines = await broadcast(text)
        for (const line of lines) log(line)
        notified = lines.some(line => /成功/.test(line))
    } else if (dryRun) {
        log('[RESTOCK] --dry 预览,不发送也不写状态')
        return { ok: true, firstRun, restocks, redeemable, notified: false, text }
    }

    writeState({
        updatedAt: now.toISOString(),
        balance: catalog.balance,
        items,
        ...(prev?.failNotifiedDay ? { failNotifiedDay: prev.failNotifiedDay } : {})
    })
    return { ok: true, firstRun, restocks, redeemable, notified, text }
}
