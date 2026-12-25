# 统一主域名 `sarvakosa.com` 混合加速改造手册（方案 D + AxisNow 边缘）

本手册用于将线上站点从「`sarvakosa.com`（CF Free）+ `cn.sarvakosa.com`（DNSPod 子域 + CF 优选）」**零停机升级**为「**全球统一主域名 `https://sarvakosa.com`**（国内版 DNSPod 根域 `@` 纯 `A` 记录分线 + **AxisNow 边缘节点大陆主承载** + **Cloudflare 独立父 Zone SaaS 全球兜底与三网容灾**）」。

> **默认安全开关**：仓库默认 `ROUTING_MODE=cn-subdomain`。代码合并到 `main` 后**不会**影响当前线上 `cn.sarvakosa.com` 的自动调度；只有在你完成外部控制台配置并通过全套 Pre-flight 预检、切完注册商 NS 后，再将仓库变量 `ROUTING_MODE` 设为 `apex-hybrid` 才正式接管。

---

## 一、架构总览

```text
用户访问 https://sarvakosa.com
          │
          ▼
  国内版 DNSPod（sarvakosa.com 根域权威，@ 仅写 A 记录，与 MX / TXT 100% 兼容）
          │
          ├── 中国大陆（电信 / 联通 / 移动）
          │     ├── 主路线：AxisNow 边缘节点固定 EIP（HTTPS 反代 → sarva-dharani-kosa.pages.dev）
          │     │          ✓ 0 Cloudflare Worker 额度消耗   ✓ 直连低延迟   ✓ 规避移动 104.21.72.79 断连
          │     └── 自动容灾（layer1-dns.yml 每 3h 探测）：
          │                实测健康 Cloudflare 优选 IPv4（走独立父 Zone SaaS → Proxy Worker → Pages）
          │                每条线路默认最多下发 2 个已校验 A 记录，浏览器/移动端毫秒级双活重连
          │
          └── 海外（默认线路）
                └── 始终锁定 Cloudflare 独立父 Zone SaaS（fallback.<中转域名> 实测健康 A 记录）
                    ✓ 保留 Cloudflare 全球 Anycast、边缘缓存与 DDoS 防护

用户访问 https://www.sarvakosa.com
          └── DNSPod CNAME → fallback.<中转域名> → 父 Zone Proxy Worker 301 → https://sarvakosa.com/
```

### 为什么必须使用「国内 DNSPod `@` 纯 A 记录 + 独立父 Zone」？

1. **绕开 Cloudflare Free 根域限制**：Cloudflare 不允许把根域名（`sarvakosa.com`）添加为同一 Zone 下的 Custom Hostname，且免费版无法更改根域分配的 `104.21.72.79`（移动 100% `ECONNRESET`）。引入一个廉价中转域名作为独立 Cloudflare 父 Zone，即可合法通过 Cloudflare for SaaS 承接 `sarvakosa.com` 与 `www.sarvakosa.com`。
2. **保护根域 `MX` / `TXT`（GSC 验证与邮箱）**：RFC 规范及国内版 DNSPod 免费版禁止根域 `@` 同时存在 `CNAME` 与 `MX`/`TXT`。本架构通过 `sync-china-carrier-dns.mjs --apex-a-only` **强制只管理 `@` 的 `A` 记录**，并在代码层拒绝写入任何 `CNAME`、绝不触碰 `MX`/`TXT`。
3. **取长补短（AxisNow 边缘 + CF 优选双活）**：
   - AxisNow Multi-Edge（`.alidns.io` CNAME 调度）不支持根域，但 **AxisNow 边缘节点** 提供固定公网 IPv4 EIP，可直接作为 `@` 的 `A` 记录反代回源 `sarva-dharani-kosa.pages.dev`（前端 `_headers` 已对 `/assets/*`、`/fonts/*`、`/corpus/*` 设置 `immutable` 长缓存，且 `functions/` 不依赖主机名或 `cf.country`）。
   - 万一某个 AxisNow 边缘节点故障、到期或限流，`layer1-dns.yml` 自动检测到健康度下降后，会将受影响运营商自动切到实测健康的 Cloudflare 优选 IPv4 或官方回退源 `fallback.<中转域名>`，全程无单点故障。

---

## 二、零停机迁移步骤（按顺序执行）

### Phase 0：邮件检查与国内 DNSPod 根域预建（切 NS 前必做）

> **⚠️ 邮箱特别提醒**：把 `sarvakosa.com` 的 NS 从 Cloudflare 切走后，**Cloudflare Email Routing 会自动停用**！如果你当前使用 `@sarvakosa.com` 收发邮件，务必先将邮箱迁至外部邮局（如腾讯企业邮 / 飞书邮箱 / Zoho Mail / ImprovMX 等），确认新邮局收信正常后再进行后续割接。

1. **从 Cloudflare 导出记录**：打开 Cloudflare Dashboard → `sarvakosa.com` → DNS → Records → Export，核对并记下所有非站点记录：
   - Google Search Console 验证记录：`@` `TXT` `google-site-verification=...`
   - 邮件相关记录（如有）：`MX`、SPF (`v=spf1 ...`)、DKIM、DMARC (`_dmarc`)
2. **在国内版 DNSPod 添加根域**：登录腾讯云 DNSPod（国内版），点击「添加域名」→ 输入 `sarvakosa.com`（免费版即可，**暂不切注册商 NS**）。
3. **导入基础记录到 DNSPod `sarvakosa.com`**：
   - 导入 GSC `TXT`（`google-site-verification=...`）—— 预检脚本会强制校验此记录存在；
   - 导入所有邮件 `MX` / `SPF` / `DKIM` 记录；
   - **不要**在 `@` 上创建任何 `CNAME` 记录。
4. **配置 DNSPod 根域 API 凭证**：
   - 方式 A（推荐，独立凭证）：在腾讯云 CAM 为根域 `sarvakosa.com` 授予 DNSPod 策略，将密钥写入 GitHub Actions Secrets：
     - `ROOT_DNS_TENCENTCLOUD_SECRET_ID`
     - `ROOT_DNS_TENCENTCLOUD_SECRET_KEY`
   - 方式 B（复用旧凭证）：扩展现有 `sarvakosa-cn-dns-scheduler` 用户的策略，使其同时包含根域 `sarvakosa.com` 的 DNSPod 权限（工作流在未配置 `ROOT_DNS_*` 时会自动回退读取 `CN_DNS_TENCENTCLOUD_SECRET_*`）。

---

### Phase 1：配置独立 Cloudflare 父 Zone（SaaS 兜底 + 海外入口 + `www` 301）

1. **准备中转域名（父 Zone）**：
   - 注册一个低价域名（如 `.xyz` / `.top` / `.cc`，假设为 `sarva-edge.xyz`），将其 NS 接入你的 Cloudflare 免费账号并确认状态为 `Active`。
   - 进入该中转域名 → **SSL/TLS → Custom Hostnames** → 点击 **Enable Cloudflare for SaaS**（免费套餐包含 100 个 Custom Hostnames，需在账单绑定卡片 0 元激活）。
2. **确认 Cloudflare API Token 权限**：
   - 确保 GitHub Secret `CLOUDFLARE_ZONE_API_TOKEN`（或 `CLOUDFLARE_API_TOKEN`）包含新父 Zone 的以下权限：
     - `Zone -> Zone -> Read`
     - `Zone -> Zone Settings -> Edit`（脚本自动关闭 ECH / HTTP/3 / 0-RTT，防国内安卓与微信断连）
     - `Zone -> DNS -> Edit`
     - `Zone -> SSL and Certificates -> Edit`
     - `Zone -> Workers Routes -> Edit`
     - `Account -> Workers Scripts -> Edit`
3. **写入基础仓库变量**（GitHub 仓库 → Settings → Secrets and variables → Actions → **Variables**）：
   - `CF_SAAS_ZONE_NAME` = `你的中转域名`（例如 `sarva-edge.xyz`）
   - ⚠️ **此刻先不要设置 `ROUTING_MODE`**（保持默认 `cn-subdomain`，不影响线上！）。
4. **一键自动化初始化父 Zone**：
   - 打开 GitHub Actions → **`Cloudflare SaaS & Hybrid Routing Setup / Verification`** → `Run workflow`：
     1. 先选 `action: provision-saas-dry-run`、`architecture: apex-hybrid`，检查日志无报错；
     2. 再选 `action: provision-saas-apply`、`architecture: apex-hybrid`、`deploy_worker: true`、`sync_dcv_dnspod: true`。
   - 该工作流会自动完成：
     - 在父 Zone 关闭 `ECH`、`HTTP/3 QUIC`、`0-RTT`，开启 `Brotli` 与 `TLS 1.2+`；
     - 创建 `fallback.<中转域名>`（`AAAA 100::`，Proxied）；
     - 部署 [wrangler.parent-zone.toml](file:///home/antigravity/fabushiios/sarva-dharani-kosa/workers/cn-saas-proxy/wrangler.parent-zone.toml)（Worker 名 `sarvakosa-apex-saas-proxy`，内置 `www -> apex` 和 `cn -> apex` 301 重定向）并在父 Zone 绑定 `*/*` 路由；
     - 创建 `sarvakosa.com` 和 `www.sarvakosa.com` 两个 Custom Hostnames；
     - 自动将 `_cf-custom-hostname`（TXT）和 `_acme-challenge`（Delegated DCV CNAME，含 `www`）写入国内 DNSPod `sarvakosa.com`。
5. **在 DNSPod 添加 `www` 记录**：
   - 在国内 DNSPod `sarvakosa.com` 中添加：`www` | `CNAME` | `默认` | `fallback.<中转域名>` | TTL `600`。
6. **零秒证书无缝技巧（强烈推荐）**：
   - 因为此时公网 NS 仍在旧 Cloudflare，为了在**切 NS 之前**就让父 Zone 的 `sarvakosa.com` 和 `www.sarvakosa.com` 证书提前签发变成 `Active`：
   - 从上一步工作流产物 `outputs/saas-setup.json` 中复制 `_cf-custom-hostname`（TXT）、`_cf-custom-hostname.www`（TXT）、`_acme-challenge`（CNAME）、`_acme-challenge.www`（CNAME），**临时也添加到旧 Cloudflare `sarvakosa.com` Zone 的 DNS 中**。
   - 约 1~3 分钟后，在父 Zone 的 Custom Hostnames 页面看到 `sarvakosa.com` 和 `www.sarvakosa.com` 均显示 **Active（Certificate Active）** 即大功告成！

---

### Phase 2：配置 AxisNow 边缘节点（大陆主承载）

1. **选购边缘节点**：
   - 登录 AxisNow 控制台，在 **AxisNow 边缘（Edge Marketplace / 边缘节点）** 选择 1~2 个面向中国大陆网络优化的节点（推荐香港/日本/新加坡线路，电信 CN2 GIA / 联通 4837 / 移动 CMI；**不要**选用 Multi-Edge `.alidns.io` CNAME）。
   - 记录下分配的固定公网 IPv4 EIP（例如 `198.51.100.10`、`198.51.100.20`）。
2. **配置反代与回源**：
   - **站点域名**：`sarvakosa.com`
   - **回源协议与地址**：`https://sarva-dharani-kosa.pages.dev`
   - **回源 Host / SNI**：`sarva-dharani-kosa.pages.dev`（⚠️ 必填 `pages.dev`，切勿填 `sarvakosa.com`，否则触发 SSL/回源异常）
   - **HTTPS 证书**：为 `sarvakosa.com` 配置有效受信任 TLS 证书（Let's Encrypt / 通用 CA，且有效期 ≥ 14 天）。
     - *提示*：为了不与 Cloudflare SaaS 的 `_acme-challenge` Delegated DCV CNAME 冲突，建议在切 NS 前先上传一张有效证书（或通过 ACME DNS 签发后上传），切 NS 后 AxisNow 可通过 HTTP-01（`/.well-known/acme-challenge/*`）自动续签。
   - **缓存策略**：
     - 静态资源 `/assets/*`、`/fonts/*`、`/corpus/*` 遵循源站 `Cache-Control`（本站已输出 `public, max-age=31536000, immutable`）；
     - 动态接口 `/api/*`、`/qa-api/*` 设为**不缓存（Bypass）**。
3. **将 AxisNow EIP 写入 GitHub Variables**：
   - 若多节点通用三网：`AXISNOW_CN_IPS` = `EIP1,EIP2`
   - 若按运营商精细指定（可选，支持与 `AXISNOW_CN_IPS` 共存）：
     - `AXISNOW_CT_IP`（电信专用 EIP）
     - `AXISNOW_CU_IP`（联通专用 EIP）
     - `AXISNOW_CM_IP`（移动专用 EIP）

---

### Phase 3：GitHub Actions Variables 与 Secrets 总览表

| 类别 | 名称 | 必填 | 示例 / 默认值 | 说明 |
| --- | --- | --- | --- | --- |
| Variable | `CF_SAAS_ZONE_NAME` | **是** | `sarva-edge.xyz` | 独立 Cloudflare 父 Zone 中转域名（不能为 `sarvakosa.com`） |
| Variable | `AXISNOW_CN_IPS` | 推荐 | `203.0.113.10,203.0.113.20` | AxisNow 边缘节点公网 IPv4 列表（逗号分隔）；为空时自动纯走 CF 优选兜底 |
| Variable | `AXISNOW_CT_IP` / `AXISNOW_CU_IP` / `AXISNOW_CM_IP` | 可选 | `203.0.113.11` | 按电信/联通/移动单独绑定的 AxisNow 边缘 EIP |
| Variable | `CF_FALLBACK_TARGET` | 可选 | 自动推导为 `fallback.<CF_SAAS_ZONE_NAME>` | 仅自定义回退子域时填写 |
| Variable | `CF_FALLBACK_IPS` | 可选 | 自动 DNS 解析 | 如需手工固定海外 `默认` 线路的 Cloudflare SaaS 回退 IPv4（逗号分隔） |
| Variable | `CF_PREFERRED_DOMAINS` | 可选 | 内置 `cf.090227.xyz,saas.sin.fan,cloudflare.182682.xyz` | 自定义 Cloudflare 容灾优选域名池 |
| Variable | `CT_PREFERRED_DOMAIN` / `CU_PREFERRED_DOMAIN` / `CM_PREFERRED_DOMAIN` | 可选 | 空 | 按运营商指定 Cloudflare 容灾优选域名或 IPv4 |
| Variable | `MAX_A_RECORDS_PER_LINE` | 可选 | `2`（范围 1~4） | DNSPod 每条线路 `@` 最多写入的健康 `A` 记录数量 |
| Variable | `ROUTING_MODE` | **切 NS 后设为 `apex-hybrid`** | 默认 `cn-subdomain` | 全局架构开关；割接完成前**保持不设** |
| Variable | `RETIRE_CN_REDIRECT` | 可选 | `false` | 设 `true` 后，入口巡检将校验 `cn.sarvakosa.com` 返回 301 → `https://sarvakosa.com/` |
| Secret | `ROOT_DNS_TENCENTCLOUD_SECRET_ID` / `KEY` | 推荐 | CAM 密钥 | 操作 DNSPod 根域 `sarvakosa.com`；未设置时自动回退读取 `CN_DNS_*` |
| Secret | `CLOUDFLARE_ZONE_API_TOKEN` / `CLOUDFLARE_API_TOKEN` | **是** | CF Token | 需覆盖新父 Zone 与 Workers 权限 |
| Secret | `CLOUDFLARE_ACCOUNT_ID` | **是** | 已有 | 部署父 Zone Proxy Worker |
| Secret | `GLOBALPING_API_TOKEN` | 推荐 | 已有 | 提升 Globalping 实测配额 |

---

### Phase 4：割接前预灌入与全链路 Pre-flight 预检（线上 0 影响）

1. **手动预演并向 DNSPod 灌入首批健康 `A` 记录**：
   - 打开 GitHub Actions → **`Layer 1 carrier DNS scheduling (Hybrid AxisNow Edge + Cloudflare SaaS)`** → `Run workflow`：
     - 第一次：`apply_dns: false`、`routing_mode_override: apex-hybrid` → 检查测速表与计划写入的 4 条线路 `A` 记录；
     - 第二次：`apply_dns: true`、`routing_mode_override: apex-hybrid` → 将经实测 + 直连 TLS + HTML 标题验证通过的 `A` 记录写入 DNSPod `sarvakosa.com` 的 `@`（`默认`、`电信`、`联通`、`移动`）。
2. **运行全套 Pre-flight 预检**：
   - 打开 GitHub Actions → **`Cloudflare SaaS & Hybrid Routing Setup / Verification`** → `Run workflow`：
     - `action: verify-preflight`
     - `architecture: apex-hybrid`
   - 预检会逐项验证并给出 `ready=true` 才放行：
     - `[parent-zone-cloudflare-ns]` 父 Zone 权威在 Cloudflare 且不等于 `sarvakosa.com`；
     - `[dnspod-precutover-records]` **直连查询国内 DNSPod 权威 NS (`f1g1ns1.dnspod.net`)**，确认 `sarvakosa.com` 已有 GSC `TXT`、有 `@` `A` 记录、无 `@` `CNAME` 冲突；
     - `[cf-saas-apex-tls]` / `[cf-saas-apex-home]` / `[cf-saas-worker-health]` / 路由矩阵（`/dharani`、字体、`/sitemap.xml`、`/llms.txt`、`/sw.js`）；
     - `[cf-saas-www-canonical-redirect]` 确认 `https://www.sarvakosa.com/` 正确 301 → `https://sarvakosa.com/`；
     - `[axisnow-edge-*]` 逐台严格校验证书 SNI=`sarvakosa.com`、HTTP 200 HTML 标题、无 3xx 劫持、且 `/dharani`、字体、`/sw.js` 代理全部正常；
     - `[preferred-candidate-*]` 校验 Cloudflare 优选域名容灾池。

---

### Phase 5：切注册商 NS、正式切换模式与清理旧 `cn` 子域

1. **切换 Squarespace 权威 NS**：
   - 登录域名注册商 **Squarespace Domains** → `sarvakosa.com` → DNS Settings → Name Servers → 将 Cloudflare 的两组 NS 替换为国内版 DNSPod 分配的 NS（通常为 `f1g1ns1.dnspod.net` 与 `f1g1ns2.dnspod.net`，以 DNSPod 控制台为准）。
2. **割接后三网全球真实验收**：
   - 等待约 5~15 分钟 NS 传播后，运行 **`Cloudflare SaaS & Hybrid Routing Setup / Verification`**：
     - `action: verify-post-cutover`
     - `architecture: apex-hybrid`
     - `check_china: true`
   - 确认 `[root-dnspod-ns]`、`[live-apex-*]`、`[live-www-canonical-redirect]`、`[china-apex-live-probe]` 全部通过（大陆三网直接访问 `https://sarvakosa.com/` 成功率 ≥ 80%、无 `cn.sarvakosa.com` 跳转、无移动断连）。
3. **正式启用新调度模式**：
   - 在 GitHub Repository Variables 中新增：**`ROUTING_MODE` = `apex-hybrid`**。
   - 从此 `layer1-dns.yml`（每 3 小时）和 `edge-observations.yml`（每 6 小时）自动全面运行在 `apex-hybrid` 模式。
4. **旧配置清理与 `cn.sarvakosa.com` 平滑退役**：
   - **清理旧跳转规则**：登录旧 Cloudflare `sarvakosa.com` Zone，禁用或删除「大陆访问跳转到 `cn.sarvakosa.com`」的 Redirect Rule。
   - **可选 301 兼容旧书签（推荐保留 30 天）**：
     - 在 `cf-preferred-domain-setup.yml` 运行一次 `provision-saas-apply`，将 `custom_hostnames` 填为 `sarvakosa.com,www.sarvakosa.com,cn.sarvakosa.com`（Worker 已默认开启 `REDIRECT_CN_TO_CANONICAL = "true"`）；
     - 在 DNSPod `sarvakosa.com` 添加 `cn` `CNAME` `默认` -> `fallback.<中转域名>`；
     - 在 GitHub Variables 中设置 `RETIRE_CN_REDIRECT=true`。
     - 30 天后如不再需要，直接删去 `cn` 记录、清空 `RETIRE_CN_REDIRECT`、并可在 DNSPod 删除旧 `cn.sarvakosa.com` 子域（Zone `100468999`）。
   - **Oracle VPS 分钟级观测同步**：在 Oracle VPS 的 systemd unit 环境中加上 `ROUTING_MODE=apex-hybrid`、`CF_SAAS_ZONE_NAME=<中转域名>`、`AXISNOW_CN_IPS=<EIP>` 后重启 `sarvakosa-route-observer.service`。

---

## 三、应急回滚预案（2 分钟无损恢复）

- **情况 A：仅 AxisNow 边缘节点异常 / 到期**
  - **自动容灾**：`layer1-dns.yml` 每 3 小时自动探测并将异常运营商切换至健康 Cloudflare 优选 IPv4（`cf_090227` / `cf_sinfan` / `cf_182682` 或 `cf_fallback`）。
  - **手动秒切**：清空 GitHub Variable `AXISNOW_CN_IPS`（以及分网 `AXISNOW_*_IP`），立即手动运行 `layer1-dns.yml`（`apply_dns: true`），约 2 分钟内全网切换至纯 Cloudflare 优选 IPv4。
- **情况 B：需要整体回退到原 Cloudflare 托管 + `cn.sarvakosa.com` 架构**
  1. 在 GitHub Repository Variables 中将 `ROUTING_MODE` 改回 `cn-subdomain`（或删除该变量）；
  2. 在 Squarespace Domains 将 `sarvakosa.com` 的 NS 改回 Cloudflare 原 NS（`armando.ns.cloudflare.com`, `may.ns.cloudflare.com`）；
  3. 原 Cloudflare `sarvakosa.com` Zone 与 DNSPod 子域 `cn.sarvakosa.com`（Zone `100468999`）均保持未破坏状态，传播后即可完整恢复原架构。
