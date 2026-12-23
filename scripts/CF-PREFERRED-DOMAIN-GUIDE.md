# Cloudflare for SaaS + 优选域名国内加速架构与上线操作手册

## 架构目标

彻底停用腾讯云 EdgeOne，改用 **单域名 Cloudflare for SaaS + Worker 代理回源 Pages + 国内 DNSPod 三网优选域名自动调度** 优化中国大陆访问：

- **根域名 `sarvakosa.com` 保持零改动**：继续由 Cloudflare 托管 DNS（`armando.ns.cloudflare.com`, `may.ns.cloudflare.com`）并直连 Cloudflare Pages（`sarva-dharani-kosa.pages.dev`），海外访客零代理损耗，保留邮箱 MX、GSC TXT、`www -> 301 -> sarvakosa.com` 及现有 Plan 1 缓存规则与关闭 ECH/HTTP3/0-RTT 的协议优化。
- **国内子域 `cn.sarvakosa.com` 走优选域名**：复用已 NS 委派给国内 DNSPod（`f1g1ns1.dnspod.net`, `f1g1ns2.dnspod.net`，Zone `100468999`）的 `cn.sarvakosa.com` 子域：
  - `电信` / `联通` / `移动` 三条运营商线路按 Globalping 实测自动 CNAME 到延迟最低、可用性 ≥95% 且通过 TLS/内容/CF-Ray 防劫持校验的 **Cloudflare 优选域名**。
  - `默认` 线路永久指向官方回退源 `fallback.sarvakosa.com`，确保海外及小众解析器完全不依赖社区优选域名；当某运营商所有优选域名劣化或失效时，也会自动回退到 `fallback.sarvakosa.com`。

```text
中国大陆访客 (电信 / 联通 / 移动)
  │
  ▼  DNS 解析 cn.sarvakosa.com (国内 DNSPod Zone 100468999 分线路 CNAME)
  ├─ 电信 / 联通 / 移动 ──► 实测最优优选域名 (如 cf.090227.xyz / saas.sin.fan / 自定义池)
  └─ 默认 / 失效自动回退 ──► fallback.sarvakosa.com (Cloudflare 官方回退源)
  │
  ▼  TLS SNI = cn.sarvakosa.com (Cloudflare for SaaS Custom Hostname 自动签发证书)
  ▼  Cloudflare Edge 命中 Worker Route: cn.sarvakosa.com/* -> workers/cn-saas-proxy
  ▼  Worker 重写 URL & Host: sarva-dharani-kosa.pages.dev (规避 Error 522 / 403)
  ▼  Cloudflare Pages 源站 (sarva-dharani-kosa.pages.dev) -> 返回原站 HTML/SSR/静态资源/API
```

> **为什么必须经过 `workers/cn-saas-proxy` 代理 Worker？**
> Cloudflare Pages 自定义域（Custom Domain）会强制持续检查 DNS 记录是否直接指向 `*.pages.dev`，若将记录改为优选域名，Pages 会在数分钟内停用自定义域并返回 `403 / Error 1000`；若仅在 SaaS 回退源 CNAME 到 `pages.dev`，Pages 会因不识别 `Host: cn.sarvakosa.com` 而返回 `522/404`。通过 `workers/cn-saas-proxy` 将请求转发到 `sarva-dharani-kosa.pages.dev` 并显式同步重写 `Host` 头（同时放行 `/.well-known/*` 以免阻塞 DCV 证书续签、保留 301/302 重定向不静默吞并），即可在单域名免费额度下完美打通 **Cloudflare Pages + Cloudflare for SaaS + 优选域名**。

---

## 仓库配套组件一览

| 组件 | 路径 | 作用 |
| --- | --- | --- |
| SaaS 代理 Worker | `workers/cn-saas-proxy/src/index.js`<br>`workers/cn-saas-proxy/wrangler.toml` | 承接 `cn.sarvakosa.com/*` 与 `fallback.sarvakosa.com/*` 流量并透传至 `sarva-dharani-kosa.pages.dev` |
| 一键初始化脚本 | `scripts/cf-setup-saas-preferred.sh` | 幂等创建 `fallback.sarvakosa.com` (`AAAA 100::` 小黄云)、配置 SaaS Fallback Origin、创建 `cn.sarvakosa.com` Custom Hostname 并打印 DNSPod 验证与 DCV 自动续期记录 |
| 优选池共享配置 | `scripts/lib/cf-preferred-domains.mjs` | 统一解析 `CF_PREFERRED_DOMAINS`、`CF_FALLBACK_TARGET` 及三网专用变量与内置候选池 |
| 三网测速探测 | `scripts/probe-china-carriers.mjs` | 通过 Globalping `measurementOptions.request.host=cn.sarvakosa.com` 实测三网各优选域名与回退源，拒绝 3xx 劫持跳转与非 CF 响应 |
| DNSPod 调度器 | `scripts/sync-china-carrier-dns.mjs` | 校验新鲜度、三网样本门槛（≥3 样本、≥95% 成功）、直连 TLS SNI + `cf-ray` + 页面标题后幂等更新国内 DNSPod 分线路记录 |
| 上线前后校验 | `scripts/verify-cf-preferred-domains.mjs` | `preflight` 切流前体检与 `post-cutover` 切流后全链路/三网实测确认 |
| GitHub Actions | `.github/workflows/cf-preferred-domain-setup.yml`<br>`.github/workflows/layer1-dns.yml`<br>`.github/workflows/edge-observations.yml` | 手动初始化/校验、每 6 小时自动优选调度、每 6 小时只读三网观测 |

---

## 分步上线操作清单（从 EdgeOne 平滑切到优选域名）

切换期间原 EdgeOne 记录保持有效，**零停机**完成准备与验证后再切换 DNSPod：

### 步骤 1：在 Cloudflare 控制台开通免费的 Cloudflare for SaaS

1. 登录 Cloudflare Dashboard -> 进入 `sarvakosa.com` Zone -> **SSL/TLS -> Custom Hostnames（自定义主机名）**。
2. 首次启用需绑定支付方式（信用卡或 PayPal），**前 100 个 Custom Hostnames 完全免费（$0/月）**。
3. 确认 `sarvakosa.com` Zone 的 SSL/TLS 加密模式为 **Full** 或 **Full (Strict)**（不要用 Flexible），并已运行过 `cf-optimize-zone.yml`（关闭 ECH、HTTP/3 QUIC、0-RTT）。

### 步骤 2：部署代理 Worker 并初始化 Cloudflare for SaaS

可以直接在 GitHub Actions 运行 **Cloudflare SaaS & Preferred Domain Setup / Verification**（`.github/workflows/cf-preferred-domain-setup.yml`）：
- 先选择 `action = provision-saas-dry-run` 演练检查权限；
- 确认无误后选择 `action = provision-saas-apply` 并勾选 `deploy_worker = true` 执行（需 `CLOUDFLARE_ZONE_API_TOKEN` 具备 `Zone:DNS:Edit`、`Zone:SSL and Certificates:Edit`、`Zone:Workers Routes:Edit` 及 `Account:Workers Scripts:Edit` 权限，或在本地执行）：

```bash
export CLOUDFLARE_ZONE_API_TOKEN="<你的_Token>"
export CLOUDFLARE_ACCOUNT_ID="<你的_Account_ID>"
bash scripts/cf-setup-saas-preferred.sh --apply --deploy-worker
```

或者手动在 Cloudflare Dashboard 完成等价的 4 步：
1. **DNS -> Records**：在 `sarvakosa.com` 下新增 `AAAA` 记录，名称 `fallback`，内容 `100::`，开启 **Proxied（小黄云）**。
2. **部署 Worker**：`npx wrangler deploy --config workers/cn-saas-proxy/wrangler.toml`（会自动绑定两条路由：`cn.sarvakosa.com/*` 与 `fallback.sarvakosa.com/*`）。
3. **SSL/TLS -> Custom Hostnames -> Fallback Origin**：填写 `fallback.sarvakosa.com`，等待状态变为 **Active**。
4. **Add Custom Hostname**：填写 `cn.sarvakosa.com`，最小 TLS 版本 `1.2`，证书验证方式选 **TXT 验证**。

### 步骤 3：在国内 DNSPod（`cn.sarvakosa.com` 子域）添加验证与自动续期记录

登录国内腾讯云 DNSPod，进入 `cn.sarvakosa.com`（Zone `100468999`），根据步骤 2 输出的值添加两条辅助记录（**注意此时暂不修改 `@` 的四条主 CNAME**）：

| 主机记录 | 类型 | 记录值 | 说明 |
| --- | --- | --- | --- |
| `_cf-custom-hostname` | `TXT` | *(步骤 2 输出的所有权验证 token)* | 一次性校验 `cn.sarvakosa.com` 归属权 |
| `_acme-challenge` | `CNAME` | `cn.sarvakosa.com.<zone_uuid>.dcv.cloudflare.com` | **强烈推荐（Delegated DCV）**：证书以后永远自动续期，不受优选域名 CNAME 变更影响（也可先用 TXT 验证再改 CNAME） |

等待 2–5 分钟，直到 Cloudflare Custom Hostnames 页面中 `cn.sarvakosa.com` 的 **Hostname status** 与 **Certificate status** 均变为 **Active**。

### 步骤 4：切流前严格体检（Preflight）

在 GitHub Actions 运行 `cf-preferred-domain-setup.yml`（`action = verify-preflight`），或本地执行：

```bash
node scripts/verify-cf-preferred-domains.mjs --mode preflight
```

确认以下全部 `blocker` 项通过（`ready=true, blockers=0`）：
- `root-cloudflare-ns` / `cn-dnspod-delegation` 正常
- `cf-saas-cn-tls`：`fallback.sarvakosa.com` 使用 SNI `cn.sarvakosa.com` 返回受信任有效证书
- `cf-saas-cn-home` / `cf-saas-worker-health` / `/dharani` / 字体 / `sitemap.xml` / `llms.txt` / `sw.js` 全部通过 Worker 代理返回 `HTTP 200` + `cf-ray` + `x-sarva-edge-mode: cf-saas-preferred`
- `preferred-pool-availability`：至少一个优选域名通过严格 TLS + `cf-ray` + 无跳转劫持 + 标题校验

### 步骤 5：切换到优选域名并停用 EdgeOne

1. 在 GitHub Actions 运行 **Layer 1 carrier DNS scheduling**（`.github/workflows/layer1-dns.yml`）：
   - 先用默认 `apply_dns = false` 演练一次，查看三网各优选域名的实测延迟、成功率与推荐目标；
   - 确认结果满意后，再次手动触发并勾选 **`apply_dns = true`**，脚本会自动把 DNSPod `cn.sarvakosa.com` 的 `默认` 切到 `fallback.sarvakosa.com`，把 `电信` / `联通` / `移动` 分别切到对应实测最优且通过防劫持校验的优选域名。
   - *(之后每 6 小时的定时任务会自动巡检三网优选质量并持续动态优化。)*
2. 等待 TTL（600 秒）过期后，运行切流后校验：

```bash
node scripts/verify-cf-preferred-domains.mjs --mode post-cutover --check-china
```

确认 `cn-no-legacy-edgeone-dns` 与 `china-preferred-live-probe` 通过（全部命中 Cloudflare `cf-ray`，零 EdgeOne 响应头）。
3. 确认稳定 24–48 小时后，即可在腾讯云 EdgeOne 控制台彻底删除旧 `cn.sarvakosa.com` / `sarvakosa.com` 站点，停止 EdgeOne 依赖。

---

## 自定义优选域名池（GitHub Repository Variables）

无需改代码，直接在 GitHub 仓库 **Settings -> Secrets and variables -> Actions -> Variables** 配置以下变量即可随时调整优选域名池：

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `CF_FALLBACK_TARGET` | `fallback.sarvakosa.com` | Cloudflare for SaaS 官方回退源；用于 `默认` 线路及三网兜底回退 |
| `CF_PREFERRED_DOMAINS` | `cf.090227.xyz,saas.sin.fan,cdn.2020111.xyz,cloudflare.182682.xyz` | 逗号分隔的候选优选域名池，支持纯域名或 `id=域名`（如 `yx_a=my-cf.example.com,yx_b=cf.090227.xyz`），建议保持 ≤5 个以适配 Globalping 免费额度 |
| `CT_PREFERRED_DOMAIN` | *(空)* | 可选：为中国电信额外加入专属优选域名或 IPv4 |
| `CU_PREFERRED_DOMAIN` | *(空)* | 可选：为中国联通额外加入专属优选域名或 IPv4 |
| `CM_PREFERRED_DOMAIN` | *(空)* | 可选：为中国移动额外加入专属优选域名或 IPv4 |

---

## 安全防劫持与配额说明

1. **防 BYOIP 恶意劫持与脏节点**：
   - Globalping 探测阶段与 DNSPod 写入前直连复核阶段**双重强制校验**：必须 `HTTP 200`（严禁任何 301/302 跳转）、必须携带 Cloudflare `cf-ray` 响应头、必须通过严格 `cn.sarvakosa.com` TLS SNI 证书校验、且 HTML 标题必须包含 `梵音宝典` / `Sarva-Dhāraṇī-Kośa`。
   - 任意社区优选域名失效（NXDOMAIN/超时/被劫持）时，不会阻塞整个调度任务，系统会自动降级并切换至次优健康优选域名或 `fallback.sarvakosa.com`。
2. **Cloudflare Workers 免费额度**：
   - 海外 `sarvakosa.com` 流量不经过代理 Worker，依然由 Cloudflare Pages 直接承载（静态资源无限免费）。
   - 国内 `cn.sarvakosa.com` 流量经过 `workers/cn-saas-proxy`（免费套餐每日 100,000 次请求）。若日后国内访问量超过 10 万次/天，升级 Workers Paid（$5/月含 1,000 万次）或将静态站迁至 Workers Static Assets 即可无缝扩容。

---

## 紧急一键回退（零外部依赖）

若某时段所有社区优选域名均不稳定，**无需重新启用 EdgeOne**：
1. 暂停 `layer1-dns.yml` 定时任务（或将 `CF_PREFERRED_DOMAINS` 暂时留空/改为仅稳定域名）。
2. 在国内 DNSPod `cn.sarvakosa.com` 将 `默认 / 电信 / 联通 / 移动` 全部 CNAME 指向 `fallback.sarvakosa.com`（Cloudflare 官方回退源），600 秒内全网恢复纯官方 Cloudflare 访问。
