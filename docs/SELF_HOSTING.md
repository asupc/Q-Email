# Q-Email 个人私有服务端部署指南（安全加固版）

`q-email-server` 专为**个人自托管**设计：**无任何注册功能**，由服务端 7×24h 维护 IMAP IDLE 推送、历史同步与发信队列，浏览器、Windows 客户端与后续 Android App 通过 HTTPS + JWT 接入，实现多端数据完全同步。

## 1. 安全机制总览

- **无注册入口**：仅允许环境变量配置的唯一管理员账号登录。
- **密码与 2FA**：支持 `Argon2id` 密码哈希校验 + 可选 `RFC 6238` 6 位 TOTP 两步验证（兼容 Google Authenticator / 1Password）。
- **防爆破限流**：同一 IP 在 5 分钟内连续失败 5 次自动锁定 15 分钟（返回 `429`）。
- **邮箱凭据零明文**：所有接入邮箱的密码、授权码与 OAuth2 Token 均经 `AES-256-GCM`（随机 96-bit Nonce）加密存储，密钥仅存于服务端环境变量 `Q_EMAIL_MASTER_KEY`，且 `/api/v1/prefs/cred:*` 命名空间被中间件强制禁止访问。
- **容器最小权限**：非 root 用户运行、`read_only: true` 只读根文件系统、`no-new-privileges:true`、默认仅监听 `127.0.0.1:8787`。

## 2. 一键部署步骤（Docker Compose + Caddy HTTPS）

```bash
# 1. 复制环境变量模板
cp .env.example .env

# 2. 生成 64 位随机主密钥并填入 .env 的 Q_EMAIL_MASTER_KEY
openssl rand -hex 32

# 3. 构建镜像并生成管理员密码的 Argon2id 哈希
docker compose build
docker compose run --rm --entrypoint /usr/local/bin/q-email-server q-email-server --hash-password "你的高强度密码"
# 将输出的 $argon2id$... 填入 .env 的 Q_EMAIL_ADMIN_PASSWORD_HASH（docker compose .env 中需把 $ 写为 $$）

# 4. 启动服务
docker compose up -d
```

### 配置 HTTPS 反向代理（Caddy 示例）

切勿在公网明文使用 HTTP，推荐使用 Caddy 自动申请 Let's Encrypt 证书：

```caddyfile
mail.your-domain.com {
    reverse_proxy 127.0.0.1:8787
}
```

## 3. 多端接入方式

- **浏览器 Web**：直接访问 `https://mail.your-domain.com`，自动弹出管理员登录框（无注册按钮），输入用户名、密码（及可选 TOTP）即可使用。
- **Windows 客户端**：点击顶部栏 **「服务器」** 按钮，填入 `https://mail.your-domain.com` 并登录，即可与浏览器实时共享全部邮箱、邮件与草稿。
- **Android App（后续阶段）**：同一套前端已通过 `RemoteApiAdapter` 与服务端解耦，后续运行 `npx tauri android init` 打包即可直连此服务端。
