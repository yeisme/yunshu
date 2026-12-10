# 云枢 (`yunshud`) 私有同步中枢部署指南

`yunshud` 是云枢 v2 的零注册个人同步服务端，默认以**零知识 E2EE 盲中继模式**（`--enable-web=false`）运行：服务端仅存储经过客户端 AES-256-GCM 加密的变更信封与附件密文块，不保存用户明文账本、注册账号或加密主密钥（KEK）。

## 1. 快速初始化与启动

```bash
# 构建静态二进制（纯 Go，无需 CGO）
cd server && CGO_ENABLED=0 go build -o yunshud ./cmd/yunshud

# 1. 初始化个人保险库（会生成并打印 yunshu-sync://v2 配对链接与终端二维码）
./yunshud init --data-dir ./yunshu-data --public-url https://sync.example.com

# 2. 启动同步服务（默认端口 :8787，默认关闭 Web 网关）
./yunshud serve --data-dir ./yunshu-data --public-url https://sync.example.com --print-qr
```

### 常用子命令
- `yunshud qr --data-dir ./yunshu-data`：重新打印配对 URI 与终端二维码。
- `yunshud devices list --data-dir ./yunshu-data`：查看已配对设备。
- `yunshud devices revoke --data-dir ./yunshu-data <device_id>`：立即吊销设备并踢出其会话。
- `yunshud passwd --data-dir ./yunshu-data`：轮换访问密码并立即吊销所有活跃会话。

## 2. Docker Compose 部署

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

## 3. Systemd + Caddy 反向代理（推荐）

将 `deploy/yunshud.service` 复制到 `/etc/systemd/system/yunshud.service` 后启动：

```bash
sudo useradd --system --home /var/lib/yunshu --create-home yunshu
sudo systemctl enable --now yunshud
```

Caddy 示例配置（确保不缓冲 SSE 长连接）：

```caddyfile
sync.example.com {
    reverse_proxy 127.0.0.1:8787 {
        flush_interval -1
    }
}
```

## 4. 环境变量一览

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `YUNSHU_DATA_DIR` | `./yunshu-hub-data` | `hub.db` 与 `blobs/` 数据目录 |
| `YUNSHU_LISTEN` | `:8787` | 监听地址 |
| `YUNSHU_PUBLIC_URL` | 空 | 对外公告的配对地址（写入 `yunshu-sync://v2`） |
| `YUNSHU_PASSWORD_FILE` | 空 | 密码文件路径（用于非交互初始化或自动启动） |
| `YUNSHU_ENABLE_WEB` | `false` | 是否开启受认证的 Web/PWA RPC 网关 |
| `YUNSHU_LEDGER_DB` | 空 | 可选：宿主 SQLite 账本路径（用于 Web 网关与 Shortcuts Quick Capture） |
| `YUNSHU_WEB_DIST` | `./web/dist` | `YUNSHU_ENABLE_WEB=true` 时的前端静态资源目录 |
| `YUNSHU_TLS_SELF_SIGNED` | `false` | 是否自动签发 ECDSA P-256 自签名证书 |
