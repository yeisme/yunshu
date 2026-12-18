# 云枢 (`yunshud`) 私有同步中枢与远程 Agent 接入部署指南

`yunshud` 是云枢的零注册个人同步中枢与统一远程网关，支持两种明确隔离的运行模式：

1. **零知识 E2EE 盲中继模式（默认，`--enable-web=false` 且未挂载 `--ledger-db`）**：仅存储经过客户端 AES-256-GCM 加密的变更信封与附件密文块，不接触明文账本、不持有主密钥（KEK）。
2. **宿主账本模式（挂载 `--ledger-db`，可按需启用 `--enable-web=true`）**：在完整保留 E2EE 同步的同时，挂载 Web/PWA RPC 网关（`/api/rpc/*`）、远程 MCP Streamable HTTP（`/v1/mcp`）、远程 CLI 执行（`/v1/cli/exec`）、C 级异步审批（`/v1/approvals/*`）、财务值守例程（`/v1/routines/*`）、统一多源收件（`/v1/ingress/capture`）与限时只读访客通行证（`/v1/guest/*`）。

---

## 1. 快速初始化与启动

```bash
# 构建静态二进制（纯 Go，无需 CGO）
cd server && CGO_ENABLED=0 go build -o yunshud ./cmd/yunshud

# 1. 初始化个人保险库（生成并打印 yunshu-sync://v2 配对链接与终端二维码）
./yunshud init --data-dir ./yunshu-data --public-url https://sync.example.com

# 2A. 以盲中继模式启动（默认端口 :8787，默认关闭 Web 网关）
./yunshud serve --data-dir ./yunshu-data --public-url https://sync.example.com --print-qr

# 2B. 以宿主账本模式启动（开启 Web/PWA、Remote MCP /v1/mcp 与远程 CLI/Agent 能力）
./yunshud serve \
  --data-dir ./yunshu-data \
  --public-url https://sync.example.com \
  --enable-web=true \
  --ledger-db /var/lib/yunshu/yunshu.db \
  --web-dist ./web/dist \
  --allowed-origins https://sync.example.com \
  --print-qr
```

### 常用运维子命令

- `yunshud qr --data-dir ./yunshu-data`：重新打印配对 URI 与终端二维码。
- `yunshud devices list --data-dir ./yunshu-data`：查看已配对设备。
- `yunshud devices revoke --data-dir ./yunshu-data <device_id>`：立即吊销设备并级联撤销其会话与自动化令牌。
- `yunshud passwd --data-dir ./yunshu-data`：轮换访问口令并立即吊销所有活跃会话。

---

## 2. Remote Login v3 远程登录体系

v3 协议彻底淘汰明文口令传输，提供三种由高到低的安全认证通道：

1. **Trusted Device Approval（设备批准，默认推荐）**：
   - 新终端（浏览器或 `yunshu login --hub https://sync.example.com`）调用 `POST /v1/auth/device-login/start`，显示 6 位一次性确认码与二维码。
   - 主人在已信任的桌面端或 Web 端核对网段与确认码后落印批准，新设备自动换取会话令牌，**全程无需输入保险库口令**。
2. **Passkey / WebAuthn Level 2（纯 Go 零 CGO）**：
   - 支持生物识别与硬件安全密钥（ES256 / EdDSA / RS256）免密登录，以及对高风险 C 级审批与「紧急冻结总闸」的 Step-Up 二次确认。
   - **前提要求**：WebAuthn 要求通过 **HTTPS 域名**（或本机 `localhost`）访问；请确保反向代理正确透传 `Host` 与 `X-Forwarded-Proto: https`，且 `Origin` 与 RP ID 域名一致（不支持裸 IP 公网 Passkey）。
3. **零明文口令挑战-响应（`--method password`）**：
   - 客户端先请求 `POST /v1/auth/challenge` 获取 90 秒一次性 `nonce`，在本地完成 `Argon2id -> HKDF-SHA256 -> HMAC-SHA256("yunshu-pair-v3|" + hub_id + "|" + nonce)` 派生后提交 `auth_proof_hmac`，**明文口令永不离开客户端**。
   - **默认拒绝明文口令**：`POST /v1/vault/pair` 默认拒绝携带明文 `password` 字段的请求（返回 `403`）。仅在确需兼容老旧客户端时，才显式传入 `--allow-legacy-plaintext-login=true`（或环境变量 `YUNSHU_ALLOW_LEGACY_PLAINTEXT_LOGIN=true`）；生产环境强烈建议保持默认的 `false`。

---

## 3. 远程 MCP Streamable HTTP (`/v1/mcp`) 与 CLI 接入

挂载 `--ledger-db` 后，`yunshud` 自动提供符合 MCP 2025 Streamable HTTP 规范的 `/v1/mcp` 端点（支持 `POST` JSON-RPC、`GET` SSE 通知与 `DELETE` 会话释放）：

- 每次请求均动态校验 `Authorization: Bearer <ys_mcp_*|ys_agt_*>` 与安全哨兵（网段白名单、每日配额、RPM、Kill Switch），**零正缓存**。
- 远程 Agent 调用 C 级写工具（如确认账目、冲销、调账）时，服务端绝不自签 `confirmation_token`，而是创建异步审批单返回 `202 YUNSHU_APPROVAL_PENDING`，由主人在已信任设备落印批准后执行。

```bash
# 1. 在远端开发机登录中枢（默认 Device Flow，终端展示 6 位确认码与二维码）
yunshu login --hub https://sync.example.com --name prod

# 2. 查看当前上下文与实时网段状态；切换本地/远程模式
yunshu whoami
yunshu context list
yunshu context use local   # 切回本机 SQLite
yunshu context use prod    # 切回远程中枢

# 3. 导出远程 Streamable HTTP MCP 配置（通过 YUNSHU_MCP_TOKEN 引用密钥，不写入明文）
yunshu auth export-config --remote --hub https://sync.example.com --client codex
yunshu auth export-config --remote --hub https://sync.example.com --client claude
yunshu auth export-config --remote --hub https://sync.example.com --client dsh

# 4. 远程执行账本命令（无需本地 SQLite；C 级操作可加 --wait 等待主人落印回执）
yunshu today --json
yunshu ledger confirm led_xxx --revision 2 --wait
```

---

## 4. 远程 Agent Worker (`yunshu agent worker`)

如需在远端 Linux/macOS 主机运行定时财务巡检（`daily_brief`、`weekly_subscriptions`、`anomaly_patrol`、`auto_classify_draft` 等），可为其签发专用 `ys_agt_*` 密钥并启动无头 Worker：

```bash
# 在已登录主人会话的终端签发远程 Agent 密钥
yunshu auth pair --hub https://sync.example.com \
  --name "homebox-worker" --channel cli --scopes R,D

# 在远端主机启动持续心跳与例程认领循环（支持 SIGINT/SIGTERM 优雅退出）
export YUNSHU_AGENT_KEY="ys_agt_..."
yunshu agent worker \
  --hub https://sync.example.com \
  --node-id nod_homebox \
  --name "HomeBox Worker" \
  --interval 15s

# 单次心跳与巡检测试模式（便于 cron / CI 集成）
yunshu agent worker --hub https://sync.example.com --node-id nod_homebox --once --json
```

主人可通过以下命令远程查看节点、审批单、例程、访客通行证与安全总闸：

```bash
yunshu agent nodes
yunshu agent approvals list
yunshu agent approvals approve apr_xxx
yunshu agent routines list
yunshu agent guest-pass create --label "季度审计" --ttl 24h --max-uses 10 --redact-merchants
yunshu agent security status
yunshu agent security freeze --reason "发现异常访问"
```

---

## 5. Docker Compose 部署

```bash
# 首次初始化（通过密码文件传入保险库密码）
echo "your-strong-passphrase" > ./vault.pass
docker compose -f deploy/docker-compose.yml run --rm \
  -v "$PWD/vault.pass:/run/vault.pass:ro" \
  yunshud init --data-dir /data --password-file /run/vault.pass --public-url https://sync.example.com
rm ./vault.pass

# 后台运行
docker compose -f deploy/docker-compose.yml up -d
```

---

## 6. Systemd 与反向代理配置（Caddy & Nginx）

将 `deploy/yunshud.service` 复制到 `/etc/systemd/system/yunshud.service` 后启动：

```bash
sudo useradd --system --home /var/lib/yunshu --create-home yunshu
sudo systemctl enable --now yunshud
```

### 6.1 Caddy 反向代理（推荐 — 自动 HTTPS + SSE 零缓冲 + WebAuthn Origin 透传）

```caddyfile
sync.example.com {
    reverse_proxy 127.0.0.1:8787 {
        # 关闭响应缓冲，确保 /v1/sync/events、/api/events、/v1/mcp SSE 与长轮询实时推送
        flush_interval -1
        header_up Host {host}
        header_up X-Real-IP {remote_host}
        header_up X-Forwarded-Proto {scheme}
        header_up X-Forwarded-Host {host}
    }
}
```

### 6.2 Nginx 反向代理（HTTPS + WebAuthn RP ID / Origin + SSE 禁用缓冲）

```nginx
server {
    listen 443 ssl http2;
    server_name sync.example.com;

    ssl_certificate     /etc/letsencrypt/live/sync.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/sync.example.com/privkey.pem;

    # 允许上传最高 16 MiB E2EE 附件密文块
    client_max_body_size 20m;

    # 保持真实 Host / Origin / 协议头，确保 Passkey WebAuthn rpId 与 SameSite=Lax Cookie 校验通过
    proxy_set_header Host              $host;
    proxy_set_header X-Real-IP         $remote_addr;
    proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-Host  $host;

    # SSE 长连接与异步审批/例程长轮询专用路由（禁用代理缓冲与超时切断）
    location ~ ^/(v1/sync/events|api/events|v1/mcp|v1/approvals/|v1/routines/poll|v1/auth/device-login/) {
        proxy_pass http://127.0.0.1:8787;
        proxy_http_version 1.1;
        proxy_set_header Connection "";
        proxy_buffering off;
        proxy_cache off;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
        add_header X-Accel-Buffering no;
    }

    location / {
        proxy_pass http://127.0.0.1:8787;
        proxy_http_version 1.1;
    }
}
```

> **WebAuthn / Origin 清单**：
> - `yunshud` 的 `--public-url` 须与浏览器实际访问的 HTTPS 域名完全一致（例如 `https://sync.example.com`，RP ID 自动推导为 `sync.example.com`）。
> - 若前端独立托管于其他域，务必通过 `--allowed-origins` 显式列出精确来源（禁止通配符 `*` 搭配凭据）。

---

## 7. 环境变量一览

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `YUNSHU_DATA_DIR` | `./yunshu-hub-data` | `hub.db`、`agent-vault/` 与 `blobs/` 数据目录 |
| `YUNSHU_LISTEN` | `:8787` | HTTP/HTTPS 监听地址 |
| `YUNSHU_PUBLIC_URL` | 空 | 对外公告的 HTTPS 中枢地址（写入 `yunshu-sync://v2` 并用于 WebAuthn RP ID） |
| `YUNSHU_PASSWORD_FILE` | 空 | 密码文件路径（用于非交互初始化或自动启动） |
| `YUNSHU_ENABLE_WEB` | `false` | 是否开启受认证的 Web/PWA RPC 网关 |
| `YUNSHU_LEDGER_DB` | 空 | 可选：宿主 SQLite 账本路径（开启 Web 网关、`/v1/mcp`、`/v1/cli/exec`、审批与例程） |
| `YUNSHU_WEB_DIST` | `./web/dist` | `YUNSHU_ENABLE_WEB=true` 时的前端静态资源目录 |
| `YUNSHU_TLS_SELF_SIGNED` | `false` | 是否自动签发 ECDSA P-256 自签名证书（局域网/Tailscale 可搭配 `--cert-fp` 固定指纹） |
| `YUNSHU_ALLOWED_ORIGINS` | 空 | 可选：逗号分隔的显式 CORS 允许来源白名单（如 `https://sync.example.com`） |
| `YUNSHU_ALLOW_LEGACY_PLAINTEXT_LOGIN` | `false` | 是否临时允许旧版明文 `password` 配对请求（默认 `false` 强制零明文登录） |
| `YUNSHU_HUB_URL` | 空 | CLI 全局默认远程中枢地址（优先级低于 `--hub`） |
| `YUNSHU_CONTEXT` | 空 | CLI 全局默认上下文名称（优先级低于 `--context`；设为 `local` 强制本地模式） |
| `YUNSHU_CONTEXT_FILE` | `<UserConfigDir>/Yunshu/contexts.json` | CLI 上下文元数据存储路径（`0600`，仅存非敏感元数据） |
| `YUNSHU_CLI_TOKEN` / `YUNSHU_AGENT_KEY` | 空 | 远程 CLI 或 `yunshu agent worker` 使用的 Agent 密钥（`ys_cli_*` / `ys_agt_*`） |
| `YUNSHU_MCP_TOKEN` | 空 | MCP 客户端配置引用的环境变量名（`ys_mcp_*` / `ys_agt_*`） |
