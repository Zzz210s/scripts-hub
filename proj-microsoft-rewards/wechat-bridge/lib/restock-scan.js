// 补货监测的取数:从 sessions.db 取桌面端会话 → 抓兑换目录页 → 抓关注商品的 SKU 页(列全同款面额)。
// 只带 bing / microsoft / live 域的 cookie;把 storage_state 里的 cookie 全带上会被服务端 400。
import { DatabaseSync } from 'node:sqlite'
import { extractBalance, extractItems, matchesWatch } from './restock.js'

export const SHOP_URL = 'https://rewards.bing.com/redeem/cn/shop'
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'
const COOKIE_DOMAIN = /(^|\.)(bing\.com|microsoft\.com|live\.com)$/i
const TIMEOUT_MS = 20000

/** 读桌面端会话(最新的在前)。只取需要的两列,不读邮箱。 */
export function loadSessions(dbPath) {
    const db = new DatabaseSync(dbPath, { readOnly: true })
    try {
        return db
            .prepare("select platform, storage_state from sessions where lower(platform) = 'desktop' order by updated_at desc")
            .all()
    } finally {
        db.close()
    }
}

/** 从 Playwright storage_state 里挑出 bing / microsoft / live 域的 cookie。 */
export function cookieHeader(storageState) {
    try {
        const state = typeof storageState === 'string' ? JSON.parse(storageState) : storageState
        const cookies = Array.isArray(state?.cookies) ? state.cookies : []
        return cookies
            .filter(cookie => COOKIE_DOMAIN.test(String(cookie.domain ?? '')))
            .map(cookie => `${cookie.name}=${cookie.value}`)
            .join('; ')
    } catch {
        return ''
    }
}

async function fetchHtml(url, cookie, fetchImpl) {
    const response = await fetchImpl(url, {
        headers: { 'User-Agent': UA, Cookie: cookie, 'Accept-Language': 'zh-CN,zh;q=0.9' },
        signal: AbortSignal.timeout(TIMEOUT_MS)
    })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const html = await response.text()
    if (!html.includes('\\"items\\":')) throw new Error('页面里没有商品数据,可能会话已失效')
    return html
}

/**
 * 扫描兑换目录 + 关注商品的全部规格。返回 { items, balance }。
 * 依次尝试各桌面端会话,第一个能完整读到的为准;某个 SKU 页失败也换下一个会话重来。
 */
export async function scanCatalog(sessions, { fetchImpl = fetch, log = () => {} } = {}) {
    const errors = []
    for (const session of sessions ?? []) {
        const cookie = cookieHeader(session.storage_state)
        if (!cookie) continue
        try {
            const shopHtml = await fetchHtml(SHOP_URL, cookie, fetchImpl)
            const watched = extractItems(shopHtml).filter(matchesWatch)
            if (!watched.length) throw new Error('目录页里没有关注商品')
            const merged = new Map(watched.map(item => [item.id, item]))
            const skuUrls = [...new Set(watched.map(item => item.href).filter(href => href.includes('/redeem/sku/')))]
            for (const url of skuUrls) {
                const skuHtml = await fetchHtml(url, cookie, fetchImpl)
                for (const item of extractItems(skuHtml).filter(matchesWatch)) merged.set(item.id, item)
            }
            return { items: [...merged.values()], balance: extractBalance(shopHtml) }
        } catch (error) {
            errors.push(error?.message ?? String(error))
            log(`[RESTOCK] 该会话读取失败,换下一个 · ${errors.at(-1)}`)
        }
    }
    throw new Error(errors.slice(0, 3).join(' | ') || 'sessions.db 里没有可用的桌面端会话')
}
