# Q-Email 个人私有服务端部署指南（安全加固版）

`q-email-server` 专为**个人自托管**设计：**无任何注册功能**，由服务端 7×24h 维护 IMAP IDLE 推送、历史同步与发信队列，浏览器（PWA）、Windows 客户端与 Android App 均通过 HTTPS + JWT 接入，实现多端数据完全同步。

## 1. 安全机制总览

- **无注册入口**：仅允许环境变量配置的唯一管理员账号登录。
- **密码与 2FA**：支持 `Argon2id` 密码哈希校验 + 可选 `RFC 6238` 6 位 TOTP 两步验证（兼容 Google Authenticator / 1Password）。
- **防爆破限流**：同一 IP 在 5 分钟内连续失败 5 次自动锁定 15 分钟（返回 `429`）。
- **邮箱凭据零明文**：所有接入邮箱的密码、授权码与 OAuth2 Token 均经 `AES-256-GCM`（随机 96-bit Nonce）加密存储，密钥仅存于服务端环境变量 `Q_EMAIL_MASTER_KEY`，且 `/api/v1/prefs/cred:*` 命名空间被中间件强制禁止访问。
- **容器最小权限**：非 root 用户运行、`read_only: true` 只读根文件系统、`no-new-privileges:true`、默认仅监听 `127.0.0.1:8787`。

---

## 2. 一键初始化与上线

在 Linux 服务器克隆代码后，直接运行安全初始化脚本（自动生成 `Q_EMAIL_MASTER_KEY`、`Argon2id` 哈希与可选 2FA 密钥，并以 `0600` 权限写入 `.env`）：

```bash
chmod +x scripts/init-server.sh
./scripts/init-server.sh
```

随后按你的服务器网络条件，**任选一种 HTTPS 方案启动**：

### 方案 A：Caddy 自动 HTTPS（推荐，适合有公网 IP 的 VPS）

确保域名 A/AAAA 记录已指向服务器且放行 `80/443` 端口后执行：

```bash
docker compose -f docker-compose.yml -f deploy/docker-compose.caddy.yml up -d
```

- 自动申请并续期 Let's Encrypt TLS 证书，内置 HSTS、`X-Frame-Options: DENY`、WebSocket 代理与 50MB 附件上限（配置见 `deploy/Caddyfile`）。

### 方案 B：Cloudflare Tunnel 零公网端口（适合无公网 IP / 家庭 NAS / 最高隐蔽性）

1. 在 Cloudflare Zero Trust -> **Networks -> Tunnels** 创建隧道，添加公网域名指向 `http://q-email-server:8787`。
2. 将 Tunnel Token 写入 `.env` 的 `CLOUDFLARED_TOKEN`。
3. 执行启动（服务器无需开放任何 80/443 入站端口）：

```bash
docker compose -f docker-compose.yml -f deploy/docker-compose.cloudflared.yml up -d
```

### 方案 C：宿主机已有 Nginx

1. 启动后端容器（仅监听 `127.0.0.1:8787`）：

```bash
docker compose up -d
```

2. 参考 `deploy/nginx.conf` 配置站点（已包含 TLS 1.2/1.3、安全头、50MB 附件上传及 `/api/v1/ws` WebSocket 升级头）。

---

## 3. 多端接入方式

- **浏览器 Web / 手机 PWA**：直接访问 `https://mail.your-domain.com`，自动弹出管理员登录框（无注册按钮），输入用户名、密码与 2FA 即可使用；手机浏览器可点「安装应用 / 添加到主屏幕」获得全屏独立图标。
- **Windows 客户端**：点击顶部栏 **「服务器」** 按钮，填入 `https://mail.your-domain.com` 并登录，即可与浏览器实时共享全部邮箱、邮件与草稿。
- **Android 原生 App**：详见 `docs/ANDROID_BUILD.md`，编译安装 APK 后点击底部栏 **「连接」** 接入同一私有地址。

---

## 4. 备份与升级

- **核心备份文件**：定期离线加密备份 `./server-data/q-email.db` 与 `.env`（尤其是 `Q_EMAIL_MASTER_KEY`，丢失后无法解密已入库的邮箱授权码）。
- **版本升级**：

```bash
git pull origin dev
docker compose build q-email-server
docker compose -f docker-compose.yml -f deploy/docker-compose.caddy.yml up -d
```
