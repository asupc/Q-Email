# syntax=docker/dockerfile:1.7
# Q-Email Android APK Docker 构建镜像
# 优先复用本机已有的 Docker 镜像，避免重复拉取大基础镜像：
#   - RUST_IMAGE : rust:1-bookworm (本机已有 rustc 1.100.1，匹配宿主机 1.100.0 与 Cargo.lock v4)
#   - NODE_IMAGE : swr.cn-north-4.myhuaweicloud.com/ddn-k8s/docker.io/library/node:20-bookworm-slim (本机已有 v20.19.1)
#   - JDK_IMAGE  : eclipse-temurin:17-jdk (本机已有 OpenJDK 17.0.21；也可切换为 eclipse-temurin:21-jdk)

ARG RUST_IMAGE=rust:1-bookworm
ARG NODE_IMAGE=swr.cn-north-4.myhuaweicloud.com/ddn-k8s/docker.io/library/node:20-bookworm-slim
ARG JDK_IMAGE=eclipse-temurin:17-jdk

FROM ${NODE_IMAGE} AS node_src
FROM ${JDK_IMAGE} AS jdk_src

FROM ${RUST_IMAGE} AS android-builder

# 复用本机 Node.js（与 rust:1-bookworm 同为 Debian Bookworm glibc，可直接拷贝二进制）
COPY --from=node_src /usr/local/bin/node /usr/local/bin/node
COPY --from=node_src /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -sf ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
    && ln -sf ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx

# 复用本机 OpenJDK（默认 Temurin 17，兼容 Tauri 2 / AGP 8 / Gradle 8.13）
COPY --from=jdk_src /opt/java/openjdk /opt/java/openjdk
ENV JAVA_HOME=/opt/java/openjdk

# 系统依赖（尽量精简）
RUN apt-get update && apt-get install -y --no-install-recommends \
        ca-certificates \
        curl \
        unzip \
        zip \
        xz-utils \
        file \
        openssl \
        pkg-config \
        libssl-dev \
        rsync \
    && rm -rf /var/lib/apt/lists/*

# Android SDK / NDK 版本（可通过 --build-arg 覆盖）
# 默认匹配 Tauri 2.13.1 生成的 Android 工程 (compileSdk=37, AGP 9.5.2, Build-Tools 36.0.0)
# 默认使用 googledownloads.cn（Google 官方中国加速节点），直接用 curl 下载压缩包，避免 sdkmanager Java 单线程极慢
ARG ANDROID_REPO_BASE=https://googledownloads.cn/android/repository
ARG ANDROID_CMDLINE_TOOLS_ZIP=commandlinetools-linux-11076708_latest.zip
ARG ANDROID_PLATFORM_TOOLS_ZIP=platform-tools_r37.0.4-linux.zip
ARG ANDROID_PLATFORM_ZIP=platform-37.0_r02.zip
ARG ANDROID_BUILD_TOOLS_ZIP=build-tools_r36_linux.zip
ARG ANDROID_NDK_ZIP=android-ndk-r27c-linux.zip
ARG ANDROID_PLATFORM=android-37.0
ARG ANDROID_BUILD_TOOLS=36.0.0
ARG ANDROID_NDK_VERSION=27.2.12479018
ARG RUST_ANDROID_TARGETS="aarch64-linux-android"

ENV ANDROID_HOME=/opt/android-sdk \
    ANDROID_SDK_ROOT=/opt/android-sdk \
    NDK_HOME=/opt/android-sdk/ndk/${ANDROID_NDK_VERSION} \
    ANDROID_NDK_ROOT=/opt/android-sdk/ndk/${ANDROID_NDK_VERSION} \
    ANDROID_NDK_HOME=/opt/android-sdk/ndk/${ANDROID_NDK_VERSION} \
    GRADLE_USER_HOME=/root/.gradle \
    PATH="${JAVA_HOME}/bin:/opt/android-sdk/cmdline-tools/latest/bin:/opt/android-sdk/platform-tools:/opt/android-sdk/build-tools/${ANDROID_BUILD_TOOLS}:${PATH}"

# 安装 Android Command-line Tools、Platform-Tools、Platform、Build-Tools 与 NDK
# 宿主机未安装 Android SDK/NDK，因此仅在镜像中下载所需最小组件
RUN set -eux; \
    mkdir -p "${ANDROID_HOME}/cmdline-tools" "${ANDROID_HOME}/platforms" "${ANDROID_HOME}/build-tools" "${ANDROID_HOME}/ndk" /tmp/android-dl; \
    curl -fsSL --retry 5 --retry-delay 3 "${ANDROID_REPO_BASE}/${ANDROID_CMDLINE_TOOLS_ZIP}" -o /tmp/android-dl/cmdline-tools.zip; \
    unzip -q /tmp/android-dl/cmdline-tools.zip -d "${ANDROID_HOME}/cmdline-tools"; \
    mv "${ANDROID_HOME}/cmdline-tools/cmdline-tools" "${ANDROID_HOME}/cmdline-tools/latest"; \
    rm -f /tmp/android-dl/cmdline-tools.zip; \
    curl -fsSL --retry 5 --retry-delay 3 "${ANDROID_REPO_BASE}/${ANDROID_PLATFORM_TOOLS_ZIP}" -o /tmp/android-dl/platform-tools.zip; \
    unzip -q /tmp/android-dl/platform-tools.zip -d "${ANDROID_HOME}"; \
    rm -f /tmp/android-dl/platform-tools.zip; \
    curl -fsSL --retry 5 --retry-delay 3 "${ANDROID_REPO_BASE}/${ANDROID_PLATFORM_ZIP}" -o /tmp/android-dl/platform.zip; \
    mkdir -p /tmp/android-dl/platform; \
    unzip -q /tmp/android-dl/platform.zip -d /tmp/android-dl/platform; \
    mv /tmp/android-dl/platform/* "${ANDROID_HOME}/platforms/${ANDROID_PLATFORM}"; \
    rm -rf /tmp/android-dl/platform /tmp/android-dl/platform.zip; \
    curl -fsSL --retry 5 --retry-delay 3 "${ANDROID_REPO_BASE}/${ANDROID_BUILD_TOOLS_ZIP}" -o /tmp/android-dl/build-tools.zip; \
    mkdir -p /tmp/android-dl/build-tools; \
    unzip -q /tmp/android-dl/build-tools.zip -d /tmp/android-dl/build-tools; \
    mv /tmp/android-dl/build-tools/* "${ANDROID_HOME}/build-tools/${ANDROID_BUILD_TOOLS}"; \
    rm -rf /tmp/android-dl/build-tools /tmp/android-dl/build-tools.zip; \
    curl -fsSL --retry 5 --retry-delay 3 "${ANDROID_REPO_BASE}/${ANDROID_NDK_ZIP}" -o /tmp/android-dl/ndk.zip; \
    mkdir -p /tmp/android-dl/ndk; \
    unzip -q /tmp/android-dl/ndk.zip -d /tmp/android-dl/ndk; \
    mv /tmp/android-dl/ndk/* "${ANDROID_HOME}/ndk/${ANDROID_NDK_VERSION}"; \
    rm -rf /tmp/android-dl; \
    mkdir -p "${ANDROID_HOME}/licenses"; \
    printf '\n24333f8a63b6825ea9c5514f83c2829b004d1fee\nd56f5187479451eabf01fb78af6dfcb131a6481e\n' > "${ANDROID_HOME}/licenses/android-sdk-license"; \
    printf '\n84831b9409646a918e30573bab4c9c91346d8abd\n' > "${ANDROID_HOME}/licenses/android-sdk-preview-license"; \
    ls -la "${ANDROID_HOME}" "${ANDROID_HOME}/platforms/${ANDROID_PLATFORM}" "${ANDROID_HOME}/build-tools/${ANDROID_BUILD_TOOLS}" "${ANDROID_HOME}/ndk/${ANDROID_NDK_VERSION}"

# 添加 Rust Android 编译目标（默认 arm64-v8a，与 scripts/build-android.ps1 一致）
RUN rustup target add ${RUST_ANDROID_TARGETS}

# 补充安装 android-36（Tauri 2.13.1 内置 android library 模块依赖 API 36，单独分层以复用上面的 NDK 缓存层）
RUN set -eux; \
    if [ ! -d "${ANDROID_HOME}/platforms/android-36" ]; then \
        mkdir -p /tmp/p36; \
        curl -fsSL --connect-timeout 20 --speed-time 30 --speed-limit 50000 --retry 5 --retry-delay 3 "${ANDROID_REPO_BASE}/platform-36_r02.zip" -o /tmp/p36.zip; \
        unzip -q /tmp/p36.zip -d /tmp/p36; \
        mv /tmp/p36/* "${ANDROID_HOME}/platforms/android-36"; \
        rm -rf /tmp/p36 /tmp/p36.zip; \
    fi

# 放入容器内构建与随机签名脚本
COPY build-in-container.sh /usr/local/bin/build-in-container.sh
RUN chmod +x /usr/local/bin/build-in-container.sh

WORKDIR /build
ENTRYPOINT ["/usr/local/bin/build-in-container.sh"]
