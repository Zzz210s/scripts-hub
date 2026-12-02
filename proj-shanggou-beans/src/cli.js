// 命令行入口。容器与宿主跑同一套:`node src/cli.js <子命令>`。
//   run      一次完整运行(守卫 + 领取 + 通知),调度用这个
//   seed     检查 cookie 文件能否读到豆数(重导 cookie 后自检)
//   inspect  只读:打开任务页,打印页面文本、可点按钮与豆数,不点
//   claim    跳过守卫直接点一次,调试用
import fs from 'node:fs'
import path from 'node:path'
import { loadConfig } from './config.js'
import { sleep } from './cdp.js'
import { withSession } from './session.js'
import { claimInPage, listButtons, readPea, readText, screenshot, TASK_PAGE } from './page.js'
import { run, seed } from './run.js'
import { probe, clickText, dumpNodesAt } from './probe.js'

const CMD = process.argv[2] || 'run'
const accountArg = process.argv.find((one) => one.startsWith('--account='))?.split('=')[1]

const stamp = () => new Date().toISOString().replace(/[:.]/g, '-')

async function withBrowser(config, account, fn) {
  if (!account) throw new Error('没有可用账号:先写 secrets/accounts.json')
  return withSession(config, account, fn)
}

async function inspect(config, account) {
  return withBrowser(config, account, async (cdp) => {
    await cdp.send('Page.navigate', { url: process.env.TARGET || TASK_PAGE })
    await sleep(7000)
    const text = await readText(cdp)
    const buttons = (await listButtons(cdp)) ?? []
    const pea = await readPea(cdp)
    const file = await screenshot(cdp, path.join(config.shotDir, `inspect-${stamp()}.png`))
    console.log('== 账号:', account.id, account.name)
    console.log('== 豆:', pea)
    console.log('== 可点按钮:', buttons.length, JSON.stringify(buttons.slice(0, 8)))
    console.log('== 页面文本 ==')
    console.log(text)
    console.log('== 截图:', file)
    return 0
  })
}

async function claim(config, account) {
  return withBrowser(config, account, async (cdp) => {
    const file = path.join(config.shotDir, `claim-${stamp()}.png`)
    const result = await claimInPage(cdp, {
      maxClicks: config.maxClicks,
      onShot: file,
      log: (event) => console.log('  ·', JSON.stringify(event)),
    })
    console.log('== 结论:', JSON.stringify({
      ok: result.ok, reason: result.reason, clicked: result.clicked,
      before: result.before, after: result.after, delta: result.delta,
    }))
    return result.ok ? 0 : 1
  })
}

async function probePage(config, account) {
  const url = process.env.TARGET
  if (!url) throw new Error('probe 要 TARGET=<url>')
  return withBrowser(config, account, async (cdp) => {
    if (process.env.DUMP) {
      const nodes = await dumpNodesAt(cdp, url, process.env.DUMP, { log: (line) => console.log(line) })
      return nodes.length ? 0 : 1
    }
    if (process.env.CLICK) {
      const { ok } = await clickText(cdp, url, process.env.CLICK, { log: (line) => console.log(line) })
      return ok ? 0 : 1
    }
    await probe(cdp, url, { log: (line) => console.log(line) })
    return 0
  })
}

async function main() {
  const config = loadConfig(process.cwd())
  const account = config.accounts.find((one) => one.id === accountArg) ?? config.accounts[0]

  if (CMD === 'run') {
    const result = await run({ config })
    console.log(result.text)
    return result.code
  }
  if (CMD === 'seed') {
    const result = await seed(process.cwd(), accountArg)
    console.log(result.text)
    return result.code
  }
  if (CMD === 'probe') return probePage(config, account)
  if (CMD === 'inspect') return inspect(config, account)
  if (CMD === 'claim') return claim(config, account)
  console.error(`用法: node src/cli.js <run|seed|inspect|claim|probe> [--account=<id>]`)
  return 2
}

process.exitCode = await main()
