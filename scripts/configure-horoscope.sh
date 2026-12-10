#!/usr/bin/env bash
set -euo pipefail
set +x
cd "$(dirname "$0")/.."
source scripts/local-dev-vars.sh
prepare_dev_vars
trap 'unset ALAPI_TOKEN CLOUDFLARE_API_TOKEN' EXIT

printf '\nLifeSpace · 星座运势真实服务配置\n'
printf '凭据仅写入本地 .dev.vars，输入隐藏；不订阅、升级套餐或执行付费操作。\n'
printf '打开 https://www.alapi.cn/ 登录 → 控制台 → Token 管理，复制具备星座接口（API 55）权限的 Token。\n'
printf '接口文档：https://www.alapi.cn/api/55/api_document\n'
printf '按 Enter 开始：'
IFS= read -r _
while true; do
  ask_local_secret ALAPI_TOKEN '粘贴 ALAPI Token（输入隐藏）'
  [[ -n "$ALAPI_TOKEN" && "$ALAPI_TOKEN" != *[[:space:]\"\']* ]] && break
  printf 'Token 不能为空或包含空白、引号等字符，请重新粘贴。\n'
done

printf '\n打开 https://dash.cloudflare.com/profile/api-tokens → Create Token → Custom token。\n'
printf 'Account 权限仅授予 Workers KV Storage → Edit 与 Workers Scripts → Edit；仅选择当前 LifeSpace 所在账户。\n'
printf '不授予 Zone 或 Billing 权限，不创建其他账户、订阅或 DNS 记录。创建后复制只显示一次的 Token。\n'
while true; do
  ask_local_secret CLOUDFLARE_API_TOKEN '粘贴 Cloudflare API Token（输入隐藏）'
  [[ -n "$CLOUDFLARE_API_TOKEN" && "$CLOUDFLARE_API_TOKEN" != *[[:space:]\"\']* ]] && break
  printf 'Token 不能为空或包含空白、引号等字符，请重新粘贴。\n'
done

save_local_pair ALAPI_TOKEN "$ALAPI_TOKEN" CLOUDFLARE_API_TOKEN "$CLOUDFLARE_API_TOKEN"
unset ALAPI_TOKEN CLOUDFLARE_API_TOKEN
printf '已保存两项本地配置，权限 600，原有其他配置保留。后续独立 KV 创建和真实数据验证另行确认。\n'
