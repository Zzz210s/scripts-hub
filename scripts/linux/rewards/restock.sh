#!/usr/bin/env bash
# 微软积分:兑换商城补货监测(宿主侧 node 直跑,不占容器、不碰运行锁)。
#
# 每 30 分钟由 systemd rewards-restock.timer 调一次:读 sessions/sessions.db 的桌面端会话,
# 抓兑换目录和关注商品(肯德基 / 天猫超市 / 沃尔玛礼品卡)的 SKU 页;缺货 → 有货推企业微信。
# 也可手动跑:rewards/restock.sh [--dry](--dry 只预览,不发送、不写状态)
set -uo pipefail

SUITE_DIR="${SUITE_DIR:-/srv/apps/automation}"
ROOT="$SUITE_DIR/rewards"
# shellcheck source=/dev/null
set -a; [ -f "$SUITE_DIR/suite.env" ] && . "$SUITE_DIR/suite.env"; set +a

LOG_DIR="$ROOT/logs"
LOG="$LOG_DIR/restock.log"
mkdir -p "$LOG_DIR" "$SUITE_DIR/state"

# 同一时刻只允许一个监测进程(与积分运行锁分开,互不影响)
exec 8>"$SUITE_DIR/state/rewards-restock.flock"
if ! flock -n 8; then
    echo "[$(date '+%F %T')] 上一次监测还没结束,本次跳过" >> "$LOG"
    exit 0
fi

# 日志超过 1 MB 就留一份 .1
if [ -f "$LOG" ] && [ "$(stat -c%s "$LOG")" -gt 1048576 ]; then
    mv -f "$LOG" "$LOG.1"
fi

DRY=0
[ "${1:-}" = "--dry" ] && DRY=1

{
    echo "===== $(date '+%F %T') restock $([ "$DRY" = 1 ] && echo '--dry' || echo '') ====="
    if [ "$DRY" = 1 ]; then
        timeout -k 10 90 node "$ROOT/wechat-bridge/restock.js" --dry
    else
        timeout -k 10 90 node "$ROOT/wechat-bridge/restock.js"
    fi
    code=$?
    echo "[$(date '+%F %T')] 退出码 $code"
} >> "$LOG" 2>&1

exit "${code:-1}"
