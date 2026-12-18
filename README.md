<div align="center">
<br>
<img width="200" src="https://raw.githubusercontent.com/yaaaaaaakkkkkke/sub-store-workers/main/png/cloudflare4.png" alt="Sub-Store Workers">
<br>
<br>
<h2 align="center">Sub-Store Workers</h2>
</div>

<p align="center" color="#6a737d">
Sub-Store 前后端一体的 Cloudflare Workers 移植版
</p>

<p align="center">
<a href="https://deploy.workers.cloudflare.com/?url=https://github.com/yaaaaaaakkkkkke/sub-store-workers">
<img src="https://deploy.workers.cloudflare.com/button" alt="Deploy to Cloudflare">
</a>
<br><br>
<a href="https://github.com/yaaaaaaakkkkkke/sub-store-workers/actions/workflows/ci.yml">
<img src="https://github.com/yaaaaaaakkkkkke/sub-store-workers/actions/workflows/ci.yml/badge.svg" alt="CI">
</a>
<a href="https://github.com/yaaaaaaakkkkkke/sub-store-workers/actions/workflows/sync-upstream.yml">
<img src="https://github.com/yaaaaaaakkkkkke/sub-store-workers/actions/workflows/sync-upstream.yml/badge.svg" alt="Sync Upstream">
</a>
<a href="LICENSE">
<img src="https://img.shields.io/badge/License-GPL--3.0-blue?style=flat-square" alt="License: GPL-3.0">
</a>
<a href="mydocs/codemap/project-overview.md">
<img src="https://img.shields.io/badge/Architecture-Project_Overview-informational?style=flat-square" alt="Project Overview">
</a>
</p>

> **一键部署**：点击上方 **Deploy to Cloudflare** 按钮即可通过 Cloudflare Workers Builds 自动拉取上游 Sub-Store 后端与官方前端 Release、创建 Durable Object (SQLite) 与 KV 绑定完成部署。部署后请**务必设置访问密码 Secret**（见 [API 鉴权](#4-api-鉴权必做)）。
>
> **自动同步上游**：内置 GitHub Actions 工作流每天自动检测上游 Sub-Store 更新、跑测试并部署到 Cloudflare，无需本地操作。详见 [GitHub Actions 自动同步上游](#同步更新)。

## 特性亮点

将 [Sub-Store](https://github.com/sub-store-org/Sub-Store) 完整运行在 Cloudflare Workers 免费版边缘网络，零服务器维护：

- **单 Worker 前后端一体**：通过 Workers Static Assets 自动打包最新官方 `Sub-Store-Front-End` Release，直接打开 Worker 域名即可管理订阅（不再依赖 `sub-store.vercel.app`）
- **Durable Objects (SQLite) 强一致存储**：单实例串行读写，根除多实例并发写覆盖与 KV 60s 最终一致性问题；保留 KV 回退并在首次启动时自动从旧 KV 无损迁移
- **完整上游业务能力**：复用上游核心逻辑（订阅/组合/文件/分享令牌/Gist 备份/Cron 定时同步），构建时预编译 peggy 文法，QuickJS WASM 沙箱执行 Script Operator/Filter（UTF-8 Base64、YAML、console 桥接）
- **GeoIP MMDB 支持**：通过纯 JS `mmdb-lib` 按需加载 `MMDB_COUNTRY_URL` / `MMDB_ASN_URL` 并缓存，恢复节点地区/ASN 查询
- **边缘拉取缓存与超时护栏**：所有出站请求自带 25s 默认超时护栏；订阅拉取支持 `caches.default` 短期缓存与源站故障回退
- **安全加固与可观测性**：敏感环境变量白名单过滤（`/api/utils/env` 零密钥泄露）、CORS 白名单、恒定时间前缀校验、可选强制分享令牌模式（`SUB_STORE_REQUIRE_SHARE_TOKEN`）、轻量安全审计日志与高频异常自动推送告警
- **多通道推送通知**：原生支持 Telegram Bot（`TG_BOT_TOKEN` + `TG_CHAT_ID`）、Shoutrrr 风格 URL（`telegram://`、`bark://`、`discord://`）及传统 HTTP 模板

## 目录

- [快速部署](#部署)
- [连接与验证](#3-打开前端并验证)
- [API 鉴权（必做）](#4-api-鉴权必做)
- [环境变量与管理接口](#环境变量与管理接口)
- [进阶配置 / 平台说明](#进阶配置--平台说明)
- [同步更新](#同步更新)
- [FAQ](#faq)
- [Surge 面板脚本](#surge-面板脚本)
- [致谢](#致谢) ｜ [许可证](#许可证)

<details>
<summary><b>架构说明</b>（想快速部署可跳过）</summary>

```text
sub-store-workers/src/        ← Workers 适配与增强层
Sub-Store/backend/src/        ← 上游后端源码（构建时按 @/ 别名回退引入）
frontend-dist/                ← 官方 Sub-Store-Front-End Release（npm run build 自动拉取）
esbuild.js                    ← 构建桥接（别名解析 / peggy 预编译 / eval 重写 / Node 存根）
```

核心模块职责：

| 文件 | 职责 |
|---|---|
| `src/index.js` | Workers 入口：CORS 白名单、前缀鉴权、Static Assets 前端托管与 SPA 回退、审计日志、Cron 同步，导出 `SubStoreDO` |
| `src/vendor/store-do.js` | Durable Object (SQLite) 单实例强一致存储 |
| `src/vendor/storage.js` | 存储适配器：DO 优先、KV 自动回退、首次启动从旧 KV 无损迁移 |
| `src/vendor/open-api.js` | OpenAPI 适配层、KV/DO 缓存策略、出站超时护栏与 `caches.default` 边缘缓存 |
| `src/vendor/express.js` | Workers fetch handler → 类 Express 路由适配 |
| `src/vendor/quickjs-executor.js` | QuickJS WASM 脚本沙箱（func / nodeFunc / content 三模式 + UTF-8 Base64 / YAML / console 桥接） |
| `src/restful/miscs.js` | `/api/utils/env`、`/api/utils/worker-status`、`/api/utils/audit-logs`、`/api/utils/mmdb/refresh` |
| `src/restful/token.js` | Workers 版分享 Token 签发与校验 |
| `src/utils/safe-env.js` | 暴露给前端的 `SUB_STORE_*` 环境变量白名单 |
| `src/utils/cors.js` | 对齐上游语义的 CORS 白名单策略 |
| `src/utils/backend-path.js` | 路径前缀归一化与恒定时间比对 |
| `src/utils/notify.js` | Telegram Bot / Shoutrrr URL / HTTP 模板推送与日志脱敏 |
| `src/utils/audit-log.js` | 最近 200 条安全审计日志 + 高频 401/403 告警 |
| `src/utils/geo.js` | 基于 `mmdb-lib` 的 Country / ASN GeoIP 适配层 |
| `src/utils/rs.js` | 基于 `@noble/hashes` 的同步证书 SHA-256 指纹计算 |

更详细的项目结构见 [`mydocs/codemap/project-overview.md`](mydocs/codemap/project-overview.md)。

</details>

---

## 部署

> **默认只需部署一个 Worker**（已内置官方前端 + Durable Object SQLite + Cron 定时同步）。
> 如有自有域名，在 Cloudflare Dashboard → Workers → Settings → Domains & Routes 绑定自定义域名即可国内直连；若无自定义域名，也可按折叠区说明启用可选的 Cloudflare Pages 入口。

### 1. 克隆并安装依赖

```bash
# 目录结构（若未手动克隆 Sub-Store，npm run build 也会自动浅克隆到 .upstream/Sub-Store）
git clone https://github.com/sub-store-org/Sub-Store.git
git clone https://github.com/yaaaaaaakkkkkke/sub-store-workers.git

cd sub-store-workers
npm install
npx wrangler login
```

### 2. 准备配置文件 & 部署 Worker

```bash
cp wrangler.toml.example wrangler.toml
```

- **纯新部署**：直接保持 `wrangler.toml` 中的 `SUB_STORE_DO`（Durable Objects SQLite），若不需要 KV 回退可删除 `[[kv_namespaces]]` 段。
- **老 KV 用户平滑迁移**：保留 `[[kv_namespaces]]` 并填入已有 KV ID；首次请求时会自动把 `sub-store` / `root` / `audit_logs` 无损迁入 `SubStoreDO`（旧 KV 数据原样保留作只读备份）。

```bash
# 一条命令自动编译后端 + 拉取官方前端 Release + 部署 Worker
npm run deploy
```

> 本地存在 `wrangler.toml` 时（已被 `.gitignore` 忽略），`npm run dev` 与 `npm run deploy` 会自动优先使用它；否则使用仓库自带的 `wrangler.jsonc`（供一键部署按钮使用）。

> ⚠️ **部署完未设置密码前，管理 API 处于公开状态**，请立即完成下方 [4. API 鉴权](#4-api-鉴权必做)。

### 3. 打开前端并验证

直接用浏览器打开你的 Worker 域名（如 `https://sub-store-workers.your.workers.dev/` 或自定义域名），即可加载内置官方前端；在前端「设置 → 后端配置」中填写：

```text
https://你的域名/你的密码
```

验证部署状态：

```text
GET https://你的域名/你的密码/api/utils/worker-status
```

预期返回关键字段：

```json
{
  "status": "success",
  "data": {
    "runtime": "Cloudflare Workers",
    "storage": { "engine": "durable-object", "doBound": true, "kvBound": true },
    "auth": { "backendPathConfigured": true, "managementApiPublic": false, "requireShareToken": false },
    "cors": { "mode": "allowlist" },
    "capabilities": {
      "embeddedFrontend": true,
      "scriptOperator": { "supported": true, "engine": "quickjs" },
      "edgeFetchCache": true,
      "auditLog": true
    }
  }
}
```

### 4. API 鉴权（必做）

推荐用 **Cloudflare Worker Secret** 存储路径密码 `SUB_STORE_FRONTEND_BACKEND_PATH`（**切勿**明文写进 `wrangler.toml [vars]`，否则既可能随提交泄露，也会在每次 deploy 时覆盖 Secret）。

#### 方式 A（推荐）：一键生成并写入 Secret

```bash
# Linux / macOS
npm run rotate-secret:sh

# Windows PowerShell
npm run rotate-secret
```

脚本会用加密随机数生成 32 位 URL-safe 密码（自动加 `/` 前缀），直接通过管道写入 Worker Secret 并复制到剪贴板（密码不落盘、不回显）。

也可手动写入（输入时带 `/` 前缀，如 `/aBc123XyZ`）：

```bash
npx wrangler secret put SUB_STORE_FRONTEND_BACKEND_PATH
```

> 若启用了 GitHub Actions 自动同步且希望健康检查精确验证 `/api/utils/worker-status`，请把同一个值填到仓库 Secret `SUB_STORE_FRONTEND_BACKEND_PATH`。

> **分享链接说明**：
> - 默认情况下，`/download/*` 与 `/share/*?token=...` 对客户端开放；订阅列表中的“分享”按钮在通过密码前缀访问时自动启用。
> - 如需关闭裸 `/download/*` 公开拉取、强制外部仅能使用带有效期的 `/share/*?token=...`，将 `SUB_STORE_REQUIRE_SHARE_TOKEN` 设为 `true` 即可。

<details>
<summary><b>自定义域名注意事项</b></summary>

- SSL/TLS 加密模式必须设为 **Full**（Cloudflare Dashboard → 域名 → SSL/TLS → 概述）
- Cloudflare 免费 SSL 证书仅覆盖**一级子域名**（`substore.example.com` ✅，`a.b.example.com` ❌）
- 如不希望在 `wrangler.toml` 里写死域名，直接在 Dashboard 的 Workers → Domains & Routes 绑定即可，后续可随时更换

</details>

<details>
<summary><b>可选：同时部署 Cloudflare Pages（仅无自有域名时需要）</b></summary>

如果既没有自有域名、当前网络又无法直连 `*.workers.dev`，可以额外部署一个 Pages 项目作纯后端入口（Pages 不支持 Durable Object 类定义，需在 Dashboard 手动绑定 KV `SUB_STORE_DATA` 和 Secret `SUB_STORE_FRONTEND_BACKEND_PATH`）：

```bash
# 默认项目名 sub-store，可通过环境变量指定
PAGES_PROJECT_NAME=my-sub-store npm run deploy:pages
```

Dashboard 绑定步骤（设置 → 绑定 / 变量和机密）：

1. 添加 KV 绑定：变量名 `SUB_STORE_DATA`
2. 添加加密 Secret：`SUB_STORE_FRONTEND_BACKEND_PATH` = `/你的密码`
3. 保存后重新执行一次 `npm run deploy:pages` 使绑定生效

![进入项目](png/1.png)
![添加绑定](png/2.png)
![选择 KV](png/3.png)
![保存绑定](png/4.png)
![添加变量](png/5.png)
![填写变量](png/6.png)

</details>

---

## 环境变量与管理接口

### 环境变量一览

| 分类 | 变量名 | 说明 | 推荐存储方式 |
|---|---|---|---|
| **安全与鉴权** | `SUB_STORE_FRONTEND_BACKEND_PATH` | 管理 API 路径前缀密码（必须以 `/` 开头，如 `/aBc123`） | Worker Secret |
| | `SUB_STORE_CORS_ALLOWED_ORIGINS` | 允许跨域的 Origin 列表（逗号分隔）；默认放行官方前端与当前同源，填 `*` 全放行 | Vars |
| | `SUB_STORE_REQUIRE_SHARE_TOKEN` | 设为 `true` 禁用裸 `/download/*` 公开访问，外部强制走 `/share/*?token=...` | Vars |
| **功能与显示** | `SCRIPT_ENGINE` | 脚本引擎，默认 `quickjs`（WASM 沙箱）；设为 `disabled` 关闭 | Vars |
| | `SUB_STORE_BACKEND_CUSTOM_NAME` | 前端显示的后端名称（默认 `Workers`） | Vars |
| | `SUB_STORE_BACKEND_CUSTOM_ICON` | 前端显示的后端图标 URL | Vars |
| **通知告警** | `TG_BOT_TOKEN` + `TG_CHAT_ID` | 原生 Telegram Bot 推送（同步状态 + 高频 401/403 安全告警） | Worker Secret |
| | `SUB_STORE_PUSH_SERVICE` | 通用推送地址，支持 `telegram://token@telegram?chats=id`、`bark://key@api.day.app`、`discord://token@id` 或含 `[推送标题]`/`[推送内容]` 的 HTTP URL（多条可换行分隔） | Worker Secret |
| **缓存与 GeoIP** | `SUB_STORE_DISABLE_EDGE_CACHE` | 设为 `true` 关闭出站订阅 `caches.default` 边缘缓存 | Vars |
| | `SUB_STORE_EDGE_CACHE_TTL` | 出站订阅边缘缓存 TTL（秒，范围 5–3600，默认 60；回源失败时自动回退陈旧缓存） | Vars |
| | `MMDB_COUNTRY_URL` / `MMDB_ASN_URL` | 可选 GeoIP Country / ASN `.mmdb` 下载 URL（也兼容 `SUB_STORE_MMDB_*_URL`） | Vars |

> `/api/utils/env` 仅暴露白名单内的非敏感显示字段（如名称/图标/Cron），绝不回显路径密码、推送密钥或 Token。

### 新增运维管理接口（均需携带路径前缀密码）

| 接口 | 方法 | 说明 |
|---|---|---|
| `/api/utils/worker-status` | `GET` | 查看存储引擎（DO/KV）、鉴权状态、CORS 策略、内嵌前端、QuickJS、GeoIP、通知状态 |
| `/api/utils/audit-logs?limit=100` | `GET` | 查询最近安全审计日志（滚动保留 200 条，含 IP/国家/ASN/脱敏路径，记录 401/403、无效分享令牌与管理写操作） |
| `/api/utils/audit-logs` | `DELETE` | 清空安全审计日志 |
| `/api/utils/mmdb/refresh` | `POST` | 手动强制刷新 GeoIP Country / ASN MMDB 缓存 |

---

## 进阶配置 / 平台说明

<details>
<summary><b>本地开发与测试</b></summary>

```bash
# 运行全部单元测试（Mocha + Chai）
npm test

# 仅构建 Worker 后端产物（跳过前端下载）
npm run build:worker

# 仅拉取/更新官方前端 Release（可用 SUB_STORE_FRONTEND_TAG 指定版本）
npm run build:frontend

# 本地启动 Wrangler 开发服务器（默认 http://127.0.0.1:8787）
npm run dev
```

</details>

<details>
<summary><b>存储引擎说明（Durable Objects SQLite & KV 迁移）</b></summary>

- **首选 Durable Objects (SQLite)**：配置 `SUB_STORE_DO` 绑定后，所有数据通过单实例 `SubStoreDO('primary')` 串行读写，避免多实例并发覆盖与 KV 60s 最终一致性问题，且 Cloudflare Workers 免费版即可使用 SQLite-backed DO。
- **平滑迁移**：同时保留 `SUB_STORE_DO` 与旧 `SUB_STORE_DATA` KV 绑定上线后，首次请求会自动将 KV 中的 `sub-store`、`root`、`audit_logs` 拷贝入 DO 并写入 `__migrated_from_kv_v1` 标记；旧 KV 数据保持原样不删除。确认迁移无误后可随时移除旧 KV 绑定。
- **纯 KV 回退**：未绑定 `SUB_STORE_DO`（如 Cloudflare Pages）时自动回退 KV；管理 API、带前缀请求与 `/share/` 会跳过 KV 60s 边缘缓存，写操作同步落盘后再返回响应。

</details>

<details>
<summary><b>Cron 定时同步</b></summary>

Workers 内置 Cron Trigger，默认每天 **UTC 15:55（北京时间 23:55）** 自动同步开启了同步的 Artifacts 与 Gist 备份。

可在 `wrangler.toml` 修改频率：

```toml
[triggers]
crons = ["55 15 * * *"]  # UTC 时间，+8 即北京时间
```

> 前提：在前端「设置」中配置好 GitHub 用户名与 Gist Token。

</details>

<details>
<summary><b>Workers 平台限制与已知差异</b></summary>

| 限制 | 说明 |
|---|---|
| **CPU 时间** | 免费版 10 ms / 请求，付费版默认 30 s（`limits.cpu_ms` 可调至 5 min）。注意等待慢响应的网络 IO 不计入 CPU 时间 |
| **subrequest 数量** | 免费版 50 个外部请求 / 次调用；付费版 10,000+ |
| **出站超时** | 本项目已为所有出站 `fetch` 加上 25 s 默认超时护栏，并在源站短暂异常时自动回退最近成功的边缘缓存 |
| **出站 IP 为境外** | 从 Cloudflare 边缘节点拉取订阅，限制仅中国大陆 IP 访问的机场源无法直接拉取 |
| **自定义 SOCKS/HTTP 代理** | 暂不支持在 Workers 内经第三方代理转发拉取订阅（如有需求建议使用 VPS/Docker 版） |
| **QuickJS 脚本沙箱** | 支持 `async/await`、UTF-8 `b64d/b64e`、`Buffer.from`、`yaml`/`ProxyUtils.yaml`、`console`；不支持 Node 原生 `fs`/`require` 任意 npm 包 |

</details>

---

## 同步更新

<details>
<summary><b>手动更新</b></summary>

```bash
# 更新上游源码（如本地独立克隆了 ../Sub-Store）
cd Sub-Store && git pull

# 更新本项目并重新构建部署（Worker Secret 不会被覆盖）
cd ../sub-store-workers && git pull && npm run deploy
```

</details>

<details>
<summary><b>GitHub Actions 自动同步上游（推荐）</b></summary>

仓库内置两个工作流：
- `.github/workflows/ci.yml`：每次 Push / PR 自动运行单元测试、构建与包体积检查。
- `.github/workflows/sync-upstream.yml`：每天 **00:00（北京时间）** 自动检测上游 Sub-Store 更新 → 跑上游及 Workers 单测 → 构建后端与最新官方前端 → 部署 Workers（按需部署 Pages）→ 健康检查 → 提交 `.upstream-sha` 并推送通知。

#### 1. 创建 Cloudflare API Token

进入 [Cloudflare API Tokens](https://dash.cloudflare.com/profile/api-tokens) → Create Token → **Custom Token**，勾选：

| 资源 | 权限 |
|---|---|
| Account → Workers 脚本 | 编辑 |
| Account → Workers KV 存储 | 编辑 |
| Account → Cloudflare Pages | 编辑（如开启 Pages 部署） |
| User → 用户详细信息 | 读取 |

#### 2. 配置 GitHub Repository Secrets

进入仓库 `Settings → Secrets and variables → Actions → Repository secrets`：

| Secret 名称 | 必填 | 说明 |
|---|---|---|
| `CLOUDFLARE_API_TOKEN` | 是 | 上一步创建的 Cloudflare API Token |
| `CLOUDFLARE_ACCOUNT_ID` | 是 | Cloudflare Account ID |
| `KV_NAMESPACE_ID` | 是 | KV 命名空间 ID（用于迁移/回退） |
| `WORKERS_SUBDOMAIN` | 是 | Workers 子域名（`sub-store-workers.<子域名>.workers.dev`） |
| `NO_PAGE` | 否 | 设为 `true` 跳过 Pages 部署（仅部署单 Worker，推荐） |
| `PAGES_PROJECT_NAME` | 否 | 仅当 `NO_PAGE` 不为 `true` 时生效，如 `sub-store` |
| `SUB_STORE_FRONTEND_BACKEND_PATH` | 否 | 填写后健康检查会深度校验 `/api/utils/worker-status`（含存储与鉴权状态） |
| `TG_BOT_TOKEN` / `TG_CHAT_ID` | 否 | Telegram Bot 通知（同步成功/失败推送，可选） |
| `BARK_KEY` | 否 | Bark 推送 Key，用于同步成功/失败通知 |

#### 3. 手动触发验证

进入仓库 **Actions → Sync Upstream Sub-Store → Run workflow**，勾选 `force = true` 运行一次即可验证全链路。

</details>

---

## FAQ

<details>
<summary><b>常见问题</b></summary>

**Q: 打开 Worker 域名后，前端里的后端地址应该填什么？**
A: 填 `https://你的域名/你的密码`（末尾带设置的 `SUB_STORE_FRONTEND_BACKEND_PATH`），或直接访问 `https://你的域名/?api=https://你的域名/你的密码` 一键配置。

**Q: 忘了设置的路径密码怎么办？**
A: Cloudflare Secret 无法查看明文，直接运行 `npm run rotate-secret:sh`（Windows 用 `npm run rotate-secret`）重置即可。

**Q: 老版本 KV 升级到 Durable Objects 会丢数据吗？**
A: 不会。只要保留 `SUB_STORE_DATA` KV 绑定，首次访问会自动把旧数据拷贝到 `SubStoreDO`（SQLite），且不会删除旧 KV 数据；建议大版本升级前仍在前端导出一次 JSON 或 Gist 备份。

**Q: 前端提示 `找不到 Sub-Store Artifacts Repository`**
A: 正常现象，尚未创建任何同步配置。在「同步」页新增第一条同步配置后会自动创建。

**Q: 某些订阅源拉取超时或返回空？**
A: Workers 节点位于境外，部分限制大陆 IP 的订阅源会拒访；若节点数极多触发免费版 10ms CPU 限制，可升级 Workers 付费版并适当提高 `limits.cpu_ms`。

</details>

---

## Surge 面板脚本

<details>
<summary><b>展开查看</b></summary>

`surge/` 目录下提供了一个 Surge Panel 脚本，可在 Surge 面板中实时监控 Cloudflare Workers 用量（请求数、KV 读写、Sub-Store 订阅数与版本）。

模块地址：

```text
https://raw.githubusercontent.com/yaaaaaaakkkkkke/sub-store-workers/main/surge/SubStorePanel.sgmodule
```

| 参数 | 说明 |
|---|---|
| `ID` | Cloudflare Account ID |
| `Token` | 具备 `Account Analytics: Read` 权限的 Cloudflare API Token |
| `Limit` | 每日请求额度，默认 `100000` |
| `SubStoreURL` | Sub-Store 后端地址（可选，如 `https://example.com/your-path`） |
| `Lang` | `en` 或 `cn`，默认 `en` |

</details>

---

## 致谢

- 基于 [Sub-Store](https://github.com/sub-store-org/Sub-Store) 与 [Sub-Store-Front-End](https://github.com/sub-store-org/Sub-Store-Front-End)，感谢原作者及所有贡献者
- 移植架构源自 [Yu9191/sub-store-workers](https://github.com/Yu9191/sub-store-workers)
- QuickJS WASM Script Operator 适配贡献者：`0xPoker`

## 许可证

[GPL-3.0](LICENSE)
