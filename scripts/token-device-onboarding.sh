#!/usr/bin/env bash
set -euo pipefail
set +x

# Only the interactive helpers actually used by the device procedure.
_STAGE_INDEX=0
say() { printf '  %s\n' "$1"; }
step() { printf '  • %s\n' "$1"; }
warn() { printf '  注意：%s\n' "$1" >&2; }
stage() {
  _STAGE_INDEX=$((_STAGE_INDEX + 1))
  printf '\n第 %s/%s 步 · %s\n' "$_STAGE_INDEX" "$TOTAL_STAGES" "$1"
}
pause() {
  printf '  %s ' "${1:-按 Enter 继续：}"
  if ! IFS= read -r _; then warn '输入已结束，接入取消。'; return 1; fi
}
banner() {
  printf '\n%s（%s 步）\n' "$1" "$TOTAL_STAGES"
  say '所有实际登记、扫描及同步由当前设备操作者明确确认，可随时 Ctrl-C 退出。'
  pause '按 Enter 开始：'
}
confirm() {
  local reply
  printf '  %s [y/N] ' "$1"
  IFS= read -r reply && [[ "$reply" =~ ^[Yy]$ ]]
}
ask() {
  local key="$1" prompt="$2" input
  IFS= read -e -r -p "  $prompt " input || { warn '输入已结束，接入取消。'; return 1; }
  printf -v "$key" '%s' "$input"
}
open_url() {
  local url="$1"
  say "打开 $url"
  { if command -v wslview >/dev/null 2>&1; then wslview "$url"
    elif command -v explorer.exe >/dev/null 2>&1; then explorer.exe "$url"
    elif command -v xdg-open >/dev/null 2>&1; then xdg-open "$url"
    elif command -v open >/dev/null 2>&1; then open "$url"
    else false; fi
  } >/dev/null 2>&1 || say '请手动打开上述地址。'
}

run_wizard() {
  TOTAL_STAGES=8
  local server='https://lifespace.onepeace.cc.cd'
  local expected='64cc719bf0cb262f5895f5e81792574b5d48b1892df4db28ba4e808ee21c306e'
  local wizard_dir node_path npm_path collector status_json scan_json
  local TOKEN_ARCHIVE TOKEN_INSTALL TOKEN_STATE TOKEN_SOURCE TOKEN_AGENTS
  # No wizard profile, ambient .env, or secrets are read or written.
  if [[ "${1:-}" == '--help' || "${1:-}" == '--plan' ]]; then
    say 'Node >=24.22.1 <25 / macOS 或 Linux；先由总控明确设备、操作者与允许扫描的 source-home。'
    say '1. 检查 Node 和归档  2. 选择全新私有路径、明确来源与 Agent  3. 私有安装'
    say '4. 获准网页登录与设备登记  5. 核对设备码/批准/领取'
    say '6. 手动 offline 扫描  7. 确认后 online 同步  8. 对账/仅展示 timer 计划'
    say '默认采集全部支持的 Agent；只有显式填写 Agent 列表才收窄。Cursor 只读已存在的 Tokscale API 缓存，不自动登录或同步。读取所选 source-home 的全部支持历史，D 只限定对账；不会安装 timer 或删除状态。'
    say '运行：bash token-device-onboarding.sh [--archive /absolute/package.tgz]'
    return 0
  fi
  [[ $# -eq 0 || ( $# -eq 2 && "$1" == '--archive' ) ]] || { warn '参数无效；查看 --help。'; return 1; }
  [[ -t 0 && -t 1 ]] || { warn '请由已指定设备操作者在本机交互终端运行。'; return 1; }
  command -v node >/dev/null || { warn '需要已有 Node >=24.22.1 <25；向导不自动安装运行时。'; return 1; }
  node_path=$(command -v node)
  node -e 'const m=/^24\.(\d+)\.(\d+)$/.exec(process.versions.node);if(!m||Number(m[1])<22||(Number(m[1])===22&&Number(m[2])<1))process.exit(1)' || { warn '需要 Node >=24.22.1 <25；仅支持已经验证的稳定基线。'; return 1; }
  node_path=$(node -p 'process.execPath')
  npm_path="$(dirname "$node_path")/npm"
  [[ -x "$npm_path" ]] || { warn '所选 Node 同目录需要 npm。'; return 1; }
  export PATH="$(dirname "$node_path"):$PATH"
  node -e 'if (!["linux","darwin"].includes(process.platform)) process.exit(1)' || { warn '只支持 macOS/Linux。'; return 1; }
  wizard_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
  TOKEN_ARCHIVE="${2:-$wizard_dir/lifespace-token-collector-0.1.6.tgz}"
  banner 'LifeSpace 正式设备接入（需已指定实际设备/来源）'

  stage '检查最终原包'
  node --input-type=module - "$TOKEN_ARCHIVE" "$expected" <<'JS'
import { readFile, lstat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { createHash } from 'node:crypto'
try {
  const [archive, expected] = process.argv.slice(2)
  if (!isAbsolute(archive)) throw 0
  const stat = await lstat(archive)
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== 27779) throw 0
  const bytes = await readFile(archive)
  if (bytes.length !== 27779 || createHash('sha256').update(bytes).digest('hex') !== expected) throw 0
  console.log('  包校验通过：27,779 字节 / 64cc719b… / Node ' + process.versions.node + ' / ' + process.platform + '/' + process.arch)
} catch { console.error('ARCHIVE_UNCONFIRMED'); process.exitCode = 1 }
JS
  say '私有本地包，未发布 npm；安装需要联网取得固定依赖，不使用 --omit=optional。'
  pause '核对本设备就是总控安排的目标，按 Enter 继续。'

  stage '明确来源和私有独立目录'
  ask TOKEN_SOURCE '允许读取的绝对 source-home（包含所选 Agent 数据目录的 home）：'
  ask TOKEN_AGENTS '要采集的 Agent（codex、grok、hermes、claude、workbuddy、cursor；逗号分隔，留空=全部）：'
  ask TOKEN_INSTALL '全新私有安装目录（绝对路径，末级须不存在）：'
  ask TOKEN_STATE '全新私有状态目录（绝对路径，末级须不存在）：'
  node --input-type=module - "$TOKEN_SOURCE" "$TOKEN_INSTALL" "$TOKEN_STATE" "${TOKEN_AGENTS:-all}" <<'JS'
import { lstat } from 'node:fs/promises'
import { isAbsolute, resolve, dirname } from 'node:path'
try {
  const [source, install, state, agentsText] = process.argv.slice(2)
  const agents = agentsText === 'all' ? ['codex', 'grok', 'hermes', 'claude', 'workbuddy', 'cursor'] : agentsText.split(',').map(value => value.trim())
  if (!agents.length || agents.some(agent => !['codex', 'grok', 'hermes', 'claude', 'workbuddy', 'cursor'].includes(agent))
    || new Set(agents).size !== agents.length) throw 0
  for (const path of [source, install, state]) {
    if (!path || path === '/' || !isAbsolute(path) || resolve(path) !== path || /[\0\r\n]/.test(path)) throw 0
    for (let current = path; ; current = dirname(current)) {
      try { if ((await lstat(current)).isSymbolicLink()) throw 0 }
      catch (error) { if (error?.code !== 'ENOENT') throw error }
      if (dirname(current) === current) break
    }
  }
  if (!(await lstat(source)).isDirectory()) throw 0
  if (source === install || source === state || install === state || install.startsWith(state + '/') || state.startsWith(install + '/')) throw 0
  for (const path of [install, state]) {
    try { await lstat(path); throw 0 } catch (error) { if (error?.code !== 'ENOENT') throw error }
    if (!(await lstat(dirname(path))).isDirectory()) throw 0
  }
} catch { console.error('EXPLICIT_NEW_PRIVATE_PATHS_REQUIRED'); process.exitCode = 1 }
JS
  say "生产目标：$server"
  say "本机只读来源：$TOKEN_SOURCE"
  say "要采集的 Agent：${TOKEN_AGENTS:-全部}（留空默认全部；显式列表会收窄）"
  say "独立安装：$TOKEN_INSTALL"
  say "独立状态：$TOKEN_STATE"
  warn '该来源下所选 Agent 的全部支持历史会被扫描并在在线同步时上传汇总，不能只上传对账日期 D。'
  confirm '这些路径、Agent 来源和全部历史已由本设备操作者明确选择？' || return 1

  stage '安装到独立私有目录'
  umask 077
  mkdir -m 700 -- "$TOKEN_INSTALL"
  "$npm_path" install --prefix "$TOKEN_INSTALL" --ignore-scripts --no-audit --no-fund --save-exact "$TOKEN_ARCHIVE"
  collector="$TOKEN_INSTALL/node_modules/.bin/lifespace-usage"
  "$collector" --version
  say '安装完成；未登记设备、未扫描来源、未创建系统任务。'
  pause '按 Enter 进入正常网页登录。'

  stage '获准网页登录与本机登记'
  open_url "$server/token"
  say '在浏览器正常登录已有获准账户，确认能进入 Token 看板。'
  say '若出现账户未获准，请停在这里并告知总控；不要修改白名单或复制登录凭据。'
  confirm '网页已获准，且允许为本设备创建登记申请？' || return 1
  if [[ -n "${TOKEN_AGENTS:-}" && "${TOKEN_AGENTS}" != 'all' ]]; then
    "$collector" init --server "$server" --source-home "$TOKEN_SOURCE" --agents "$TOKEN_AGENTS" --state-dir "$TOKEN_STATE"
  else
    "$collector" init --server "$server" --source-home "$TOKEN_SOURCE" --state-dir "$TOKEN_STATE"
  fi
  say '上方 code 是8位设备码；记录于本机，不把状态库或领取凭据发到聊天。'
  pause '记住设备码，按 Enter 打开确认页。'

  stage '核对设备码、批准、领取'
  open_url "$server/token/devices/confirm"
  step '输入终端8位码 → 核对设备 → 核对本机名称、平台、设备标识 → 批准连接。'
  step '若提示替换已有设备，先确认确为本机，再明确勾选替换；拿不准就停下。'
  confirm '浏览器已核对并批准本设备？' || return 1
  "$collector" authorize --wait --state-dir "$TOKEN_STATE"
  status_json=$("$collector" status --state-dir "$TOKEN_STATE")
  printf '%s\n' "$status_json"
  printf '%s' "$status_json" | node --input-type=module -e 'let s=""; for await (const c of process.stdin) s+=c; if (JSON.parse(s).authorized !== true) { console.error("AUTHORIZATION_NOT_CLAIMED"); process.exitCode=1 }'

  stage '手动离线扫描'
  say '只读指定 source-home；写本机私有 SQLite 与缓存，离线模式不更新价格或上传。'
  confirm '现在扫描该来源全部历史？' || return 1
  scan_json=$("$collector" sync --offline --state-dir "$TOKEN_STATE")
  printf '%s\n' "$scan_json"
  printf '%s' "$scan_json" | node --input-type=module -e 'let s=""; for await (const c of process.stdin) s+=c; const v=JSON.parse(s); if (v.scanFailed || !(v.scan.snapshots>0)) { console.error("SCAN_NOT_READY_FOR_ACCEPTANCE"); process.exitCode=1 }'
  "$collector" status --state-dir "$TOKEN_STATE"
  say '费用 unknown/null 如实保留；Tokscale 告警只记脱敏类别，retainedDates 表示本轮没有替换的旧日期。'
  pause '记录本机结果，按 Enter 继续。'

  stage '手动线上同步'
  warn '将上传全部已扫描汇总到正式服务，并可能更新公开价格缓存。'
  say '固定 D 仅用于对账；首次在线价格更新可能改变费用和内容 hash。'
  confirm '允许现在通过正常设备凭据同步这些汇总？' || return 1
  scan_json=$("$collector" sync --state-dir "$TOKEN_STATE")
  printf '%s\n' "$scan_json"
  printf '%s' "$scan_json" | node --input-type=module -e 'let s=""; for await (const c of process.stdin) s+=c; const v=JSON.parse(s); if (v.scanFailed || !(v.scan.snapshots>0) || v.pending!==0 || v.heartbeat!==true) { console.error("ONLINE_SYNC_NOT_CONFIRMED"); process.exitCode=1 }'
  "$collector" status --state-dir "$TOKEN_STATE"
  say '须看到 pending=0、heartbeat=persisted；CLI退出成功不代替四方对账。'
  pause '记录同步结果，按 Enter 查看后续计划。'

  stage '同范围对账与定时计划'
  open_url "$server/token"
  say '选择同一个已完成北京日期 D、同一个已授权 Agent、模型 M，按设备分别与合计对账。'
  say '使用同目录 token-local-evidence.mjs 读取本地白名单快照；原始 HTTP 回执不由当前 CLI 保留。'
  say '托管 summary/usage 和页面须在获准会话分别取证；不复制请求头、不导出 HAR。'
  say '以下只展示每1小时计划，不安装任务：'
  "$collector" timer install --hours 1 --state-dir "$TOKEN_STATE"
  say '保留状态的卸载先看计划；未安装本任务就无需操作系统任务：'
  "$collector" timer uninstall --state-dir "$TOKEN_STATE"
  say '手动后续命令（在本机保留，不含凭据）：'
  printf '  %q sync --rescan --state-dir %q\n' "$collector" "$TOKEN_STATE"
  printf '  %q sync --offline --state-dir %q\n' "$collector" "$TOKEN_STATE"
  printf '  %q status --state-dir %q\n' "$collector" "$TOKEN_STATE"
  printf '  %q sources list --state-dir %q\n' "$collector" "$TOKEN_STATE"
  printf '  %q sources set --agents codex,grok,hermes,claude,workbuddy,cursor --state-dir %q\n' "$collector" "$TOKEN_STATE"
  say '长期 timer 的设备/周期/观察窗口另行安排；实际网络恢复、停用重绑及桌面手机人工仍须留证。'
  say '本向导结束仅表示手动接入步骤执行；不表示 #223/#205 整体验收通过。'
}

run_wizard "$@"; exit
