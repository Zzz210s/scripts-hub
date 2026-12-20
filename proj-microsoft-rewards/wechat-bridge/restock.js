#!/usr/bin/env node
// 微软积分商城「兑换补货」监测(宿主侧 node 直跑,每 30 分钟一次,不占容器)。
// 读 sessions/sessions.db 里的桌面端登录会话(只读),抓兑换目录与关注商品的 SKU 页;
// 关注 肯德基消费券 / 天猫超市礼品卡 / 沃尔玛礼品卡;缺货→有货即推企业微信。
// 用法:node wechat-bridge/restock.js [--dry]
//   --dry 只抓取并打印判定结果,不发送、不写状态
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { broadcast, channelStatus } from './lib/channels.js'
import { readStore, writeStore } from './lib/store.js'
import { runRestock } from './lib/restock-run.js'
import { loadSessions, scanCatalog } from './lib/restock-scan.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const DB = process.env.REWARDS_SESSIONS_DB || path.join(here, '..', 'sessions', 'sessions.db')
const log = line => console.log(line)

runRestock({
    scan: () => scanCatalog(loadSessions(DB), { log }),
    readState: () => readStore('restock', null),
    writeState: value => writeStore('restock', value),
    broadcast: async text => {
        if (!channelStatus().wecom) {
            log('[RESTOCK] 未配置企业微信 webhook,跳过发送')
            return []
        }
        return broadcast(text)
    },
    dryRun: process.argv.includes('--dry'),
    log
}).catch(error => {
    console.error(`[RESTOCK] 未预期错误 · ${error?.stack ?? error}`)
    process.exitCode = 1
})
