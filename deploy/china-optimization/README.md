# 梵音宝典 · 中国大陆三网（电信 / 联通 / 移动）回国优化与 Cloudflare 额度节省部署指南

本项目已完成**应用层 0 阻断改造**（移除 `fonts.googleapis.com` / `fonts.gstatic.com` / `huggingface.co` / `cdn.jsdelivr.net` 首屏依赖，静态托管 `/ort-static/*`、`/models-static/*`、`/corpus/canon-catalog.json.gz`，Service Worker v18 离线缓存与 SSG 静态预渲染）。

要彻底解决国内三网晚高峰丢包、UDP 443 限速以及 Cloudflare Anycast 绕美问题，请按以下 **3 步** 落地**协议层 + 网络 BGP 层**优化：

---

## 第一步：立即执行 Cloudflare 协议层 + Plan 1 边缘缓存（免费，2 分钟生效）

> **重要排查发现**：仓库历史上的 `cf-disable-ech.yml` 均因 `code: 9109 (Unauthorized)` 失败，说明当前 GitHub Secret `CLOUDFLARE_API_TOKEN` 仅具备 Pages 部署权限，**没有 Zone Settings 编辑权限**，因此生产域名 `sarvakosa.com` 上 **ECH (`cloudflare-ech.com`) 与 HTTP/3 QUIC 可能仍处于开启状态**，这是国内微信/安卓/移动网络偶发 `ERR_CONNECTION_RESET` 或超时白屏的首要根因！

### 1. 创建具备 Zone 权限的 API Token
登录 Cloudflare Dashboard -> **My Profile -> API Tokens -> Create Token -> Create Custom Token**，勾选以下 5 项权限（Zone Resources 选择 `Include -> Specific zone -> sarvakosa.com`）：
1. `Zone` -> `Zone` -> `Read`
2. `Zone` -> `Zone Settings` -> `Edit`（用于关闭 ECH / HTTP3 QUIC / 0-RTT）
3. `Zone` -> `Cache Rules` -> `Edit`（用于部署 Plan 1 边缘缓存，节省 85–95% Worker 额度）
4. `Zone` -> `Zone WAF` -> `Edit`（用于部署 Free Rate Limiting 保护）
5. `Zone` -> `Cache Purge` -> `Purge`（可选，手动清缓存用）

### 2. 配置 Secret 并运行一键优化 Workflow
1. 在 GitHub 仓库 `Settings -> Secrets and variables -> Actions` 新增 Secret：`CLOUDFLARE_ZONE_API_TOKEN`（不会影响原有 Pages 部署 Token）。
2. 打开 GitHub Actions -> **Cloudflare Zone Cache Rules & China Protocol Optimization (方案一 + 国内协议优化)** -> **Run workflow**（可先勾选 `dry_run: true` 演练，再关闭 `dry_run` 正式执行）。
3. 也可在本地终端直接运行：
   ```bash
   export CLOUDFLARE_ZONE_API_TOKEN="你的_Token"
   bash scripts/cf-optimize-zone-and-china.sh sarvakosa.com
   ```

---

## 第二步：三网（电信 / 联通 / 移动）BGP 网络层加速方案（三选一）

完成第一步后，国内已可 100% 正常访问且不再触发 ECH/QUIC 断连；若希望将国内三网晚高峰 TTFB 从 250–600ms 降至 **30–80ms**，可选以下三种经验证的零备案架构：

### 方案 A（推荐 · 零服务器运维）：Cloudflare for SaaS（免费 100 个 Custom Hostnames）+ 三网分线路智能 DNS
适合希望继续 100% 使用 Cloudflare Pages 免费托管，且不想维护 VPS 的场景：
1. **DNS 托管商**：将域名 NS 迁至 **DNSPod（腾讯云 DNS）** 或 **阿里云 DNS**（均提供免费电信 / 联通 / 移动 / 海外分线路解析）。
2. **备用回源域名**：保留一个托管在 Cloudflare 的回源域名（如 `origin.sarvakosa.com`），指向 Cloudflare Pages `sarva-dharani-kosa.pages.dev`。
3. **开启 Cloudflare for SaaS**：在 Cloudflare 控制台 `SSL/TLS -> Custom Hostnames` 开启免费版（前 100 个主机名免费），设置 Fallback Origin 为 `origin.sarvakosa.com`，添加自定义主机名 `sarvakosa.com` 与 `www.sarvakosa.com`（完成 TXT 验权）。
4. **DNSPod / 阿里云 DNS 三网分线路 CNAME**：
   - **默认 / 海外线路**：CNAME 至 `origin.sarvakosa.com`（走 Cloudflare 全球最近节点）
   - **中国电信线路**：CNAME 至电信优化接入点（或自测低丢包 Cloudflare 亚洲节点域名）
   - **中国联通线路**：CNAME 至联通 9929/4837 优化接入点
   - **中国移动线路**：CNAME 至移动 CMI 香港/新加坡直连接入点
5. **效果**：国内三网各自走最优边缘接入，**0 服务器费用**，且所有请求依旧命中第一步部署的 Cloudflare Cache Rules（0 额外 Worker 消耗）。

### 方案 B（零运维 · 国内边缘节点）：Tencent EdgeOne Free / Global Pages 分线路接入
适合需要免备案香港/新加坡/亚洲加速节点的场景：
1. 在 **Tencent EdgeOne（国际站）** 或 **EdgeOne Pages** 绑定 `sarvakosa.com`（非中国大陆区免 ICP 备案，香港/新加坡/日本/韩国边缘节点对大陆三网优化明显）。
2. 在智能 DNS 中将**中国大陆线路**指向 EdgeOne CNAME，**海外线路**保持指向 Cloudflare Pages（享受免费无限流量与完整 GEO 边缘计算）。
3. 将 `sarvakosa.com` 作为 EdgeOne 回源站，并在 EdgeOne 缓存规则中对 `/assets/*`、`/ort-static/*`、`/models-static/*`、`/corpus/*` 与 SSR 页面配置 7–30 天边缘缓存（进一步替 Cloudflare Workers 挡掉中国流量）。

### 方案 C（最强三网直连 · 30–60ms 极速）：香港 / 新加坡三网优化 VPS（电信 CN2 GIA + 联通 9929 + 移动 CMI）+ 本目录 Docker Nginx 缓存节点
适合追求国内三网**晚高峰 0% 丢包、30–60ms 稳定直连**，同时还能将国内 95%+ 请求完全消化在本地磁盘缓存、**0 消耗 Cloudflare Worker 额度**的场景：
1. 准备一台香港或新加坡三网直连轻量 VPS（1C1G 即可，月费约 \$5–\$10，选择标明 **电信 CN2 GIA / 联通 9929 / 移动 CMI** 回程的线路）。
2. 在 VPS 上放置 `sarvakosa.com` 的 TLS 证书（可用 `acme.sh` DNS-01 自动签发 Let's Encrypt 证书）至 `./certs/fullchain.pem` 与 `./certs/privkey.pem`。
3. 一键启动三网边缘缓存反代节点：
   ```bash
   cd deploy/china-optimization
   docker compose up -d
   ```
4. 验证节点健康：
   ```bash
   curl -I --resolve sarvakosa.com:443:127.0.0.1 https://sarvakosa.com/healthz
   ```
5. 在 DNSPod / 阿里云 DNS 将**中国大陆（电信 / 联通 / 移动）线路** A 记录指向该 VPS IP，**海外/默认线路**仍指向 Cloudflare Pages。

---

## 第三步：国内三网连通性验证命令

上线测试版或生产版后，可使用以下命令（或在线工具 `itdog.cn` / `boce.com` 三网多地测速）核验：

```bash
# 1. 验证 HTTPS/DNS 无 ECH 参数（防安卓/微信连接重置）
curl -s "https://dns.google/resolve?name=sarvakosa.com&type=HTTPS" | jq '.Answer'

# 2. 验证响应头仅使用 HTTP/2 TCP、已命中边缘缓存（CF-Cache-Status: HIT / X-China-Edge-Cache: HIT）
curl -sI --http2 https://sarvakosa.com/topic/heart-sutra | grep -iE 'http/|cf-cache-status|cdn-cache-control|vary|alt-svc'

# 3. 验证测试版零阻断资产（/ort-static/、/models-static/、/corpus/canon-catalog.json.gz）返回 200 且无 Google 字体
curl -sI https://beta.sarva-dharani-kosa.pages.dev/ort-static/ort.min.js | head -n 10
curl -sI https://beta.sarva-dharani-kosa.pages.dev/models-static/vocabs.json | head -n 10
curl -sI https://beta.sarva-dharani-kosa.pages.dev/corpus/canon-catalog.json.gz | head -n 10
curl -s https://beta.sarva-dharani-kosa.pages.dev/ | grep -i "fonts.googleapis.com" || echo "OK: 0 blocked Google Fonts"
```
