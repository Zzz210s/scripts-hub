# 通知约定:五个无人值守程序共用的消息架构

本机五个无人值守程序各自往自己的企业微信群机器人推送:微软积分、微信读书签到、Epic 限免领取、B站任务、百度贴吧签到。
它们各自独立开发,推送风格一度完全不同 —— 这条约定把「会发哪些消息」「消息叫什么名字」
「开始消息长什么样」固定下来,避免以后再各写各的。

约定定于 2026-10-03;同日按用户反馈修订:开始消息一行化,`skip` 与 `action` 标题与正文分开。真源:

| 程序 | 通知层代码 | 企业微信 webhook |
| --- | --- | --- |
| 微软积分 | `%REWARDS_DIR%\wechat-bridge\` | `wechat-bridge\data\wecom-webhook.txt` |
| 微信读书签到 | `%WEREAD_DIR%\src\notify*.js`、`run-notice.js` | `secrets/wecom-webhook.txt` |
| Epic 限免领取 | `proj-epic-free-games/src/{notify,policy,messages}.js`、`run.js` | `secrets/wecom-webhook.txt` |
| B站任务 | `proj-bilibili-tasks/src/{notify,policy,messages}.js`、`run.js` | `secrets/wecom-webhook.txt` |
| 百度贴吧签到 | `proj-baidu-tieba/src/{notify,messages,message-text,run-support,run}.js`、`cli.js` | `secrets/wecom-webhook.txt` |

## 0. 通道(2026-10-25 起)

| 通道 | 谁在用 | 形态 |
|---|---|---|
| 博客 | note-app 的 `deploy/*.sh`(分叉修复 / 看门狗 / 收敛),读 `NOTIFY_WEBHOOK` | **企业微信智能机器人**(`proj-wecom-relay` 暴露的本机 `http://127.0.0.1:9099/webhook`,与群机器人 webhook 同形状) |
| 服务器 | `mem-guard.sh`、`alert-fail.mjs` 的「服务器」程序、服务器侧 note-sync | 企业微信群机器人 webhook(`secrets/wecom-server.txt`) |
| 各无人值守项目 | epic / bilibili / weread / microsoft-rewards | 各自独立的群机器人 webhook |

换通道只改 URL,不用改脚本:中继对外就是群机器人 webhook 的形状(`{msgtype:"text",text:{content}}`),
成功回 `{"errcode":0}`;还没有任何会话时回 HTTP 503 并在 `errmsg` 里说明「请先给机器人发一条消息」。

## 1. 消息类型表

**类型名统一,分工统一**;每条消息只属于一个类型。子形态(例如"结果成功"与"结果有失败")
只是同一类型的不同文案,不再另起类型名。

| 类型名 | 含义 | 微软积分 | 微信读书签到 | Epic 限免领取 | B站任务 | 百度贴吧签到 |
| --- | --- | --- | --- | --- | --- | --- |
| `start` 开始运行 | 本次真的要跑了,run 之前发 | `wechat-bridge/notify-start.js` | `src/notify-policy.js` 的 `buildStartMessage`,由 `src/run-notice.js` 发送 | `src/run.js` 调 `messages.js` 的 `buildStartMessage` | `src/messages.js` 的 `buildStartMessage`,由 `src/run.js` 发送 | `src/messages.js` 的 `buildStart`,由 `src/run.js` 发送 |
| `result` 运行结果 | 每次运行结束发一条:成功 / 有失败 / 中断无数据 | `wechat-bridge/notify-run.js`(排版在 `lib/report.js`) | `src/notify.js` 的 `buildReport`,由 `src/run.js` 发送 | `src/messages.js` 的 `buildResultMessage`,由 `src/run.js` 发送 | `src/messages.js` 的 `buildResultMessage`,由 `src/run.js` 发送;会员券结果并入这一条 | `src/messages.js` 的 `buildResult`,由 `src/run.js` / `src/cli.js` 发送;读回对账结论并入这一条 |
| `skip` 正常跳过 | 触发被规则拦下,这次不跑 —— **2026-10-04 起一律只写运行日志,不推送** | 无(微软 `memory` / `handled` / `exhausted` 已不再调用推送) | 无(reason 不属于 `action` 时 `isSilentSkip` 返回 true) | `src/policy.js` 的 `isSilentSkip` | `src/policy.js` 的 `isSilentSkip`;`no-credentials` 也在这一类 | `src/run-support.js` 的 `routeSkip`;静默的只有 `done-today` / `peer-running` / `quiet-hours` |
| `action` 需要你处理 | 不处理就会一直不跑,不受频率限制;正文第一句就是请你做什么 | `wechat-bridge/notify-skip.js` `nocreds` | 同上,`reason=credential-invalid` 或 `stats-unavailable` | 同上,`kind=captcha` / `login` / `blocked`;`captcha` 与 `blocked` 带预置结账链接 | `src/messages.js` 的 `buildActionMessage`;`kind=login` / `cookie-invalid` / `risk-blocked` | `src/messages.js` 的 `buildAction`;`no-credentials` / `credentials-invalid` / `list-failed` 及其余非静默跳过原因 |

「正常跳过」**一律不推送**(2026-10-04 用户要求):企业微信只收「需要你处理」那一类。
跳过原因照旧整条写进运行日志,事后可查「这次为什么没跑」—— 见下面的「静音的跳过」。

当日口径由 `result` 消息携带:它的汇总行里有「今日共 +X 分」,不再单独发一条当日汇总。
微软积分原有的 `notify-day.js` 已于 2026-10-03 删除。

### 补货提醒(2026-12-20 加,仅微软积分)

微软积分另有一条不进五类表的监测消息:兑换商城三件商品(肯德基消费券 / 天猫超市礼品卡 / 沃尔玛礼品卡)
由 `rewards-restock.timer` 每 30 分钟查一次,上轮缺货这轮有货时推一条:

```
微软积分 · 兑换补货 · 2026-12-20 19:45 · 补货提醒

肯德基消费券 100元 · 19,305 分 · 够兑
https://rewards.bing.com/redeem/sku/000899036006
当前积分 19,618 分
```

- 只在**真补货且当前积分够兑**时发;补货但积分不够兑或余额未知不发;没有新补货 / 首次基线都不发。
- 读不到目录归 `action`(「微软积分 · 兑换补货 · 日期 · 需要你处理」),每天最多一条。
- 实现:`proj-microsoft-rewards/wechat-bridge/{restock.js,lib/restock*.js}`,部署与口径见 `docker-deployment.md` 第 17 节。

### 频率限制(避免刷屏)

| 类型 | 上限 | 实现位置 |
| --- | --- | --- |
| `start` | 每次运行一条;当天最多 3 次尝试 | `scripts/windows/run-daily.bat` 的 once-per-day 守卫 + `logs/last-run.state` |
| `result` | 每次运行一条 | 每次运行后调用一次;日志里没有结论(还在跑 / 没跑完)时不发 |
| `skip` | 同一天同一种原因最多一条;**不需要人管的那些一条都不发,只写运行日志** | 微软:bat 侧的 `logs/*.notified` 标记;微信读书:`shouldNotifyOnce`;静音判断见 `isSilentSkip` |
| `action` | 每次都发,不受限制 | 微信读书 `ALWAYS_NOTIFY`;微软 nocreds 每天一条 |

例外:微信读书的 `stats-unavailable` 也在 `ALWAYS_NOTIFY` 里 —— 连续读不到统计说明
API Key 或接口有问题,不处理就永远不跑,所以按 `action` 每次都发。

### 静音的跳过(2026-10-04 起:全部静音)

用户要求:企业微信不再接收「正常跳过」消息 —— 无论原因是什么,只要不需要人动手,就只写运行日志。
理由:这类消息一天可能出现好几条,看多了会把真正需要处理的提醒一起忽略。

| 项 | 处理 |
| --- | --- |
| 真正不用跑的跳过 | **只写运行日志,不推送**(微软 `memory` / `handled` / `exhausted`;微信读书 `done`、`peer-running`、`quiet-hours`、`low-memory`、`paused`;Epic 同类的都算) |
| 「今天可能跑不成」的跳过 | **推一条 `action`** —— `attempts-exhausted` 与 `before-shutdown`。它们意味着当天可能真的没跑成,那正是用户要知道的事,不能静默。 |
| 「需要你处理」 | 照旧推送,不受频率限制(微软 `nocreds`;微信读书 `credential-invalid`、`stats-unavailable`;Epic `captcha` / `login` / `blocked`) |

- 静音不等于消失:文案照旧整条写进运行日志(微软 `logs/runner.log` 与 `logs/last-run.log`,
  微信读书 `logs/last-run.log` / `logs/runner.log`),事后可查「这次为什么没跑」。
- 实现:微软 `wechat-bridge/lib/skip.js` 的 `isSilentSkip(mode)` 只在 `nocreds` 时为假;
  微信读书 `src/notify-policy.js` 的 `isSilentSkip(reason)` 是 `!ACTION_REASONS.has(reason)`。
  也就是说**新加的跳过原因默认静音**,不需要再维护白名单。
- 正常跳过的文案构造分支已删除(微软 `lib/skip.js`、微信读书的 `buildSkipMessage` 只剩
  `action` 与 `credential-invalid` 两条路),避免以后又被打开。

### 崩溃兜底提醒(2026-10-05 加)

程序可能**死在发消息之前**(2026-10-05 实测:微信读书因 `config.yaml` 的挂载方式报 EBUSY,
1 秒内退出,企业微信里什么都没有 —— 只能靠"今天没消息"猜)。运行器因此补了一条兜底:

| 触发条件 | 消息 |
| --- | --- |
| 退出码非 0 **且**日志里从未出现「企业微信」 | 「需要你处理」:`原因:运行在发出任何消息之前就退出了` + 日志尾部 6 行 |

- 实现:`scripts/linux/alert-fail.mjs` · 宿主侧 node · 直连 webhook;由五个程序的 `run.sh` 在失败分支调用。
- 为什么带「且日志里没有企业微信」这个条件:只要程序试过发送(哪怕失败),就说明它走到了通知那一步,
  此时再补一条只会重复 —— 兜底只负责"完全静默"这一种。

### `skip` 的原因词表

两边原因名各自保留(它们是程序内部的状态名),但都必须翻译成人话写进 `原因:` 行。

- 微软积分:`handled` 当天已经跑过(静音)、`memory` 内存不足、`exhausted` 尝试次数用尽、
  `nocreds` 没有配置账号(归 `action`)。
- 微信读书签到:`done` 已达标(静音)、`peer-running` 同伴在跑(静音)、`quiet-hours` 安静时段(静音)、
  `before-shutdown` 临近关机、`attempts-exhausted` 尝试用尽、`paused` 已手动暂停、
  `credential-invalid` 凭据失效、`stats-unavailable` 读不到官方统计、`low-memory` 内存不足。
- Epic 限免领取:`nothing-new` 当期免费项都领过了(静音)、`already-attempted` 今天的尝试次数用尽(静音)、
  `peer-running` 同伴在跑(静音)、`quiet-hours` 安静时段(静音)、`shutdown-soon` 临近关机(静音)、
  `low-memory` 内存不足、`probe-failed` 读免费清单失败、`paused` 已手动暂停。
- 百度贴吧签到与网易云音乐签到(两者同一套口径):`done-today` 今天已完成(静音)、`peer-running` 同伴在跑(静音)、
  `quiet-hours` 安静时段(静音)、`paused` 已手动暂停(静音)、`low-memory` 内存不足(静音);
  而 `attempts-exhausted` 尝试用尽、`before-shutdown` 临近关机、`credentials-invalid` 凭据失效、
  `no-credentials` 未配置账号、`list-failed` 读不到列表或接口 —— 这五类要推 `action`,因为当天可能真的没跑成。
  实现:`proj-baidu-tieba/src/run-support.js` 与 `proj-netease-cloud/src/run-support.js` 的 `SILENT_SKIP`。

## 2. 开始消息模板(`start`)

**开始消息只有一行**:`<程序名> · <账号或账号数> · <日期> · <动作>`

```
微软积分 · 5 个账号 · 2026-10-03 · 开始运行
```

```
微信读书签到 · TestReader · 2026-10-03 · 开始自动阅读
```

目标、分段、挑战、福利、第几次尝试、并行度、上次结果、触发方式都不再进开始消息
(2026-10-03 用户要求「简化成一句话告诉我哪个程序开始运行就行」)。它们落在运行日志里
(微软 `logs\last-run.log` 的 `本次口径:` 行;微信读书控制台输出与 `data/history.json`),
要看的数字由 `result` 消息给。

自动重试只留一个极短后缀,两个字:

```
微软积分 · 5 个账号 · 2026-10-03 · 开始运行 · 重试
```

### `skip` 与 `action` 的区分(2026-10-03)

两类都套「标题行 / 空行 / 正文」,但标题词与正文结构不同,一眼能分清:

```
<程序名> · <账号或账号数> · <日期> · 正常跳过

原因:<为什么这次不跑>
后续:<会不会自动重试 / 什么时候>
你需要做什么:不需要
```

```
<程序名> · <账号或账号数> · <日期> · 需要你处理

请你:<要你做的第一件事>
原因:<为什么会这样>
不处理的后果:<一直不处理会怎样>
```

- `正常跳过`:程序自己会在下一次触发重试,人不用管。最后一行固定是 `你需要做什么:不需要`。
  其中「不需要人做任何事」的那些(见第 1 节的静音表)连这条消息都不发,只写运行日志。
- `需要你处理`:不处理就永远不会自己好。正文第一句必须是 `请你:` 开头。
- 判断标准只有一条:不处理会不会一直不跑。目前「登录凭据失效」
  (微信读书 `credential-invalid`)、「读不到官方统计」(微信读书 `stats-unavailable`)
  与「没有配置账号」(微软 `nocreds`)属于 `action`;
  其余原因(已达标 / 安静时段 / 内存不足 / 当天已跑过 …… )都是 `skip`。
- 静音与类型是两回事:静音只决定「发不发」,`skip` / `action` 决定「发什么」。

### 动作词表(两边共用)

| 时机 | 动作词 |
| --- | --- |
| `start` | 微软 `开始运行` / 微信读书 `开始自动阅读` / Epic `开始领取` |
| `result` 成功 | `运行成功` |
| `result` 有失败 | `运行有失败` |
| `skip` | `正常跳过` |
| `action` | `需要你处理` |
| `result` 预览 | `预览,未运行` |

## 3. 结果消息:格式按程序自定

`result` **只要求类型名与骨架开头一致,正文自由** —— 各程序的数据形态差太多
微软是 5 个账号的分数表 · 微信读书是阅读时长 + 挑战 + 福利 · 贴吧是逐账号的读回对账 ·
硬套同一个模板只会处处难读。

唯一必须一致的两条:

- 第一行按四段式 `<程序名> · <账号或账号数> · <日期> · <动作>`,后面跟一个空行,再进正文。
  微软积分的历史示例仍是三段,保留原样;新程序一律四段。
- 逐条目一行、按信息密度从高到低排;解释性文字缩进跟在对应条目后面,**不要堆到末尾一大段**。

微软积分(逐账号按今日得分降序,低分原因缩进跟在账号行后,失败段单列并标出阶段):

```
微软积分 · 2026-10-03 · 运行成功

结果:5 个账号 · 本次 +200 分 · 今日共 +310 分 · 耗时 44.3 分钟
账号 user1@example.com · 今日 +120 · 本次 +120 · 累计 1500
账号 user2@example.com · 今日 +110 · 本次 +0 · 累计 1640
  原因:桌面搜索运行前已领完 · 已完成跳过 · App 侧可赚积分仅剩 5 分
账号 user3@example.com · 今日 +50 · 本次 +50 · 累计 1180
账号 user4@example.com · 今日 +30 · 本次 +30 · 累计 2450
  原因:App 侧可赚积分仅剩 5 分
账号 user5@example.com · 今日 +0 · 本次 +0 · 累计 900
  原因:桌面搜索运行前已领完 · 已完成跳过 · App 侧可赚积分仅剩 5 分
```

失败时追加(阶段名从日志标记归到 `运行器结论 / 看门狗 / 进程崩溃 / 账号异常 / 视觉搜索 / 主流程 / 致命错误`):

```
微软积分 · 2026-10-03 · 运行有失败

结果:3 个账号 · 本次 +62 分 · 今日共 +215 分
账号 user2@example.com · 今日 +110 · 本次 +0 · 累计 1640
账号 user4@example.com · 今日 +80 · 本次 +37 · 累计 2530
账号 user5@example.com · 今日 +25 · 本次 +25 · 累计 925

失败:1 条
  运行器结论 · === run finished with FAILURES, exit code 1073807364 ===
未完成:1 个账号 · user3@example.com
```

微信读书签到:

```
微信读书签到 · TestReader · 2026-10-03 · 运行成功

阅读:今日 110 分钟 · 目标 60 分钟 · 已达标
本次:凭据已自动续期
挑战:付费 30 天 · 4.6 / 30.0 小时 · 已读 3/29 天 · 剩 27 天 · 还可漏 1 天
免费 21 天 · 4.6 / 10.0 小时 · 已读 3/21 天 · 剩 18 天 · 不能再漏天数
福利:书币余额 12.50 · 即将过期 0.00 · 体验卡 3 天
```

微信读书的 `本次:` 行只保留 凭据续期 与 计入异常 / 读回失败 两种状态;两者都没有时整行不出现。
上报分钟 / 请求次数 / 结果只进运行日志与 `data/history.json` —— 结果已由标题行给出,
再报一遍只是噪音。
福利行只报 书币余额 / 即将过期 / 体验卡天数;本周档位总览与逐档领取明细不再进消息,
但领取失败与未自证照旧报出来。

百度贴吧签到:

```
百度贴吧签到 · 2 个账号 · 2026-10-11 · 运行成功

账号 甲 · 已签 42 · 已签过 3 · 不可签 1 · 对账 通过
账号 乙 · 已签 18 · 对账 通过
对账:通过 · 未签 0 · 不可签 1
后续:今天已完成,明天重新开始
```

贴吧的骨架是逐账号一行 + `对账` 结论行。第二段是账号或账号数,与硬规则一致。
对账未通过时标题改为 `运行有失败`,结论行给出 `未签` / `不可签` 与下一步;逐账号的
`未签:` 缩进在对应账号行下面。

## 4. 硬规则(所有文案)

- **不用圆括号**。补充说明一律用 ` · ` 分隔。原因:企业微信是纯文本,括号里的内容在手机窄屏上
  一折行就和正文糊在一起;批处理传参时括号还会被 `cmd` 当成块分隔符(踩过)。
- **不用 emoji**。
- **分隔符统一 ` · `**(中点,前后各一个空格),不要用 `|`、`;`、`,`、`-` 混着来。
- **标题行第一段是程序名**,第二段是账号或账号数,第三段是日期,第四段是动作。
- **数字口径写清楚**:本次 / 今日 / 累计 / 官方口径 各自标明,不写"又涨了"这种没有基准的说法。
- **未取到的字段不编**:读不到就少一行,不写 0、不写"未知"以外的占位。
- **缩进的解释行用两个空格开头**,只跟在它所解释的那一条下面。
- 单条消息 UTF-8 不超过 2048 字节(企业微信文本上限),超了会被发送层截断。

发送层的字节上限与安全截断、超时与重试、`errcode` 处理、发送频率见
[wecom-rules.md](wecom-rules.md);本文件只管“发什么”,那份管“怎么发”。

## 5. 加了新消息怎么办

1. 先在上面「消息类型表」里认领一个类型名;没有合适的就加一行,不要悄悄发明新类型。
2. `start` 一行套第 2 节的模板;`result` 按第 3 节的强制项自由排版;`skip` / `action`
   套第 2 节的两段模板(标题词 + 正文结构都不能混)。
3. 补一条断言文案的测试(两边都有 `test/`),把"不带圆括号"和标题行形状锁住。
4. 新的跳过原因默认静音(只写日志):只有当"不处理就会一直不跑"时才归入 `action` 档。
   别为了"让人知道"而推送 —— 企业微信只留「需要你处理」这一类。
