#!/usr/bin/env bash
set -euo pipefail

# Q-Email 个人私有服务端一键安全初始化脚本
# 自动生成 Q_EMAIL_MASTER_KEY、Argon2id 密码哈希与可选 2FA TOTP 密钥，并以 0600 权限写入 .env

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

if ! command -v docker >/dev/null 2>&1; then
  echo "错误：未检测到 docker，请先安装 Docker Engine 与 Docker Compose 插件。" >&2
  exit 1
fi

if ! command -v openssl >/dev/null 2>&1; then
  echo "错误：未检测到 openssl，请先安装 openssl。" >&2
  exit 1
fi

if [[ -f ".env" ]]; then
  read -r -p "检测到当前目录已存在 .env，是否覆盖？(y/N): " OVERWRITE
  if [[ ! "$OVERWRITE" =~ ^[Yy]$ ]]; then
    echo "已取消初始化。"
    exit 0
  fi
fi

echo "=== Q-Email 个人私有服务端安全初始化（无注册模式）==="
read -r -p "请输入公网域名（如 mail.example.com，留空默认 localhost）: " DOMAIN
DOMAIN="${DOMAIN:-localhost}"

read -r -p "请输入管理员用户名（默认 admin）: " ADMIN_USER
ADMIN_USER="${ADMIN_USER:-admin}"

while true; do
  read -r -s -p "请输入高强度管理员主密码（至少 10 位）: " ADMIN_PASS
  echo
  if [[ ${#ADMIN_PASS} -lt 10 ]]; then
    echo "密码长度不足 10 位，请重新输入。"
    continue
  fi
  read -r -s -p "请再次确认主密码: " ADMIN_PASS_2
  echo
  if [[ "$ADMIN_PASS" != "$ADMIN_PASS_2" ]]; then
    echo "两次输入不一致，请重试。"
    continue
  fi
  break
done

read -r -p "是否开启 6 位动态两步验证 TOTP 2FA？（推荐，Y/n）: " ENABLE_TOTP
ENABLE_TOTP="${ENABLE_TOTP:-Y}"
TOTP_SECRET=""
if [[ "$ENABLE_TOTP" =~ ^[Yy]$ ]]; then
  # 生成 20 字节随机密钥并编码为 RFC 4648 Base32（不含填充）
  TOTP_SECRET="$(python3 -c 'import os, base64; print(base64.b32encode(os.urandom(20)).decode().rstrip("="))' 2>/dev/null || openssl rand -hex 16 | tr 'a-f0-9' 'A-Z2-7')"
fi

MASTER_KEY="$(openssl rand -hex 32)"

echo "正在构建 q-email-server 镜像并生成 Argon2id 密码哈希..."
docker compose build q-email-server
RAW_HASH="$(docker compose run --rm --entrypoint /usr/local/bin/q-email-server q-email-server --hash-password "$ADMIN_PASS" | tr -d '\r\n')"
# docker compose 读取 .env 时需将 $ 转义为 $$
ESCAPED_HASH="${RAW_HASH//\$/\$\$}"

CORS_ORIGINS="http://tauri.localhost,tauri://localhost"
if [[ "$DOMAIN" != "localhost" ]]; then
  CORS_ORIGINS="https://${DOMAIN},${CORS_ORIGINS}"
fi

umask 077
cat > .env <<EOF
# 由 scripts/init-server.sh 自动生成（权限 0600，请勿提交到 Git）
Q_EMAIL_DOMAIN=${DOMAIN}
Q_EMAIL_ADMIN_USER=${ADMIN_USER}
Q_EMAIL_ADMIN_PASSWORD_HASH=${ESCAPED_HASH}
Q_EMAIL_TOTP_SECRET=${TOTP_SECRET}
Q_EMAIL_MASTER_KEY=${MASTER_KEY}
Q_EMAIL_TOKEN_TTL_HOURS=168
Q_EMAIL_POLL_SECS=300
Q_EMAIL_CORS_ORIGINS=${CORS_ORIGINS}
# 若使用 Cloudflare Tunnel，请在此填入 Tunnel Token：
CLOUDFLARED_TOKEN=
EOF
chmod 600 .env

echo ""
echo "============================================================"
echo "初始化完成！.env 已写入并设置权限为 600。"
echo "请务必妥善离线备份 .env 中的 Q_EMAIL_MASTER_KEY（丢失后无法解密已存邮箱凭据）。"
if [[ -n "$TOTP_SECRET" ]]; then
  echo ""
  echo "已开启 2FA 两步验证，请在 Authenticator App 中手动添加以下密钥："
  echo "  TOTP Secret: ${TOTP_SECRET}"
  echo "  OTPAuth URI: otpauth://totp/Q-Email:${ADMIN_USER}?secret=${TOTP_SECRET}&issuer=Q-Email"
fi
echo ""
echo "下一步（任选一种 HTTPS 暴露方案启动）："
echo "  1) Caddy 自动 HTTPS（需 80/443 端口已解析域名 ${DOMAIN}）："
echo "     docker compose -f docker-compose.yml -f deploy/docker-compose.caddy.yml up -d"
echo "  2) Cloudflare Tunnel 零公网端口（填入 CLOUDFLARED_TOKEN 后）："
echo "     docker compose -f docker-compose.yml -f deploy/docker-compose.cloudflared.yml up -d"
echo "  3) 自有 Nginx（参考 deploy/nginx.conf）："
echo "     docker compose up -d"
echo "============================================================"
