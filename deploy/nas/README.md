# Q-Email NAS 部署（fnOS / 192.168.1.71）

`scripts/deploy-fnos.sh` 实现「本机构建、NAS 只负责运行」的一键部署：Windows 上直接运行脚本，
本机 Docker 构建镜像（前端 + 后端打进同一镜像），推送到飞牛 NAS 后 `docker load` 并重建容器，
最后由 NAS 上的 nginx 容器（host 网络，8888 端口）反代并提供 HTTPS。

## 目录结构（NAS）

```text
/vol2/1000/docker/q-email/
├── docker-compose.yml       # 服务端容器（image tag 由部署脚本回填）
├── .env                     # 主密钥 / 管理员 Argon2id 哈希 / TOTP（不入库，0600）
├── tars/                    # 镜像部署包（--load 回滚用）
└── data/                    # SQLite 数据库（q-email.db）；data/backups/ 为每次更新的在线快照
```

nginx vhost 由脚本以 `# >>> q-email vhost >>>` 标记块注入
`/vol2/1000/docker/nginx/conf/nginx.conf`，重复部署幂等替换；`nginx -t` 失败自动恢复备份。

## 访问地址

- 外网 / 内网入口：`https://mail.678120.cn:8888`（通配符证书 `*.678120.cn` 已覆盖）
- 容器只监听 NAS 回环 `127.0.0.1:8787`，不直接对外暴露
- 局域网访问依赖旁路由 AdGuard Home / dnsmasq 的域名分流：若刚新增 `mail.678120.cn`，
  需在 AdGuard Home 添加一条重写 `mail.678120.cn -> 192.168.1.71`（或直接用内网 DNS 分流），
  否则局域网设备会解析到公网 IP 并踩光猫 NAT 回环故障

## 一次性前置

1. 本机 Docker Desktop 已启动（Windows 直接用 Git Bash 运行脚本）；
2. SSH 免密到 NAS：脚本用 `BatchMode=yes`，无免密会在预检失败（`ssh fnos true` 应免密成功）；
3. NAS 侧有运行中的 `nginx` 容器（host 网络、监听 8888）。

## 使用

```bash
# 预检（只读，不改任何东西）
./scripts/deploy-fnos.sh --check

# 一键部署（首次会自动提示输入管理员用户名/主密码，并询问是否开启 TOTP）
./scripts/deploy-fnos.sh

# 仅备份 NAS 上的 SQLite 到 data/backups/
./scripts/deploy-fnos.sh --db-backup-only

# 从既有镜像 tar 回滚
./scripts/deploy-fnos.sh --load .runtime-data/fnos-tars/q-email-server_<旧tag>.tar.gz
```

可选环境变量见 `./scripts/deploy-fnos.sh --help`（如 `FNOS_SSH`、`REMOTE_DIR`、`Q_EMAIL_DOMAIN`、
`BASE_MIRROR`、`KEEP` / `KEEP_TAR` / `KEEP_DB`）。

## 首次部署说明

- 远端没有 `.env` 时，脚本在镜像构建完成后提示输入管理员主密码，本地用同一镜像的
  `--hash-password` 生成 Argon2id 哈希，并随机生成 `Q_EMAIL_MASTER_KEY` 与可选 TOTP 密钥，
  组装 `.env` 上传到 NAS（权限 0600）。
- **请务必离线备份 NAS 的 `.env`**：`Q_EMAIL_MASTER_KEY` 丢失后无法解密已入库的邮箱授权码/密码。
- 登录时用户名即 `Q_EMAIL_ADMIN_USER`（默认 `admin`），若开启 TOTP，请在 Authenticator 中导入脚本输出的密钥。

## 备份与回滚

- 每次部署前自动用 NAS 宿主 `python3` 对 `data/q-email.db` 做 `VACUUM INTO` 在线快照（WAL 安全），
  落在 `data/backups/q-email-<时间戳>.db`，默认保留最近 10 份（`KEEP_DB`）。
- 镜像按时间戳 tag 保留最近 2 份（`KEEP`），部署 tar 包在 NAS `tars/` 与本机 `.runtime-data/fnos-tars/`
  各保留最近 3 份（`KEEP_TAR`）。
