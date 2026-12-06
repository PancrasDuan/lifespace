import { readFile } from 'node:fs/promises'

// Validate the production artifact without creating Access or KV resources.
const config = JSON.parse(await readFile(new URL('../dist/lifespace/wrangler.json', import.meta.url), 'utf8'))
const auth = config.kv_namespaces?.find(binding => binding.binding === 'AUTH_KV')
const horoscope = config.kv_namespaces?.find(binding => binding.binding === 'HOROSCOPE_KV')
if (!/^[a-f0-9]{32}$/.test(auth?.id ?? '') || auth.id === horoscope?.id ||
    config.vars?.ACCESS_APP_ORIGIN !== 'https://lifespace.onepeace.cc.cd' ||
    config.workers_dev !== false || config.preview_urls !== false ||
    config.routes?.length !== 1 || config.routes[0].pattern !== 'lifespace.onepeace.cc.cd' || config.routes[0].custom_domain !== true ||
    !['ACCESS_ISSUER', 'ACCESS_AUD'].every(key => config.secrets?.required?.includes(key))) {
  console.error('发布已停止：Access 配置、认证 KV 或替代入口边界不匹配已确认方案。')
  process.exit(1)
}
console.log('Access 构建配置检查通过；实际应用策略和映射另行验收。')
