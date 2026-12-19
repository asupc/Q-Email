#!/usr/bin/env bash
# Q-Email 飞牛 NAS 一键部署：本机构建服务端镜像（内含前端）→ 备份 SQLite → 推送飞牛 →
# docker load → compose 回填重建 → 健康检查 → nginx vhost 注入与重载 → 清理旧镜像/旧包。
# 参照 yunshu-notes/scripts/deploy-fnos.sh 的「本机构建、飞牛只负责运行」口径：
#   - 本机 docker build 全量工作区（未提交改动一并构建进镜像，部署即所见）；
#   - 镜像以时间戳 tag 推送，远端 compose 的 image 行由本脚本回填（以仓库 deploy/nas/docker-compose.yml 为权威）；
#   - 更新前自动对 SQLite 做在线快照（VACUUM INTO，WAL 安全），备份落在 data/backups/；
#   - 首次部署（远端无 .env）自动引导生成 .env（主密钥、Argon2id 密码哈希、可选 TOTP）并写入 0600；
#   - nginx vhost 以标记块注入（幂等可重入），nginx -t 失败自动恢复备份。
#
# 一次性前置：
#   1) 本机 Docker Desktop 已启动（Windows 直接跑本脚本即可）；
#   2) SSH 免密：ssh-copy-id fnos（脚本用 BatchMode 非交互，无免密会在预检失败）；
#   3) 飞牛侧运行中的 nginx 容器（host 网络，监听 8888）与 /vol2/1000/docker 目录。
#
# 回滚：
#   ./scripts/deploy-fnos.sh --load <TARDIR>/q-email-server_<旧tag>.tar.gz
#   库结构/数据不回退；需要回退数据时从 data/backups/q-email-<时间戳>.db 手工恢复。
set -euo pipefail

# Windows（Git Bash / MSYS）兜底：从 CMD / PowerShell 直接调 bash 时，继承的 Windows PATH
# 有时没被转换成 POSIX 形式，dirname / sed / docker 会一律 "command not found"。
case "${OSTYPE:-}" in
  msys*|cygwin*|mingw*)
    PATH="/usr/local/bin:/usr/bin:/bin:$PATH"
    for _d in "/c/Program Files/Docker/Docker/resources/bin" \
              "${HOME:-/c/Users}/AppData/Local/Programs/DockerDesktop/resources/bin"; do
      [ -d "$_d" ] && PATH="$PATH:$_d"
    done
    export PATH
    unset _d ;;
esac

APP=q-email-server                         # 服务端镜像名 = compose service 名 = 容器名
KEEP=${KEEP:-2}                            # 清理后保留的镜像 tag 数（本机与飞牛各自执行）
KEEP_TAR=${KEEP_TAR:-3}                    # 清理后保留的部署包数（本机与飞牛各自执行）
KEEP_DB=${KEEP_DB:-10}                     # 飞牛侧保留的 SQLite 快照数
FNOS_SSH=${FNOS_SSH:-fnos}                 # 飞牛 NAS SSH 目标（~/.ssh/config 别名）
REMOTE_DIR=${REMOTE_DIR:-/vol2/1000/docker/q-email}
REMOTE_COMPOSE_FILE="$REMOTE_DIR/docker-compose.yml"
REMOTE_ENV_FILE="$REMOTE_DIR/.env"
REMOTE_DATA_DIR="$REMOTE_DIR/data"
REMOTE_TARDIR=${REMOTE_TARDIR:-$REMOTE_DIR/tars}
NGINX_CONF=${NGINX_CONF:-/vol2/1000/docker/nginx/conf/nginx.conf}
NGINX_CONTAINER=${NGINX_CONTAINER:-nginx}
# 站点域名：默认 mail.678120.cn（*.678120.cn 证书已覆盖）；换域名时用 Q_EMAIL_DOMAIN= 覆盖
PUBLIC_DOMAIN=${Q_EMAIL_DOMAIN:-mail.678120.cn}
PUBLIC_URL=${PUBLIC_URL:-https://${PUBLIC_DOMAIN}:8888}
REMOTE_HEALTH_URL=${REMOTE_HEALTH_URL:-http://127.0.0.1:8787/api/v1/health}
# 基础镜像走镜像站（直连 Docker Hub 在国内常常拉不动）；置空 BASE_MIRROR= 直连官方源
BASE_MIRROR=${BASE_MIRROR-swr.cn-north-4.myhuaweicloud.com/ddn-k8s}
NODE_IMAGE=${NODE_IMAGE:-node:20-bookworm-slim}
RUST_IMAGE=${RUST_IMAGE:-rust:1.89-bookworm}
RUNTIME_IMAGE=${RUNTIME_IMAGE:-debian:bookworm-slim}

cd "$(dirname "$0")/.."
TARDIR=${TARDIR:-$PWD/.runtime-data/fnos-tars}

# SSH 统一封装：BatchMode 禁交互（无免密立即失败）；accept-new 首连自动收录主机指纹。
SSH_OPTS=(-o BatchMode=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=10)
rsh() { ssh "${SSH_OPTS[@]}" "$FNOS_SSH" "$@"; }

die() { echo "!! $*" >&2; exit 1; }

usage() {
  cat <<EOF
用法（在仓库根执行）：
  $0                      # 完整部署：备份库 → 构建镜像 → 推送 → 重建 → 健康检查 → nginx 配置 → 清理
  $0 --check              # 只做预检并打印飞牛侧当前状态，不做任何变更
  $0 --db-backup-only     # 只对 NAS 上的 SQLite 做一次在线快照（备份到 data/backups/）
  $0 --load <tar包>       # 从既有镜像 tar 部署（回滚 / 免构建），不清理镜像与部署包
环境变量：
  FNOS_SSH=user@host       # 飞牛 SSH 目标（默认 $FNOS_SSH）
  REMOTE_DIR=/path         # NAS 部署目录（默认 $REMOTE_DIR）
  TARDIR=/path             # 本机部署包目录（默认 $TARDIR）
  REMOTE_TARDIR=/path      # 飞牛部署包目录（默认 $REMOTE_TARDIR）
  NGINX_CONF=/path         # nginx 主配置（默认 $NGINX_CONF）
  Q_EMAIL_DOMAIN=host      # 站点域名（默认 $PUBLIC_DOMAIN）
  BASE_MIRROR=host/path    # 基础镜像镜像站（默认 $BASE_MIRROR；置空直连官方源）
  NODE_IMAGE / RUST_IMAGE / RUNTIME_IMAGE  # 构建用基础镜像
  HEALTH_CHECK_RETRIES=20  # 健康检查轮数（每轮 3s）
  KEEP / KEEP_TAR / KEEP_DB  # 保留镜像数 / 部署包数 / SQLite 快照数（默认 $KEEP / $KEEP_TAR / $KEEP_DB）
EOF
}

# 读镜像 tar 包里声明的镜像名（docker load 输出走 stderr，stdout 只回传镜像名）
load_and_verify() {
  rsh bash -s -- "$1" "$APP" "${2:-}" <<'EOF'
set -e
if [ -n "${3:-}" ] && [ -f "$3" ]; then
  want=$(tr -d ' \r\n' < "$3")
  got=$(sha256sum "$1" | cut -d' ' -f1)
  [ "$want" = "$got" ] || { echo "!! sha256 校验失败（传输中断/远端磁盘写满）" >&2; exit 1; }
  echo "    sha256 校验通过" >&2
else
  echo "    没有 .sha256 指纹文件，跳过完整性校验" >&2
fi
out=$(docker load -i "$1")
echo "$out" >&2
img=$(echo "$out" | sed -n 's/^Loaded image: //p' | tail -n1)
[ -n "$img" ] || { echo "!! tar 包内未解析出镜像名（是否为本脚本导出的包？）" >&2; exit 1; }
case "$img" in
  "$2":*) ;;
  *) echo "!! tar 包里是 $img，不是 $2 镜像，拒绝部署" >&2; exit 1;;
esac
echo "$img"
EOF
}

# 用仓库里的 compose 模板覆盖远端，回填本次镜像 tag，再重建容器；
# 顺带核对容器实际跑的是不是目标镜像。
deploy_via_compose() {
  local img=$1
  echo "    上传 compose 模板并回填 image=$img"
  scp "${SSH_OPTS[@]}" deploy/nas/docker-compose.yml "$FNOS_SSH:$REMOTE_COMPOSE_FILE"
  rsh bash -s -- "$REMOTE_COMPOSE_FILE" "$APP" "$img" <<'EOF'
set -eu
compose=$1 app=$2 img=$3
awk -v img="$img" '
  { sub(/\r$/, "") }
  /^  [A-Za-z0-9_.-]+:[[:space:]]*$/ { svc=$1; sub(/:$/, "", svc) }
  svc=="q-email-server" && /^[[:space:]]*image:/ { sub(/image:.*/, "image: \"" img "\"") }
  { print }
' "$compose" > "$compose.tmp" && mv "$compose.tmp" "$compose"
grep -q "^[[:space:]]*image: \"$img\"" "$compose" || { echo "!! compose image 行回填失败，请检查 $compose" >&2; exit 1; }
cd "$(dirname "$compose")"
docker compose -f "$compose" up -d --remove-orphans
running=$(docker inspect "$app" --format '{{.Config.Image}}')
[ "$running" = "$img" ] || { echo "!! 容器实际镜像 $running 与预期 $img 不一致" >&2; exit 1; }
EOF
}

# 健康检查：轮询宿主回环 8787（compose 只把端口绑到 127.0.0.1，SSH 就在宿主上）。
health_check() {
  rsh bash -s -- "$APP" "$REMOTE_HEALTH_URL" "${HEALTH_CHECK_RETRIES:-20}" <<'EOF'
set -u
app=$1 url=$2 retries=${3:-20} resp=""
for _ in $(seq 1 "$retries"); do
  sleep 3
  resp=$(curl -fsS --max-time 5 "$url" 2>/dev/null || true)
  case "$resp" in *'"status":"ok"'*) break;; esac
done
docker ps -a --filter "name=^/$app\$" --format 'table {{.Names}}\t{{.Image}}\t{{.Status}}' || true
docker logs "$app" --tail 30 2>&1 || true
case "$resp" in
  *'"status":"ok"'*) echo "    健康检查通过：$url" ;;
  *) echo "!! 健康检查失败（$url 返回：${resp:-无响应}），请先查上方日志" >&2; exit 1 ;;
esac
EOF
}

# 更新前备份 SQLite：容器内无 python3/sqlite3（纯 debian-slim 运行时），改在 NAS 宿主用
# 系统自带 python3 的 sqlite3 模块做在线快照（VACUUM INTO，WAL 内容一并落盘）。
# 数据目录属 SSH 用户（容器以同 uid 运行），宿主侧直连无需 sudo。
backup_db() {
  local stamp; stamp=$(date +%Y%m%d-%H%M%S)
  echo "    落盘 data/backups/q-email-$stamp.db"
  rsh bash -s -- "$APP" "$REMOTE_DATA_DIR" "$KEEP_DB" "$stamp" <<'EOF'
set -eu
app=$1 data=$2 keep=$3 stamp=$4
if [ "$(docker inspect -f '{{.State.Running}}' "$app" 2>/dev/null || echo false)" != "true" ]; then
  echo "    容器未运行，跳过库备份（启动前无并发写入）" >&2
  exit 0
fi
db="$data/q-email.db"
[ -f "$db" ] || { echo "    尚未生成 $db，跳过库备份" >&2; exit 0; }
name="q-email-$stamp.db"
mkdir -p "$data/backups"
rm -f "$data/backups/$name.tmp"
python3 - "$db" "$data/backups/$name.tmp" <<'PY'
import sqlite3, sys
src, dest = sys.argv[1], sys.argv[2]
conn = sqlite3.connect(src)
conn.execute("VACUUM INTO ?", (dest,))
conn.close()
PY
mv "$data/backups/$name.tmp" "$data/backups/$name"
ls -1t "$data"/backups/q-email-*.db | tail -n +$((keep + 1)) | xargs -r rm -f
du -h "$data/backups/$name"
EOF
}

# 注入 nginx vhost：标记块注入 http{} 末尾（幂等，重复部署替换旧块），重启 nginx 容器并 nginx -t，
# 失败自动恢复备份并再重启。
install_nginx_vhost() {
  local domain=$1
  scp "${SSH_OPTS[@]}" deploy/nas/nginx-q-email.conf "$FNOS_SSH:/tmp/q-email.nginx.conf"
  rsh bash -s -- "$NGINX_CONF" "$NGINX_CONTAINER" "$domain" <<'EOF'
set -eu
conf=$1 nginx=$2 domain=$3
begin="# >>> q-email vhost >>>"
end="# <<< q-email vhost <<<"
frag=/tmp/q-email.nginx.conf
sed -i "s/__QEMAIL_DOMAIN__/$domain/g" "$frag"
# 若已有同名 vhost 且不是本脚本管理（无标记块），拒绝覆盖，避免误改用户既有配置
if grep -q "server_name[[:space:]]*$domain" "$conf" && ! grep -q "$begin" "$conf"; then
  echo "!! $conf 已存在 server_name $domain 的 vhost 且不是本脚本管理，拒绝覆盖" >&2
  exit 1
fi
tmp="$conf.qemail-tmp"
# 1) 移除旧标记块；2) 在最后一个顶层 } 之前插入新块
awk -v b="$begin" -v e="$end" '
  $0==b { skip=1; next }
  $0==e { skip=0; next }
  !skip { print }
' "$conf" > "$tmp"
awk -v fragfile="$frag" -v b="$begin" -v e="$end" '
  { lines[NR]=$0 }
  END {
    last=0
    for (i=NR; i>=1; i--) if (lines[i] ~ /^}[[:space:]]*$/) { last=i; break }
    if (last==0) { print "!! nginx.conf 末尾未找到 http 块结束的 }" > "/dev/stderr"; exit 1 }
    for (i=1; i<last; i++) print lines[i]
    print b
    while ((getline l < fragfile) > 0) print l
    close(fragfile)
    print e
    for (i=last; i<=NR; i++) print lines[i]
  }
' "$tmp" > "$conf.new"
cp -p "$conf" "$conf.qemail-bak"
mv "$conf.new" "$conf"
rm -f "$tmp"
# 单文件 bind mount 经 CIFS/宿主改动后容器内可能看不到新 inode：必须重启容器（reload 无效），
# 重启后再在容器内 nginx -t 校验，失败恢复备份并再次重启。
docker restart "$nginx" >/dev/null || true
sleep 2
if [ "$(docker inspect -f '{{.State.Running}}' "$nginx" 2>/dev/null || echo false)" != "true" ]; then
  echo "!! nginx 重启后未保持运行，配置可能非法，已恢复备份" >&2
  cp -p "$conf.qemail-bak" "$conf"
  docker restart "$nginx" >/dev/null
  rm -f "$conf.qemail-bak"
  exit 1
fi
if ! docker exec "$nginx" nginx -t >/tmp/q-email.nginx-test.out 2>&1; then
  cat /tmp/q-email.nginx-test.out >&2
  cp -p "$conf.qemail-bak" "$conf"
  docker restart "$nginx" >/dev/null
  rm -f "$conf.qemail-bak"
  echo "!! nginx 配置校验失败，已恢复备份并重启 nginx" >&2
  exit 1
fi
rm -f "$conf.qemail-bak"
echo "    nginx vhost 已更新（$domain）并重启容器通过 nginx -t"
EOF
}

# 校验 nginx → 后端链路：在 NAS 宿主用 --resolve 指到 127.0.0.1 绕过公网回环。
verify_via_nginx() {
  local domain=$1
  rsh bash -s -- "$domain" "$PUBLIC_URL" <<'EOF'
set -u
domain=$1 url=$2 resp=""
for _ in 1 2 3 4 5; do
  resp=$(curl -kfsS --max-time 8 --resolve "$domain:8888:127.0.0.1" "$url/api/v1/health" 2>/dev/null || true)
  case "$resp" in *'"status":"ok"'*) break;; esac
  sleep 2
done
case "$resp" in
  *'"status":"ok"'*) echo "    nginx → API 链路正常（$url）" ;;
  *) echo "!! 经 nginx 访问 $url/api/v1/health 失败（返回：${resp:-无响应}）" >&2; exit 1 ;;
esac
EOF
}

# 首次部署引导：本机提示输入管理员信息，用刚构建好的镜像生成 Argon2id 哈希，
# 组装 .env 后 scp 到 NAS 临时文件再 0600 落位（密码与主密钥只经 SSH 传输，不落本地明文）。
bootstrap_remote_env() {
  local img=$1
  local admin_user admin_pass admin_pass2 enable_totp totp raw_hash esc_hash master_key local_env remote_tmp
  read -r -p "管理员用户名（默认 admin）: " admin_user
  admin_user=${admin_user:-admin}
  while true; do
    read -r -s -p "管理员主密码（至少 10 位）: " admin_pass; echo
    [ "${#admin_pass}" -ge 10 ] || { echo "密码长度不足 10 位，请重试。"; continue; }
    read -r -s -p "再次确认主密码: " admin_pass2; echo
    [ "$admin_pass" = "$admin_pass2" ] && break
    echo "两次输入不一致，请重试。"
  done
  read -r -p "是否开启 TOTP 两步验证？（推荐，Y/n）: " enable_totp
  enable_totp=${enable_totp:-Y}
  totp=""
  if [[ "$enable_totp" =~ ^[Yy]$ ]]; then
    # 生成 32 位 Base32（RFC 4648，A-Z2-7）随机密钥，等效 160-bit
    totp=$( { LC_ALL=C tr -dc 'A-Z2-7' < /dev/urandom || true; } | head -c 32 || true )
  fi

  # 镜像 ENTRYPOINT 即 /usr/local/bin/q-email-server，直接传参即可（也规避 Git Bash 的路径转换）
  raw_hash=$(MSYS_NO_PATHCONV=1 docker run --rm "$img" --hash-password "$admin_pass" | tr -d '\r\n')
  [ -n "$raw_hash" ] || die "生成 Argon2id 密码哈希失败"
  # docker compose 读取 env_file 时会把单个 $ 当变量插值（实测），必须转义为 $$
  esc_hash=${raw_hash//\$/\$\$}
  master_key=$(openssl rand -hex 32)
  # 容器运行 uid/gid 取 NAS 当前 SSH 用户，./data 下 SQLite 即归该用户所有
  local puid pgid
  puid=$(rsh 'id -u'); pgid=$(rsh 'id -g')

  mkdir -p "$TARDIR"
  local_env=$(umask 077; mktemp "$TARDIR/.env.XXXXXX")
  umask 077
  cat > "$local_env" <<ENV
# 由 scripts/deploy-fnos.sh 首次部署自动生成（权限 0600，请勿提交到 Git）
Q_EMAIL_DOMAIN=$PUBLIC_DOMAIN
Q_EMAIL_ADMIN_USER=$admin_user
Q_EMAIL_ADMIN_PASSWORD_HASH=$esc_hash
Q_EMAIL_TOTP_SECRET=$totp
Q_EMAIL_MASTER_KEY=$master_key
Q_EMAIL_TOKEN_TTL_HOURS=168
Q_EMAIL_POLL_SECS=300
Q_EMAIL_CORS_ORIGINS=https://$PUBLIC_DOMAIN:8888,http://tauri.localhost,tauri://localhost
QEMAIL_PUID=$puid
QEMAIL_PGID=$pgid
ENV
  remote_tmp="$REMOTE_ENV_FILE.tmp"
  scp "${SSH_OPTS[@]}" "$local_env" "$FNOS_SSH:$remote_tmp"
  rsh "chmod 600 '$remote_tmp' && mv '$remote_tmp' '$REMOTE_ENV_FILE'"
  rm -f "$local_env"

  echo "    .env 已写入 NAS：$REMOTE_ENV_FILE（0600）"
  echo "    管理员：$admin_user（密码哈希 Argon2id，已写入 .env）"
  if [ -n "$totp" ]; then
    echo "    TOTP Secret: $totp"
    echo "    OTPAuth URI: otpauth://totp/Q-Email:$admin_user?secret=$totp&issuer=Q-Email"
  fi
  echo "    主密钥（Q_EMAIL_MASTER_KEY）已随机生成并仅存于 NAS 的 .env，请登录 NAS 后离线备份该文件！"
}

prune_remote() {
  rsh bash -s -- "$APP" "$KEEP" "$REMOTE_TARDIR" "$KEEP_TAR" <<'EOF'
set -u
app=$1 keep=$2 tardir=$3 keeptar=$4
docker images --format '{{.CreatedAt}}\t{{.Repository}}:{{.Tag}}' "$app" \
  | grep -v ':<none>$' | sort -r | tail -n +$((keep + 1)) | cut -f2 \
  | xargs -r docker rmi || echo "!! 飞牛旧镜像清理失败（不影响本次部署）" >&2
ls -t "$tardir"/"$app"_*.tar.gz 2>/dev/null | tail -n +$((keeptar + 1)) | xargs -r rm -f \
  || echo "!! 飞牛旧镜像包清理失败（不影响本次部署）" >&2
ls -t "$tardir"/"$app"_*.tar.gz.sha256 2>/dev/null | tail -n +$((keeptar + 1)) | xargs -r rm -f \
  || echo "!! 飞牛旧镜像指纹清理失败（不影响本次部署）" >&2
exit 0
EOF
}

prune_local() {
  docker images --format '{{.CreatedAt}}\t{{.Repository}}:{{.Tag}}' "$APP" \
    | grep -v ':<none>$' | sort -r | tail -n +$((KEEP + 1)) | cut -f2 \
    | xargs -r docker rmi || echo "!! 本机旧镜像清理失败（不影响本次部署）" >&2
  ls -t "$TARDIR"/${APP}_*.tar.gz 2>/dev/null | tail -n +$((KEEP_TAR + 1)) | xargs -r rm -f \
    || echo "!! 本机旧镜像包清理失败（不影响本次部署）" >&2
  ls -t "$TARDIR"/${APP}_*.tar.gz.sha256 2>/dev/null | tail -n +$((KEEP_TAR + 1)) | xargs -r rm -f \
    || echo "!! 本机旧镜像指纹清理失败（不影响本次部署）" >&2
  true
}

mirror_ref() {
  case "$1" in
    */*)
      case "${1%%/*}" in
        *.*|*:*|localhost) echo "$BASE_MIRROR/$1" ;;
        *) echo "$BASE_MIRROR/docker.io/$1" ;;
      esac ;;
    *) echo "$BASE_MIRROR/docker.io/library/$1" ;;
  esac
}

# 确认基础镜像在本地（镜像站优先，失败回落官方源），把 --build-arg 追加到 BUILD_ARGS。
# 第三个参数传 nomirror 时跳过镜像站（已知镜像站缺失的镜像如 rust）。
prepare_base_image() {
  local ref=$1 arg=$2 nomirror=${3:-} mref=$1
  if [ -n "$BASE_MIRROR" ] && [ "$nomirror" != nomirror ]; then mref=$(mirror_ref "$ref"); fi
  if ! docker image inspect "$mref" >/dev/null 2>&1; then
    echo "    本地缺 $mref，开始拉取"
    if ! docker pull "$mref"; then
      if [ "$mref" = "$ref" ]; then
        die "拉不到基础镜像 $ref，终止部署"
      fi
      echo "!! 镜像站拉不到 $mref，回落官方源（国内可能极慢）" >&2
      mref=$ref
      docker image inspect "$ref" >/dev/null 2>&1 || docker pull "$ref"
    fi
  fi
  echo "    使用基础镜像 $mref"
  BUILD_ARGS+=(--build-arg "${arg}=$mref")
}

current_image() {
  rsh bash -s -- "$REMOTE_COMPOSE_FILE" <<'EOF'
sed -n 's/^[[:space:]]*image:[[:space:]]*"\{0,1\}\([^"]*\)"\{0,1\}[[:space:]]*$/\1/p' "$1" 2>/dev/null | head -n1
EOF
}

MODE=full
LOAD_TAR=""
case "${1:-}" in
  -h|--help) usage; exit 0 ;;
  --check) MODE=check ;;
  --db-backup-only) MODE=backup ;;
  --load)
    MODE=load
    LOAD_TAR=${2:?用法: $0 --load <tar包路径>}
    [ -r "$LOAD_TAR" ] || die "tar 包不存在: $LOAD_TAR" ;;
  "") ;;
  *) die "未知参数: $1（--help 看用法）" ;;
esac

case "$MODE" in
  full) STEPS=9 ;;
  load) STEPS=5 ;;
  backup) STEPS=1 ;;
  check) STEPS=0 ;;
esac
STEP=0
step() { STEP=$((STEP + 1)); echo "==> [$STEP/$STEPS] $*"; }

echo "==> [0/$STEPS] 预检：本机 docker / SSH 免密 / 飞牛部署目录"
docker info >/dev/null 2>&1 || die "本机 docker 不可用（Docker Desktop 是否已启动？）"
LOCAL_ARCH=$(docker info --format '{{.Architecture}}')
if ! msg=$(rsh 'docker info >/dev/null 2>&1' 2>&1); then
  echo "!! SSH 免密登录 $FNOS_SSH 失败或远端 docker 不可用：$msg" >&2
  echo "   首次配置：ssh-keygen -t ed25519 -N '' && ssh-copy-id $FNOS_SSH" >&2
  exit 1
fi
REMOTE_ARCH=$(rsh "docker info --format '{{.Architecture}}'")
[ "$LOCAL_ARCH" = "$REMOTE_ARCH" ] || die "本机架构 $LOCAL_ARCH 与飞牛 $REMOTE_ARCH 不一致，镜像无法直接 load"

if [ "$MODE" != check ]; then
  rsh "mkdir -p '$REMOTE_DIR' '$REMOTE_DATA_DIR' '$REMOTE_TARDIR'"
fi
rsh bash -s -- "$REMOTE_DIR" "$REMOTE_ENV_FILE" "$REMOTE_DATA_DIR" "$NGINX_CONF" "$NGINX_CONTAINER" "$APP" <<'EOF'
set -eu
dir=$1 env=$2 data=$3 nginxconf=$4 nginx=$5 app=$6
[ -d "$dir" ] || echo "    远端部署目录 $dir 尚不存在（首次部署将自动创建）"
[ -d "$data" ] || echo "    远端数据目录 $data 尚不存在（首次部署将自动创建）"
[ -f "$nginxconf" ] || { echo "!! 远端缺 nginx 配置 $nginxconf" >&2; exit 1; }
[ "$(docker inspect -f '{{.State.Running}}' "$nginx" 2>/dev/null || echo false)" = "true" ] \
  || { echo "!! 远端 nginx 容器 $nginx 未运行" >&2; exit 1; }
docker compose version >/dev/null || { echo "!! 远端 docker compose 子命令不可用" >&2; exit 1; }
echo "    飞牛侧当前容器状态："
docker ps -a --filter "name=^/$app\$" --format 'table {{.Names}}\t{{.Image}}\t{{.Status}}'
if [ -f "$env" ]; then
  grep -q '^Q_EMAIL_MASTER_KEY=.\{16,\}' "$env" || { echo "!! $env 缺 Q_EMAIL_MASTER_KEY（非法 .env）" >&2; exit 1; }
  echo "    .env 已存在（权限 $(stat -c '%a' "$env")）"
else
  echo "    远端尚无 .env（首次部署将自动引导生成）"
fi
EOF
PREV=$(current_image)
if [ -n "$PREV" ]; then echo "    当前镜像 $PREV"; else echo "    远端尚无 compose image 行（首次部署）"; fi

if [ "$MODE" = check ]; then
  echo "    本机 docker 架构：$LOCAL_ARCH；远端数据目录：$REMOTE_DATA_DIR"
  echo "    预检通过（--check 模式，未做任何变更）"
  exit 0
fi

if [ "$MODE" = backup ]; then
  step "备份 SQLite 到 data/backups/"
  backup_db
  exit 0
fi

# 记录上一版部署包（清理与回滚提示用），必须在生成新包之前取
PREV_IMG_TAR=$(ls -1t "$TARDIR"/${APP}_*.tar.gz 2>/dev/null | head -n1 || true)
TAG=$(date +%Y%m%d-%H%M)

if [ "$MODE" = load ]; then
  # ---------- 从既有镜像 tar 部署（回滚） ----------
  step "备份 q-email SQLite"
  backup_db
  step "推送 tar 到飞牛并 docker load"
  rsh "mkdir -p '$REMOTE_TARDIR'"
  TAR_BASE=$(basename "$LOAD_TAR")
  scp "${SSH_OPTS[@]}" "$LOAD_TAR" "$FNOS_SSH:$REMOTE_TARDIR/"
  [ -f "$LOAD_TAR.sha256" ] && scp "${SSH_OPTS[@]}" "$LOAD_TAR.sha256" "$FNOS_SSH:$REMOTE_TARDIR/"
  IMG=$(load_and_verify "$REMOTE_TARDIR/$TAR_BASE" "$REMOTE_TARDIR/$TAR_BASE.sha256")
  step "重建容器"
  deploy_via_compose "$IMG"
  step "健康检查"
  health_check
  step "确认 nginx 反代链路"
  verify_via_nginx "$PUBLIC_DOMAIN"
  echo "==> [$STEPS/$STEPS] 完成：已从 tar 包部署 $IMG（原镜像 ${PREV:-无}）"
  echo "    回滚模式不清理镜像与部署包；库结构未回退，数据需要回退请用 data/backups/ 下的快照"
  exit 0
fi

# ---------- 服务端构建 / 完整部署 ----------
n=1
while docker image inspect "$APP:$TAG" >/dev/null 2>&1 \
   || rsh "docker image inspect '$APP:$TAG' >/dev/null 2>&1"; do
  TAG="$(date +%Y%m%d-%H%M)-$((n++))"
done

step "备份 q-email SQLite"
backup_db

step "构建服务端镜像 $APP:$TAG（工作区全量构建）"
git diff --quiet || echo "    注意：工作区有未提交改动，将一并构建进本次镜像"
BUILD_ARGS=()
prepare_base_image "$NODE_IMAGE" NODE_IMAGE
prepare_base_image "$RUST_IMAGE" RUST_IMAGE nomirror
prepare_base_image "$RUNTIME_IMAGE" RUNTIME_IMAGE
docker build "${BUILD_ARGS[@]}" -f Dockerfile -t "$APP:$TAG" .

RUNNING_IMG="$APP:$TAG"

step "导出回滚 tar 到本机 $TARDIR"
mkdir -p "$TARDIR"
TAR="$TARDIR/${APP}_${TAG}.tar.gz"
TAR_SHA="$TAR.sha256"
docker save "$APP:$TAG" | gzip -1 > "$TAR"
sha256sum "$TAR" | cut -d' ' -f1 > "$TAR_SHA"
du -h "$TAR"

step "推送飞牛 $REMOTE_TARDIR 并 docker load"
rsh "mkdir -p '$REMOTE_TARDIR'"
scp "${SSH_OPTS[@]}" "$TAR" "$TAR_SHA" "$FNOS_SSH:$REMOTE_TARDIR/"
IMG=$(load_and_verify "$REMOTE_TARDIR/${APP}_${TAG}.tar.gz" "$REMOTE_TARDIR/${APP}_${TAG}.tar.gz.sha256")
[ "$IMG" = "$APP:$TAG" ] || die "远端 load 出 $IMG，与刚构建的 $APP:$TAG 不一致"

# 首次部署：远端无 .env 时自动引导生成（在镜像构建完成后执行，以便本机用同一镜像生成 Argon2id 哈希）
if ! rsh "test -f '$REMOTE_ENV_FILE'"; then
  step "首次部署：生成 NAS 端 .env（主密钥 + Argon2id 哈希 + 可选 TOTP）"
  bootstrap_remote_env "$RUNNING_IMG"
else
  step "跳过 .env 生成（远端已存在 $REMOTE_ENV_FILE）"
fi

step "重建容器（远端 compose）"
deploy_via_compose "$IMG"

step "服务端健康检查"
health_check

step "注入 nginx vhost 并验证反代链路"
install_nginx_vhost "$PUBLIC_DOMAIN"
verify_via_nginx "$PUBLIC_DOMAIN"

step "清理旧镜像与旧部署包（飞牛 + 本机，各保留镜像 $KEEP 个 / 包 $KEEP_TAR 个）"
prune_remote
prune_local

echo "==> 完成：$APP:$TAG 已上线（原镜像 ${PREV:-无}）"
echo "    访问：$PUBLIC_URL"
echo "    本次部署包：$TAR（飞牛侧 $REMOTE_TARDIR/${APP}_${TAG}.tar.gz）"
if [ -n "$PREV_IMG_TAR" ]; then
  echo "    回到上一版：$0 --load $PREV_IMG_TAR"
else
  echo "    回到上一版：本机没有更早的 tar，可从飞牛 $REMOTE_TARDIR 取包后 --load"
fi
