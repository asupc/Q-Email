#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# Q-Email 容器内 Android APK 构建 + 随机签名脚本
# 挂载约定：
#   /src : 宿主机项目根目录（只读挂载，避免污染宿主机 Windows node_modules 与 target）
#   /out : APK 与签名信息输出目录（读写挂载）
#   /cache/gradle-init/init.gradle : 可选，宿主机 Gradle 镜像配置（如阿里云源）
# ==============================================================================

SRC_DIR="${SRC_DIR:-/src}"
OUT_DIR="${OUT_DIR:-/out}"
WORK_DIR="${WORK_DIR:-/build}"
TARGETS="${ANDROID_TARGETS:-aarch64}"          # 多个架构可用逗号分隔，如: aarch64,armv7
SPLIT_PER_ABI="${SPLIT_PER_ABI:-false}"
KEY_SIZE="${KEY_SIZE:-2048}"                   # 2048 或 4096
KEY_VALIDITY_DAYS="${KEY_VALIDITY_DAYS:-10000}"
SAVE_KEYSTORE="${SAVE_KEYSTORE:-true}"         # true: 一并导出随机 keystore 方便后续覆盖安装
NPM_REGISTRY="${NPM_REGISTRY:-}"
USE_CARGO_MIRROR="${USE_CARGO_MIRROR:-false}"
CARGO_MIRROR_URL="${CARGO_MIRROR_URL:-sparse+https://rsproxy.cn/index/}"
CLEAN_BUILD="${CLEAN_BUILD:-false}"
KEEP_GEN_ANDROID="${KEEP_GEN_ANDROID:-false}"

log() {
    printf '\n\033[1;36m==> %s\033[0m\n' "$*"
}

warn() {
    printf '\033[1;33m[WARN] %s\033[0m\n' "$*" >&2
}

die() {
    printf '\033[1;31m[ERROR] %s\033[0m\n' "$*" >&2
    exit 1
}

rand_alnum() {
    local len="$1"
    openssl rand -base64 "$((len * 2))" | tr -dc 'A-Za-z0-9' | cut -c "1-${len}"
}

rand_hex() {
    local bytes="$1"
    openssl rand -hex "$bytes"
}

rand_pick() {
    local count="$#"
    local idx
    idx="$(od -An -N2 -tu2 /dev/urandom | tr -d '[:space:]')"
    idx="$(( (idx % count) + 1 ))"
    eval "printf '%s' \"\${${idx}}\""
}

check_env() {
    log "检查容器构建环境"
    echo "Node   : $(node -v)"
    echo "npm    : $(npm -v)"
    echo "rustc  : $(rustc --version)"
    echo "cargo  : $(cargo --version)"
    echo "Java   : $(java -version 2>&1 | head -n 1)"
    echo "SDK    : ${ANDROID_HOME}"
    echo "NDK    : ${NDK_HOME}"
    echo "Targets: ${TARGETS}"
    echo "Rust Android targets installed:"
    rustup target list --installed | grep android || true

    [[ -d "${SRC_DIR}" ]] || die "未找到源码挂载目录: ${SRC_DIR}"
    [[ -f "${SRC_DIR}/package.json" ]] || die "${SRC_DIR}/package.json 不存在"
    [[ -f "${SRC_DIR}/src-tauri/tauri.conf.json" ]] || die "${SRC_DIR}/src-tauri/tauri.conf.json 不存在"
}

configure_mirrors() {
    # 复用宿主机 Gradle 镜像配置（若挂载）
    if [[ -f /cache/gradle-init/init.gradle ]]; then
        mkdir -p "${GRADLE_USER_HOME}"
        cp -f /cache/gradle-init/init.gradle "${GRADLE_USER_HOME}/init.gradle"
        log "已加载宿主机 Gradle init.gradle 镜像配置"
    fi

    # 若宿主机缓存了 gradle-8.13-bin/all，尝试沿用（只读挂载到 /cache/gradle-dists）
    if [[ -d /cache/gradle-dists ]]; then
        mkdir -p "${GRADLE_USER_HOME}/wrapper/dists"
        if [[ ! -d "${GRADLE_USER_HOME}/wrapper/dists/gradle-8.13-bin" && -d /cache/gradle-dists/gradle-8.13-bin ]]; then
            log "检测到宿主机 Gradle 8.13 缓存，正在复制进容器卷..."
            cp -a /cache/gradle-dists/gradle-8.13-bin "${GRADLE_USER_HOME}/wrapper/dists/" || true
        fi
    fi

    if [[ -n "${NPM_REGISTRY}" ]]; then
        npm config set registry "${NPM_REGISTRY}"
        log "已设置 npm registry: ${NPM_REGISTRY}"
    fi

    if [[ "${USE_CARGO_MIRROR}" == "true" ]]; then
        mkdir -p "${CARGO_HOME:-/usr/local/cargo}"
        cat > "${CARGO_HOME:-/usr/local/cargo}/config.toml" <<EOF
[source.crates-io]
replace-with = "mirror"

[source.mirror]
registry = "${CARGO_MIRROR_URL}"

[net]
git-fetch-with-cli = true
EOF
        log "已启用 Cargo 镜像源: ${CARGO_MIRROR_URL}"
    fi
}

sync_source() {
    log "同步源码到容器工作目录 ${WORK_DIR}（隔离宿主机 Windows node_modules/target）"
    mkdir -p "${WORK_DIR}"
    if [[ "${CLEAN_BUILD}" == "true" ]]; then
        log "已启用 CLEAN_BUILD，清理 ${WORK_DIR} 中的旧构建缓存"
        rm -rf "${WORK_DIR:?}/dist" "${WORK_DIR:?}/src-tauri/gen/android"
    fi

    rsync -a --delete \
        --exclude '/.git' \
        --exclude '/node_modules' \
        --exclude '/dist' \
        --exclude '/release-portable' \
        --exclude '/release-android' \
        --exclude '/.runtime-data' \
        --exclude '/Microsoft' \
        --exclude '/src-tauri/target' \
        --exclude '/src-tauri/gen/android' \
        --exclude '*.db' \
        --exclude '*.db-wal' \
        --exclude '*.db-shm' \
        --exclude '*.log' \
        "${SRC_DIR}/" "${WORK_DIR}/"

    # 若宿主机已有 src-tauri/gen/android 且未要求清理，则保留它
    if [[ -d "${SRC_DIR}/src-tauri/gen/android" && "${CLEAN_BUILD}" != "true" && ! -d "${WORK_DIR}/src-tauri/gen/android" ]]; then
        mkdir -p "${WORK_DIR}/src-tauri/gen"
        cp -a "${SRC_DIR}/src-tauri/gen/android" "${WORK_DIR}/src-tauri/gen/android"
    fi
}

install_deps_and_build_apk() {
    cd "${WORK_DIR}"

    log "安装前端依赖 (Linux 环境 npm ci)"
    if [[ -f package-lock.json ]]; then
        npm ci
    else
        npm install
    fi

    if [[ ! -d "${WORK_DIR}/src-tauri/gen/android" ]]; then
        log "首次构建：初始化 Tauri Android 工程"
        npx tauri android init --ci --skip-targets-install
    else
        log "检测到已有 Tauri Android 工程，跳过 init"
    fi

    # 清除可能遗留的签名配置，确保产物由本脚本统一 zipalign + apksigner 签名
    rm -f "${WORK_DIR}/src-tauri/gen/android/keystore.properties"

    local target_args=()
    IFS=',' read -r -a target_arr <<< "${TARGETS}"
    for t in "${target_arr[@]}"; do
        t="$(echo "${t}" | xargs)"
        [[ -z "${t}" ]] && continue
        target_args+=("${t}")
        case "${t}" in
            aarch64) rust_triple="aarch64-linux-android" ;;
            armv7)   rust_triple="armv7-linux-androideabi" ;;
            i686)    rust_triple="i686-linux-android" ;;
            x86_64)  rust_triple="x86_64-linux-android" ;;
            *) die "不支持的 Android 目标架构: ${t}（可选: aarch64, armv7, i686, x86_64）" ;;
        esac
        if ! rustup target list --installed | grep -qx "${rust_triple}"; then
            log "补充安装 Rust 目标: ${rust_triple}"
            rustup target add "${rust_triple}"
        fi
    done
    [[ "${#target_args[@]}" -gt 0 ]] || die "未指定有效的 ANDROID_TARGETS"

    local build_cmd=(npx tauri android build --apk --ci --target "${target_args[@]}")
    if [[ "${SPLIT_PER_ABI}" == "true" ]]; then
        build_cmd+=(--split-per-abi)
    fi

    log "执行 Tauri Android Release 构建: ${build_cmd[*]}"
    "${build_cmd[@]}"
}

generate_random_signing_key() {
    local ks_path="$1"

    # PKCS12 规范要求 storepass 与 keypass 一致，否则 JDK 17/21 keytool 会警告或失败
    SIGN_STORE_PASS="$(rand_alnum 24)"
    SIGN_KEY_PASS="${SIGN_STORE_PASS}"
    SIGN_ALIAS="qemail_$(rand_hex 4)"

    local cn_suffix ou_suffix o_suffix city state country
    cn_suffix="$(rand_alnum 8)"
    ou_suffix="$(rand_alnum 6)"
    o_suffix="$(rand_alnum 6)"
    city="$(rand_pick "Shanghai" "Beijing" "Shenzhen" "Hangzhou" "Singapore" "Tokyo" "Seattle" "Berlin" "Amsterdam" "Toronto")"
    state="$(rand_pick "SH" "BJ" "GD" "ZJ" "SG" "TK" "WA" "BE" "NH" "ON")"
    country="$(rand_pick "CN" "SG" "JP" "US" "DE" "NL" "CA" "GB")"

    SIGN_CN="QEmail-${cn_suffix}"
    SIGN_OU="Mobile-${ou_suffix}"
    SIGN_O="QEmailOrg-${o_suffix}"
    SIGN_L="${city}"
    SIGN_ST="${state}"
    SIGN_C="${country}"
    SIGN_DN="CN=${SIGN_CN}, OU=${SIGN_OU}, O=${SIGN_O}, L=${SIGN_L}, ST=${SIGN_ST}, C=${SIGN_C}"

    log "生成随机 Android 签名密钥 (RSA-${KEY_SIZE}, PKCS12, 有效期 ${KEY_VALIDITY_DAYS} 天)"
    keytool -genkeypair \
        -noprompt \
        -keystore "${ks_path}" \
        -storetype PKCS12 \
        -storepass "${SIGN_STORE_PASS}" \
        -keypass "${SIGN_KEY_PASS}" \
        -alias "${SIGN_ALIAS}" \
        -keyalg RSA \
        -keysize "${KEY_SIZE}" \
        -validity "${KEY_VALIDITY_DAYS}" \
        -dname "${SIGN_DN}"
}

sign_and_export() {
    local apk_root="${WORK_DIR}/src-tauri/gen/android/app/build/outputs/apk"
    [[ -d "${apk_root}" ]] || die "未找到 APK 输出目录: ${apk_root}"

    local build_tools_dir
    build_tools_dir="$(find "${ANDROID_HOME}/build-tools" -mindepth 1 -maxdepth 1 -type d | sort -V | tail -n 1)"
    [[ -n "${build_tools_dir}" ]] || die "未找到 Android build-tools"

    local zipalign_bin="${build_tools_dir}/zipalign"
    local apksigner_bin="${build_tools_dir}/apksigner"
    [[ -x "${zipalign_bin}" ]] || die "未找到 zipalign: ${zipalign_bin}"
    [[ -x "${apksigner_bin}" ]] || die "未找到 apksigner: ${apksigner_bin}"

    mapfile -t raw_apks < <(find "${apk_root}" -type f -name '*.apk' -path '*/release/*' | sort)
    if [[ "${#raw_apks[@]}" -eq 0 ]]; then
        mapfile -t raw_apks < <(find "${apk_root}" -type f -name '*.apk' | sort)
    fi
    [[ "${#raw_apks[@]}" -gt 0 ]] || die "在 ${apk_root} 下未找到任何 .apk 产物"

    local app_version ts run_dir ks_path
    app_version="$(node -e "const fs=require('fs');const c=JSON.parse(fs.readFileSync('${WORK_DIR}/src-tauri/tauri.conf.json','utf8'));console.log(c.version||'0.0.0');")"
    ts="$(date +%Y%m%d-%H%M%S)"
    run_dir="${OUT_DIR}/q-email-${app_version}-${ts}"
    mkdir -p "${run_dir}"

    ks_path="$(mktemp -u /tmp/qemail-signing-XXXXXX.jks)"
    rm -f "${ks_path}"
    generate_random_signing_key "${ks_path}"

    local cert_info_file
    cert_info_file="$(mktemp /tmp/qemail-cert-XXXXXX.txt)"
    keytool -list -v \
        -keystore "${ks_path}" \
        -storepass "${SIGN_STORE_PASS}" \
        -alias "${SIGN_ALIAS}" > "${cert_info_file}"

    local cert_sha1 cert_sha256
    cert_sha1="$(grep -m1 'SHA1:' "${cert_info_file}" | sed 's/.*SHA1:[[:space:]]*//' || true)"
    cert_sha256="$(grep -m1 'SHA256:' "${cert_info_file}" | sed 's/.*SHA256:[[:space:]]*//' || true)"

    local signed_files=()
    for raw_apk in "${raw_apks[@]}"; do
        local base aligned_apk out_name out_apk
        base="$(basename "${raw_apk}")"
        base="${base%-unsigned.apk}.apk"
        out_name="q-email-${app_version}-${base%.apk}-signed.apk"
        aligned_apk="/tmp/${base%.apk}-aligned.apk"
        out_apk="${run_dir}/${out_name}"

        log "对齐并签名 APK: ${base} -> ${out_name}"
        "${zipalign_bin}" -p -f 4 "${raw_apk}" "${aligned_apk}"
        "${apksigner_bin}" sign \
            --ks "${ks_path}" \
            --ks-type PKCS12 \
            --ks-pass "pass:${SIGN_STORE_PASS}" \
            --key-pass "pass:${SIGN_KEY_PASS}" \
            --ks-key-alias "${SIGN_ALIAS}" \
            --v1-signing-enabled true \
            --v2-signing-enabled true \
            --v3-signing-enabled true \
            --out "${out_apk}" \
            "${aligned_apk}"
        rm -f "${aligned_apk}"

        log "校验签名: ${out_name}"
        "${apksigner_bin}" verify --verbose --print-certs "${out_apk}"

        (cd "${run_dir}" && sha256sum "${out_name}" > "${out_name}.sha256")
        signed_files+=("${out_name}")
    done

    local ks_exported="false"
    if [[ "${SAVE_KEYSTORE}" == "true" ]]; then
        cp -f "${ks_path}" "${run_dir}/signing-random.jks"
        chmod 600 "${run_dir}/signing-random.jks" || true
        ks_exported="true"
    fi
    rm -f "${ks_path}" "${cert_info_file}"

    # 导出随机签名信息（文本 + JSON）
    cat > "${run_dir}/signing-info.txt" <<EOF
Q-Email Android APK 随机签名信息
========================================
构建时间       : $(date -Iseconds)
应用版本       : ${app_version}
编译目标       : ${TARGETS}
Split per ABI  : ${SPLIT_PER_ABI}
签名算法       : RSA-${KEY_SIZE} (PKCS12)
有效期(天)     : ${KEY_VALIDITY_DAYS}
签名方案       : APK Signature Scheme v1 + v2 + v3

Keystore 文件  : $( [[ "${ks_exported}" == "true" ]] && echo "signing-random.jks" || echo "未保存 (SAVE_KEYSTORE=false)" )
Key Alias      : ${SIGN_ALIAS}
Store Password : ${SIGN_STORE_PASS}
Key Password   : ${SIGN_KEY_PASS}
DN (主体信息)  : ${SIGN_DN}
  CN           : ${SIGN_CN}
  OU           : ${SIGN_OU}
  O            : ${SIGN_O}
  L            : ${SIGN_L}
  ST           : ${SIGN_ST}
  C            : ${SIGN_C}

证书指纹:
  SHA-1        : ${cert_sha1}
  SHA-256      : ${cert_sha256}

产物文件:
$(printf '  - %s\n' "${signed_files[@]}")

提示：若以后需要覆盖升级已安装的 APK，请妥善保存本次 signing-random.jks 与密码。
EOF
    chmod 600 "${run_dir}/signing-info.txt" || true

    RUN_DIR="${run_dir}" \
    APP_VERSION="${app_version}" \
    TARGETS="${TARGETS}" \
    SPLIT_PER_ABI="${SPLIT_PER_ABI}" \
    KEY_SIZE="${KEY_SIZE}" \
    KEY_VALIDITY_DAYS="${KEY_VALIDITY_DAYS}" \
    KS_EXPORTED="${ks_exported}" \
    SIGN_ALIAS="${SIGN_ALIAS}" \
    SIGN_STORE_PASS="${SIGN_STORE_PASS}" \
    SIGN_KEY_PASS="${SIGN_KEY_PASS}" \
    SIGN_DN="${SIGN_DN}" \
    SIGN_CN="${SIGN_CN}" \
    SIGN_OU="${SIGN_OU}" \
    SIGN_O="${SIGN_O}" \
    SIGN_L="${SIGN_L}" \
    SIGN_ST="${SIGN_ST}" \
    SIGN_C="${SIGN_C}" \
    CERT_SHA1="${cert_sha1}" \
    CERT_SHA256="${cert_sha256}" \
    node -e '
const fs = require("fs");
const path = require("path");
const e = process.env;
const data = {
  builtAt: new Date().toISOString(),
  version: e.APP_VERSION,
  targets: e.TARGETS,
  splitPerAbi: e.SPLIT_PER_ABI === "true",
  keyAlgorithm: "RSA",
  keySize: Number(e.KEY_SIZE),
  storeType: "PKCS12",
  validityDays: Number(e.KEY_VALIDITY_DAYS),
  keystoreSaved: e.KS_EXPORTED === "true",
  keystoreFile: e.KS_EXPORTED === "true" ? "signing-random.jks" : null,
  alias: e.SIGN_ALIAS,
  storePassword: e.SIGN_STORE_PASS,
  keyPassword: e.SIGN_KEY_PASS,
  dn: e.SIGN_DN,
  subject: { CN: e.SIGN_CN, OU: e.SIGN_OU, O: e.SIGN_O, L: e.SIGN_L, ST: e.SIGN_ST, C: e.SIGN_C },
  fingerprints: { sha1: e.CERT_SHA1, sha256: e.CERT_SHA256 },
  artifacts: process.argv.slice(1),
};
fs.writeFileSync(path.join(e.RUN_DIR, "signing-info.json"), JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
' "${signed_files[@]}"

    if [[ "${KEEP_GEN_ANDROID}" == "true" && -d "${WORK_DIR}/src-tauri/gen/android" ]]; then
        log "导出生成的 src-tauri/gen/android 到输出目录"
        mkdir -p "${run_dir}/gen-android"
        cp -a "${WORK_DIR}/src-tauri/gen/android/." "${run_dir}/gen-android/"
    fi

    log "构建与随机签名全部完成！"
    cat "${run_dir}/signing-info.txt"
}

main() {
    check_env
    configure_mirrors
    sync_source
    install_deps_and_build_apk
    sign_and_export
}

main "$@"
