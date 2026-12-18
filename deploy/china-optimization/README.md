# 梵音宝典 · 中国大陆三网细分（电信 / 联通 / 移动）动态选路与极速架构指南

本项目现已落地**完整的双层动态加速架构**，不写死任何脆弱的“优选 IP”，而是在**合法证书域名入口（Cloudflare `sarvakosa.com` + Tencent EdgeOne `cn.sarvakosa.com`，以及未来可扩展的三网专线节点）**之间实现**“每个访客、所在城市、当前运营商、当下时间点”的实时择优与毫秒级容灾回退**：

---

## 架构总览：两层动态闭环

| 层级 | 作用范围 | 实现模块 | 费用 |
| --- | --- | --- | --- |
| **Layer 0 · 应用与协议零阻断** | 移除所有国内阻断域名、0 Worker 静态化、关 ECH/QUIC/0-RTT、EdgeOne `s-maxage` 边缘缓存 | `index.html`、`vite.config.ts`、`edge-lib/seoAssets.js`、`scripts/cf-optimize-zone-and-china.sh` | \$0 |
| **Layer 2 · 浏览器端实时多入口竞速与双线容灾（已上线即生效）** | 访客浏览器直接对 `sarvakosa.com` (CF) 与 `cn.sarvakosa.com` (EO) 并行探测 `/edge-probe.json`（0 Worker 消耗），10 分钟短期记忆 + 切网重测 + 熔断隔离 + **阶梯对冲竞速（Hedged Fetch）**，覆盖首屏 `/assets/*`、Service Worker v19、语料分片、功德分桶、藏经译本、14MB ONNX 神经语音模型与 AI 问答 | `src/core/network/edgeOriginRouter.ts`、`public/sw.js` (v19)、`index.html`、`public/edge-probe.json`、`public/edge-routing.json`、`Header.tsx` 线路面板 | \$0 |
| **Layer 1 · 持续三网实测 + 智能分线路 DNS 调度（可扩展专线节点）** | 每 6 小时通过 Globalping 真实大陆电信/联通/移动/海外节点探测所有入口，采用“可用性优先 + P50/P90 + 防抖滞回”产出 `edge-routing.json`，并在具备对应域名 TLS 证书前提下自动同步 DNSPod（电信/联通/移动/境外）分线路记录 | `scripts/probe-china-carriers.mjs`、`scripts/sync-china-carrier-dns.mjs`、`.github/workflows/china-three-carrier-monitor.yml` | \$0（可选升级专线节点） |

---

## 核心提速点（实测根因逐项击破）

1. **消除 EdgeOne 首页 `MISS` 回源惩罚（-400ms ~ -1600ms）**：
   - 此前 `/` 与 `/index.html` 仅有 `Cache-Control: public, max-age=0, must-revalidate`，导致 EdgeOne 遵循 `s-maxage > max-age` 规则时每次 HTML 请求都 `eo-cache-status: MISS` 并跨洋回源美国东岸 (`IAD`/`MIA`)。
   - 现已升级为 `Cache-Control: public, max-age=0, s-maxage=300, stale-while-revalidate=86400` + `CDN-Cache-Control: public, max-age=300, stale-while-revalidate=86400`，浏览器依然保持即时校验，而 EdgeOne 香港/亚太节点可直接边缘命中！
   - 全部 SSR 页面（`/dharani/*`、`/sutra/*`、`/topic/*` 等）同样补充 `s-maxage=604800`。
2. **解决中国移动 Cloudflare `ECONNRESET` 白屏**：
   - Globalping 实测中国移动多省节点访问 Cloudflare 偶发 TLS `ECONNRESET`，而 EdgeOne 成功率显著更高；电信则往往在 Cloudflare 上延迟更低；联通随晚高峰动态波动。
   - `index.html` 内联零阻塞探测与 `/assets/*` 失败接管监听器，可在主入口 JS/CSS 断连时自动从备用入口拉起，彻底消除白屏。
   - `edgeOriginRouter.ts` + `public/sw.js` (v19) 对所有幂等 `GET`/`HEAD` 请求执行**自适应对冲竞速**（主入口超时或报错立刻并行拉起备用入口，谁先返回有效非 HTML 200 即采用并取消慢者，对非幂等 `POST` 仅做严格顺序容灾不重发）。
   - 回访用户直接命中 Service Worker v19 CacheStorage，首屏 HTML 与静态资产 **< 20ms 秒开**。
3. **零 Worker 消耗测速探针**：
   - `/edge-probe.json` 为 50 字节纯静态文件（`s-maxage=3600`，`Access-Control-Allow-Origin: *`，`Timing-Allow-Origin: *`），前端使用 `fetch(..., { cache: 'no-store' })` 无随机 query 参数探测，确保 Cloudflare 与 EdgeOne 均从边缘内存直出，**0 Cloudflare Worker 额度消耗、0 回源延迟失真**。

---

## 常用运维与验证命令

### 1. 运行真实大陆三网（电信 / 联通 / 移动）+ 海外实时探测
```bash
npm run probe:china
# 或生成完整 CSV / Markdown 报告：
node scripts/probe-china-carriers.mjs \
  --write-manifest public/edge-routing.json \
  --csv outputs/china-three-carrier-benchmark.csv \
  --markdown outputs/china-three-carrier-benchmark.md
```

### 2. 预演三网分线路 DNS 调度（含强制 TLS SNI 证书安全校验）
```bash
npm run dns:china:plan
```
> **安全机制说明**：脚本会先通过真实 TLS 握手核验目标 CNAME/IP 是否持有覆盖主域名（如 `sarvakosa.com`）的有效证书。例如当前 EdgeOne 仅签发了 `cn.sarvakosa.com` 证书，未绑定主域名 `sarvakosa.com` 证书前，脚本会**自动拦截**错误的根域名切换，防止浏览器出现 SSL 证书错误；待您在 EdgeOne 或自建三网专线节点绑定好对应域名证书、并将域名 NS 托管至 DNSPod 后，配置 `TENCENTCLOUD_SECRET_ID` / `TENCENTCLOUD_SECRET_KEY` 即可通过 `--apply` 或 GitHub Actions 开启自动三网 DNS 调度。

### 3. 未来平滑接入香港三网专线节点（电信 CN2 GIA / 联通 9929 / 移动 CMI）
无需改动前端或 Service Worker 架构，只需：
1. 在香港/新加坡专线节点使用本目录 `docker-compose.yml` + `nginx-china-edge.conf` 部署反代缓存并签发 `ct.sarvakosa.com` / `cu.sarvakosa.com` / `cm.sarvakosa.com` 证书；
2. 将新入口加入 `public/edge-routing.json`（或 GitHub Repository Variable `EXTRA_EDGE_ORIGINS="ct=https://ct.sarvakosa.com,cu=https://cu.sarvakosa.com,cm=https://cm.sarvakosa.com"`）；
3. Layer-1 Globalping 探测会自动对比专线节点与 EdgeOne/Cloudflare（故障自动回退 EdgeOne/Cloudflare），Layer-2 访客浏览器也会自动将新入口纳入实时竞速池！

### 4. 部署 Cloudflare 协议层优化与缓存规则（已完成）
```bash
export CLOUDFLARE_ZONE_API_TOKEN="你的_Zone_Token"
bash scripts/cf-optimize-zone-and-china.sh sarvakosa.com
```
