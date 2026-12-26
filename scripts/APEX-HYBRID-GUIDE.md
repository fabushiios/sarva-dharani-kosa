# 统一主域名 `sarvakosa.com` 改造手册（纯方案 D + Cloudflare Web Analytics）

本手册用于将线上站点从「`sarvakosa.com`（CF Free，移动 `104.21.72.79` 100% 断连）+ `cn.sarvakosa.com` 子域跳转」**零停机升级**为：

- **全球统一主域名 `https://sarvakosa.com`**（彻底告别 `cn.sarvakosa.com`）；
- **全链路留在 Cloudflare 生态内**：仅把 `sarvakosa.com` 的权威 DNS（NS）迁至国内版 DNSPod（`@` 仅写 `A` 记录，100% 保护根域 `MX`/`TXT`），网站源站（Pages）、CDN 代理与安全防护（独立父 Zone Cloudflare for SaaS + Proxy Worker）以及全站流量统计（**Cloudflare Web Analytics** + 父 Zone Analytics）全部在你的同一个 Cloudflare 账号中统一查看，**零第三方加速平台依赖**。

> **默认零停机安全开关**：仓库默认 `ROUTING_MODE=cn-subdomain`。合并 PR 到 `main` 后**不会**影响当前线上 `cn.sarvakosa.com` 的自动调度；只有在完成外部控制台配置、通过 Pre-flight 全检、切完注册商 NS 后，再将仓库变量 `ROUTING_MODE` 设为 `apex-hybrid` 才正式接管。

---

## 一、架构总览（纯方案 D）

```text
用户访问 https://sarvakosa.com
          │
          ▼
  国内版 DNSPod（sarvakosa.com 根域权威，@ 仅写 A 记录，与 MX / TXT 100% 兼容）
          │
          ├── 中国大陆（电信 / 联通 / 移动）
          │     └── 每 3 小时实测优选的健康 Cloudflare IPv4（每线最多 2 条双活 A 记录）
          │         → 避开被阻断的 104.21.72.79，直接进入独立父 Zone Cloudflare for SaaS
          │         → sarvakosa-apex-saas-proxy Worker（流式注入 Web Analytics）→ Cloudflare Pages
          │
          └── 海外（默认线路）
                └── 始终锁定独立父 Zone Cloudflare SaaS 官方回退源（fallback.<父域名> 实测健康 A 记录）
                    → 完整保留 Cloudflare 全球 Anycast、边缘缓存与 DDoS 防护

用户访问 https://www.sarvakosa.com
          └── DNSPod CNAME → fallback.<父域名> → 父 Zone Proxy Worker 301 → https://sarvakosa.com/

全站流量统一监控（均在同一 Cloudflare 账号内）
          ├── Cloudflare 中转父 Zone → Analytics & Logs：边缘总请求、带宽、缓存命中率、安全拦截
          └── Cloudflare Web Analytics（sarvakosa.com）：全站真实 PV / UV、热门佛经页、地区、Core Web Vitals
```

---

## 二、零停机迁移步骤（按顺序执行）

### Phase 0：邮箱替代实测与国内 DNSPod 根域预建（切 NS 前必做）

> **⚠️ 邮箱硬前置条件**：将 `sarvakosa.com` 的 NS 从 Cloudflare 切到国内 DNSPod 后，**Cloudflare Email Routing 会自动停用**。**在替代邮箱/转发方案尚未保存并端到端收发实测通过前，严禁切换注册商 NS 或删除旧 MX！** 若正在使用 `@sarvakosa.com` 收发邮件，须先配置新邮局（腾讯企业邮 / 飞书 / Zoho / ImprovMX 等），保存全部 `MX`/`SPF`/`DKIM` 记录并实测收信正常后，再推进后续割接。

1. **导出旧记录**：打开 Cloudflare Dashboard → `sarvakosa.com` → DNS → Records → Export，记录：
   - Google Search Console 验证记录：`@` `TXT` `google-site-verification=...`
   - 邮件记录（如有）：`MX`、SPF、DKIM、DMARC
2. **在国内版 DNSPod 添加根域**：登录腾讯云 DNSPod（国内版）→ 添加域名 `sarvakosa.com`（免费版即可，**先不切注册商 NS**）。
3. **预填基础记录**：
   - 导入 GSC `TXT`（`google-site-verification=...`）—— 预检脚本会强制校验该记录存在；
   - 导入经实测可用的邮件 `MX`/`TXT` 记录（如有）；
   - **切勿**在 `@` 上创建 `CNAME` 记录。
4. **准备 DNSPod 根域 API 凭证**：
   - 方式 A（推荐）：在腾讯云 CAM 创建/授权可操作 `sarvakosa.com` 根域的密钥，写入 GitHub Actions Secrets：
     - `ROOT_DNS_TENCENTCLOUD_SECRET_ID`
     - `ROOT_DNS_TENCENTCLOUD_SECRET_KEY`
   - 方式 B：扩展原 `CN_DNS_TENCENTCLOUD_SECRET_*` 用户的 CAM 策略使其覆盖根域 `sarvakosa.com`（未设 `ROOT_DNS_*` 时工作流自动回退使用 `CN_DNS_*`）。

---

### Phase 1：准备 Cloudflare 中转父 Zone 并开通免费 SaaS

> 为什么不能用 `cn.sarvakosa.com` 做父 Zone？Cloudflare 免费版不允许把子域名作为独立 Zone 接入（仅 Enterprise 支持），因此需要一个独立的根域名（可以是已有在线/闲置域名如 `371080.xyz`，或低价纯数字 `.xyz`）。
> **复用已有父站点安全保证**：`cf-setup-saas-preferred.sh` 默认**完全保留父 Zone 已有全区设置**（不会改动父站点当前的 `HTTP/3`、最低 `TLS` 版本、`ECH`、`0-RTT` 等全区参数），且工作流默认 `exclude_parent_site: true`、`modify_zone_settings: false`，放行父站点自身流量互不干扰。

1. **接入父 Zone 并开启 Cloudflare for SaaS**：
   - 确认中转域名（如 `371080.xyz`）已在父 Zone 所属 Cloudflare 账号中处于 **Active** 状态；
   - 进入该域名 → **SSL/TLS → Custom Hostnames** → 点击 **Enable Cloudflare for SaaS**（免费套餐包含 100 个 Custom Hostnames，需绑定支付方式 0 元激活）。
2. **配置父 Zone 独立 Cloudflare Secrets（账号隔离）**：
   - 在 GitHub Secrets 中配置父 Zone 所属账号的独立凭证（与主账号 `CLOUDFLARE_ACCOUNT_ID` / `CLOUDFLARE_API_TOKEN` 隔离）：
     - `CF_SAAS_ACCOUNT_ID`
     - `CF_SAAS_API_TOKEN`
   - 所需权限：
     - `Zone -> Zone -> Read`
     - `Zone -> Zone Settings -> Read`（仅只读检查；默认不修改全区设置，无需 `Zone Settings:Edit`）
     - `Zone -> DNS -> Edit`
     - `Zone -> SSL and Certificates -> Edit`
     - `Zone -> Workers Routes -> Edit`
     - `Zone -> Single Redirect -> Edit`（强烈推荐：写入 2 条按主机名隔离的 301 规则，0 Worker 消耗且完整保留父站点已有规则）
     - `Account -> Workers Scripts -> Edit`

---

### Phase 2：开通 Cloudflare Web Analytics 并填入仓库变量

1. 登录 Cloudflare Dashboard → 左侧 **Analytics & Logs → Web Analytics** → 点击 **Add a site**。
2. 选择 **Manage hostnames manually（手动安装 JS 代码片段）**，输入主机名：**`sarvakosa.com`**。
3. 在生成的 `<script ... data-cf-beacon='{"token": "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"}'>` 中，**仅复制引号内的 32 位 `token` 字符串**。
4. 打开 GitHub 仓库 → **Settings → Secrets and variables → Actions → Variables**，填入以下 2 个变量：
   - `CF_SAAS_ZONE_NAME` = `你的中转父域名`（如 `371080.xyz`）
   - `CF_WEB_ANALYTICS_TOKEN` = `刚才复制的 32 位 Web Analytics token`
   - ⚠️ **此时先不要设置 `ROUTING_MODE`**（线上仍稳跑旧 `cn-subdomain`，零影响）。

> **全站无死角统计 & 静态 0 Worker 额度原理**：
> - `vite.config.ts` 在生产/测试构建时把 `VITE_CF_WEB_ANALYTICS_TOKEN` 静态写入 `dist/index.html`；通过父账号 **Workers Static Assets**（`wrangler.parent-zone-assets.toml`，`run_worker_first = false`）直出首页、`/assets/*`、`/fonts/*`、`/corpus/*.gz`、`/data/*`、`/sitemap*.xml` 等所有静态文件，**0 Worker 额度消耗（无限量免费，与原 Cloudflare Pages 静态托管一致）**；
> - 动态 SSR 与 API 路径（`/dharani/*`、`/sutra/*`、`/merits/*`、`/topic/*`、`/about`、`/api/*` 等 `functions/` 路由）落入代理 Worker 回源 `sarva-dharani-kosa.pages.dev`，并由原生流式 `HTMLRewriter` 自动补齐 SSR 页面信标（内置去重，绝不重复注入）。

---

### Phase 3：一键初始化父 Zone、部署 Worker Static Assets 并预签发证书（零停机）

1. 打开 GitHub Actions → **`Cloudflare SaaS & Pure Option D Setup / Verification`** → `Run workflow`：
   - 先用 `action: provision-saas-dry-run`、`architecture: apex-hybrid`、`deploy_worker: true`、`deploy_static_assets: true`、`sync_redirect_rules: true`、`exclude_parent_site: true`、`modify_zone_settings: false` 完整演练一遍（脚本内置双重 dry-run 写拦截，零写操作且完整输出计划绑定的 Worker 路由与隔离 Redirect Rules）；
   - 审查 dry-run 日志与 `outputs/saas-setup.json` 确认无误后，再运行正式写入：
     - `action`: **`provision-saas-apply`**
     - `architecture`: **`apex-hybrid`**
     - `deploy_worker`: **`true`**
     - `deploy_static_assets`: **`true`**（自动构建 `dist/` 并以 Workers Static Assets 上传，静态文件 0 Worker 额度消耗）
     - `sync_redirect_rules`: **`true`**（写入 2 条仅匹配 `www.sarvakosa.com` / `fallback.<父域>` / `http://sarvakosa.com` 的 301 规则，完整保留父站点已有规则）
     - `exclude_parent_site`: **`true`**（复用在线父站点如 `371080.xyz` 时必须保持 `true`）
     - `modify_zone_settings`: **`false`**（复用在线父站点时必须保持 `false`，保留父站点原有 `HTTP/3` / `TLS` 等全区设置）
     - `sync_dcv_dnspod`: **`true`**
   - 脚本会自动完成：
     1. 保留父 Zone 已有全区设置（零 `PATCH /settings`）；
     2. 创建 `fallback.<父域名>`（`AAAA 100::`，Proxied）；
     3. 部署 `sarvakosa-apex-saas-proxy`（含 `dist/` Static Assets，静态 0 消耗、动态回源 Pages），并按零劫持窗口顺序先绑定父站点放行路由（`${ZONE_NAME}/* -> None`、`*.${ZONE_NAME}/* -> None`、`fallback.${ZONE_NAME}/* -> Worker`），最后绑定 `*/* -> Worker`；
     4. 幂等同步 2 条按主机名隔离的 Single Redirect Rules（先于静态资产执行、0 Worker 消耗完成 `www`/`fallback`/`http -> https` 301，绝不改动父站点已有规则）；
     5. 创建 `sarvakosa.com` 和 `www.sarvakosa.com` Custom Hostnames，并将所有权 `TXT` 和 Delegated DCV `_acme-challenge` `CNAME` 自动写入国内 DNSPod `sarvakosa.com`。
   - **后续发版自动同步**：以后每次运行 `Deploy Production (正式版) to Cloudflare Pages`（`scripts/deploy-cf-prod.sh`），会自动将同一份 `dist/` 同步到主账号 Pages 与父账号 `sarvakosa-apex-saas-proxy` Static Assets（调用 `scripts/sync-parent-worker-assets.sh --apply`），保持两端零漂移。
2. **在国内 DNSPod `sarvakosa.com` 添加 `www` 记录**：
   - `www` | `CNAME` | `默认` | `fallback.<父域名>` | TTL `600`。
3. **零秒证书无缝技巧（强烈推荐）**：
   - 切 NS 前公网解析仍在旧 Cloudflare。从工作流产物 `outputs/saas-setup.json` 复制 `_cf-custom-hostname`、`TXT` 与 `_acme-challenge`、`CNAME`（含 `www`），**临时也粘贴一份到旧 Cloudflare `sarvakosa.com` Zone**。
   - 等待 1~3 分钟，在父 Zone 的 Custom Hostnames 看到 `sarvakosa.com` 和 `www.sarvakosa.com` 均变成 **Active（证书已签发）** 后再进入下一步，即可做到 **0 秒断连、真正零停机割接**！

---

### Phase 4：预灌入三网优选 `A` 记录 & 全链路 Pre-flight 预检

1. **向国内 DNSPod 灌入首批实测健康的 Cloudflare 优选 `A` 记录**：
   - 打开 GitHub Actions → **`Layer 1 carrier DNS scheduling (Cloudflare SaaS Preferred IPv4s)`** → `Run workflow`：
     - 第一次：`apply_dns: false`、`routing_mode_override: apex-hybrid`（Dry-Run 预览三网测速和推荐 IP）；
     - 第二次：`apply_dns: true`、`routing_mode_override: apex-hybrid`（自动将验证通过的 `A` 记录写入 DNSPod `sarvakosa.com` 的 `@` 四条线路：`默认`、`电信`、`联通`、`移动`）。
2. **运行全套 Pre-flight 预检**：
   - 打开 GitHub Actions → **`Cloudflare SaaS & Pure Option D Setup / Verification`** → `Run workflow`：
     - `action`: **`verify-preflight`**
     - `architecture`: **`apex-hybrid`**
   - 确认所有项全绿（`ready=true`，0 blocker、0 warning）：
     - `[parent-zone-cloudflare-ns]` 父 Zone 权威在 Cloudflare
     - `[dnspod-precutover-records]` 直连查 DNSPod 权威 NS：已有 GSC `TXT`、已有 `@` `A` 记录、0 `CNAME` 冲突
     - `[cf-saas-apex-tls]` / `[cf-saas-apex-home]` / `[cf-saas-web-analytics]` / `[cf-saas-worker-health]` / 路由矩阵（`/dharani`、字体、`/sitemap.xml`、`/llms.txt`、`/sw.js`）
     - `[cf-saas-www-canonical-redirect]` `https://www.sarvakosa.com/` 正确 301 → `https://sarvakosa.com/`
     - `[preferred-pool-availability]` Cloudflare 优选域名校验通过

---

### Phase 5：切换 Squarespace NS、正式切换模式与清理旧 `cn` 子域

1. **切换注册商 NS**（仅在邮件替代方案实测保存 + Phase 4 全绿后执行）：登录 **Squarespace Domains** → `sarvakosa.com` → DNS Settings → Name Servers → 改为国内版 DNSPod 分配的两条 NS（通常为 `f1g1ns1.dnspod.net` 与 `f1g1ns2.dnspod.net`）。
2. **割接后全球 & 三网真实验收**：
   - 等待 5~15 分钟 NS 生效后，运行 **`Cloudflare SaaS & Pure Option D Setup / Verification`**：
     - `action`: **`verify-post-cutover`**
     - `architecture`: **`apex-hybrid`**
     - `check_china`: **`true`**
   - 确认 `[root-dnspod-ns]`、`[live-apex-*]`、`[live-www-canonical-redirect]`、`[china-apex-live-probe]`（大陆三网直连 `https://sarvakosa.com/` 全走 Cloudflare `cf-ray`、无 `cn.sarvakosa.com` 跳转）全部通过。
3. **正式打开新模式**：
   - 在 GitHub Repository Variables 中新增：**`ROUTING_MODE` = `apex-hybrid`**。
   - 从此 `layer1-dns.yml`（每 3 小时自动换优）与 `edge-observations.yml`（每 6 小时观测）全面运行在纯方案 D 模式。
4. **旧配置清理（可选 30 天平滑退役 `cn.sarvakosa.com`）**：
   - 在旧 Cloudflare `sarvakosa.com` Zone 停用/删除「大陆跳 `cn.sarvakosa.com`」的 Redirect Rule。
   - 如想保留旧书签 301 跳转到主域名：在 `cf-preferred-domain-setup.yml` 运行一次 `provision-saas-apply`（`custom_hostnames` 填 `sarvakosa.com,www.sarvakosa.com,cn.sarvakosa.com`），在 DNSPod `sarvakosa.com` 添加 `cn CNAME 默认 fallback.<父域名>`，并在 GitHub Variables 设 `RETIRE_CN_REDIRECT=true`。

---

## 三、GitHub Actions Variables 与 Secrets 精简清单

| 类别 | 名称 | 必填 | 说明 |
| --- | --- | --- | --- |
| Variable | `CF_SAAS_ZONE_NAME` | **是** | 独立 Cloudflare 父 Zone 域名（如 `371080.xyz`，不可为 `sarvakosa.com`） |
| Variable | `CF_WEB_ANALYTICS_TOKEN` | **推荐** | Cloudflare Web Analytics 手动安装 32 位 token |
| Variable | `ROUTING_MODE` | **切 NS 后设为 `apex-hybrid`** | 全局开关（割接前留空保持 `cn-subdomain`） |
| Variable | `CF_PREFERRED_DOMAINS` | 可选 | 自定义优选域名池（默认内置 `cf.090227.xyz,saas.sin.fan,cloudflare.182682.xyz`） |
| Variable | `CT_PREFERRED_DOMAIN` / `CU_PREFERRED_DOMAIN` / `CM_PREFERRED_DOMAIN` | 可选 | 分运营商指定优选域名或 IPv4 |
| Variable | `CF_FALLBACK_IPS` | 可选 | 手工固定海外 `默认` 线路的 Cloudflare SaaS 回退 IPv4 |
| Variable | `MAX_A_RECORDS_PER_LINE` | 可选 | 每条线路 `@` 最多写入的健康 `A` 记录数量（默认 `2`） |
| Variable | `RETIRE_CN_REDIRECT` | 可选 | 设为 `true` 后自动巡检 `cn.sarvakosa.com` 301 → `https://sarvakosa.com/` |
| Secret | `CF_SAAS_ACCOUNT_ID` / `CF_SAAS_API_TOKEN` | **是** | 父 Zone 所属 Cloudflare 账号独立凭证（与主账号隔离） |
| Secret | `ROOT_DNS_TENCENTCLOUD_SECRET_ID` / `KEY` | 推荐 | 腾讯云 DNSPod 根域 API 密钥（不设则自动回退 `CN_DNS_*`） |
| Secret | `GLOBALPING_API_TOKEN` | 推荐 | 已有，提升三网实测配额 |

---

## 四、2 分钟无损应急回滚

1. 在 GitHub Variables 中删除 `ROUTING_MODE`（或改回 `cn-subdomain`）；
2. 在 Squarespace Domains 将 `sarvakosa.com` 的 NS 改回 Cloudflare 原 NS（`armando.ns.cloudflare.com`, `may.ns.cloudflare.com`）；
3. 原 Cloudflare `sarvakosa.com` Zone 与 DNSPod 子域 `cn.sarvakosa.com`（Zone `100468999`）均保持未破坏状态，NS 传播后即完整恢复。

---

## 附录：按需可选扩展（未来接入香港/日本反代 VPS 或 AxisNow 边缘）

本套代码原生兼容任意标准 HTTPS 反代边缘节点（回源 `https://sarva-dharani-kosa.pages.dev`，回源 Host/SNI 设 `sarva-dharani-kosa.pages.dev`）。如果未来某天日访问量接近 Cloudflare Worker 免费版 10 万次/天上限，或希望国内延迟进一步压到 40–80ms，**无需改任何代码、无需再切 NS**：
- 只需将你的边缘节点固定公网 IPv4 填入 GitHub Variable `AXISNOW_CN_IPS`（或分网 `AXISNOW_CT_IP` / `AXISNOW_CU_IP` / `AXISNOW_CM_IP`），3 小时调度会自动将其作为大陆首选并在故障时秒切回 Cloudflare 优选 IPv4；清空变量即随时退回纯方案 D。
