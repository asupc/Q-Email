# Q-Email 移动端与 Android App 使用/打包指南

Q-Email 移动端提供两种使用方式，**均复用同一套响应式前端代码**，并直接连接你自己的私有服务器（`q-email-server`）：

1. **PWA 零打包安装（推荐，立即可用）**：无需安装 Android Studio 或编译 APK。在手机 Chrome / Edge 打开你的 HTTPS 私有域名，点击浏览器菜单「添加到主屏幕 / 安装应用」，即可获得全屏独立图标、底部导航栏、单栏列表/正文切换与原生接近的体验。
2. **Tauri 2.0 原生 Android APK（可选）**：当你需要离线安装包或独立 Android App 时，可在 Windows 开发机上编译 `arm64-v8a` APK。

---

## 一、PWA 快速使用（无需编译）

1. 按 `docs/SELF_HOSTING.md` 部署好 `q-email-server`，并配置好 HTTPS（如 Caddy / Nginx + Let's Encrypt 或 Cloudflare Tunnel / Tailscale）。
2. 在 Android 手机的 Chrome / Edge（或 iOS Safari）中打开你的服务器地址，例如 `https://mail.your-domain.com`。
3. 输入个人主密码（如开启了 2FA 则同时输入 6 位动态验证码）登录。
4. 点击浏览器右上角菜单 -> **安装应用 / 添加到主屏幕**。
   - Service Worker 仅缓存前端静态界面外壳，**不会缓存任何 `/api/` 邮件数据**，确保安全且数据始终最新。

---

## 二、编译 Tauri 2.0 原生 Android APK

### 1. 前置环境（Windows 开发机）

- **Node.js 20+** 与 **Rust 工具链**（`rustup` / `cargo`）
- **JDK 17**（Android Studio 自带或安装 Temurin 17）
- **Android Studio**（通过 SDK Manager 安装 Android SDK Platform 34+、Platform-Tools 与 **NDK (Side by side)**）
- 环境变量：
  - `JAVA_HOME` 指向 JDK 17 目录
  - `ANDROID_HOME` 指向 Android SDK 目录（默认 `%LOCALAPPDATA%\Android\Sdk`）
  - `NDK_HOME` 指向 NDK 版本目录（脚本也会自动尝试探测）

### 2. 一键检查与打包

在项目根目录执行：

```powershell
# 仅检查环境与 NDK/Rust 目标
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/build-android.ps1 -CheckOnly

# 正式构建 arm64-v8a APK（首次会自动执行 tauri android init）
npm run android:build
```

调试版构建（无需签名配置即可直接安装测试）：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/build-android.ps1 -DebugBuild
```

编译产物位于：

```text
src-tauri/gen/android/app/build/outputs/apk/
```

---

## 三、Android App 连接私有服务器

1. 安装并打开 Q-Email Android App。
2. 点击底部导航栏右侧的 **「连接」**（或顶部云端按钮）。
3. 填写你的私有服务器 HTTPS 地址（例如 `https://mail.your-domain.com`）、个人主密码（以及可选的 2FA 验证码）并登录。
4. 登录后所有读写请求、附件下载与实时同步均通过 HTTPS/WSS 走私有服务器，手机端不存储邮箱 IMAP/SMTP 明文密码。
