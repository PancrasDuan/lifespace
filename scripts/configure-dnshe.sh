#!/usr/bin/env bash
set -euo pipefail
set +x
cd "$(dirname "$0")/.."
source scripts/local-dev-vars.sh
prepare_dev_vars
trap 'unset DNSHE_API_KEY DNSHE_API_SECRET' EXIT

printf '\nLifeSpace · DNSHE 本地凭据配置\n'
printf '凭据仅写入本地 .dev.vars，输入隐藏；可随时 Ctrl-C 退出。\n'
printf '打开 https://my.dnshe.com/index.php?m=domain_hub 并登录。\n'
printf '免费域名管理 → API 管理，复制已有 API Key 和 API Secret；若没有，创建并保存 Secret。\n'
printf '官方指引：https://api005.dnshe.com/knowledgebase/13/DNSHE-Free-Domain-API-User-Guide-V2.0.html\n'
printf '按 Enter 开始：'
IFS= read -r _
while true; do
  ask_local_secret DNSHE_API_KEY '粘贴 API Key（输入隐藏）'
  [[ "$DNSHE_API_KEY" =~ ^cfsd_[A-Za-z0-9_-]+$ ]] && break
  printf 'API Key 应以 cfsd_ 开头，请重新粘贴。\n'
done
while true; do
  ask_local_secret DNSHE_API_SECRET '粘贴 API Secret（输入隐藏）'
  [[ "$DNSHE_API_SECRET" =~ ^[A-Za-z0-9_./+=:-]+$ ]] && break
  printf 'Secret 不能为空或包含空白、引号等不支持字符，请重新粘贴。\n'
done

save_local_pair DNSHE_API_KEY "$DNSHE_API_KEY" DNSHE_API_SECRET "$DNSHE_API_SECRET"
unset DNSHE_API_KEY DNSHE_API_SECRET
printf '已保存两项本地配置，权限 600，原有其他配置保留。请重新启动开发服务。\n'
