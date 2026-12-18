# Q-Email

基于 **Tauri 2.0 (Rust + React + TypeScript + WebView2)** 构建的 Windows 多平台邮件收发管理客户端。

## 支持平台与协议特性

| 平台 | 协议与端口 | 鉴权方式 | 已内置工程适配 |
| --- | --- | --- | --- |
| **QQ 邮箱（含微信绑定）** | `imap.qq.com:993` / `smtp.qq.com:465` | 16 位授权码 | 网页端授权码向导与 30 天同步范围提示 |
| **腾讯企业邮 / 企业微信邮箱** | `imap.exmail.qq.com:993` / `smtp.exmail.qq.com:465` | 客户端专用密码 | 微信安全登录专用密码配置指引 |
| **网易 163 / 126 / yeah.net** | `imap.163.com:993` / `smtp.163.com:465` | 授权密码 | **自动注入 RFC 2971 IMAP ID 命令**，彻底解决 `Unsafe Login` |
| **微软 Outlook / M365** | `outlook.office365.com:993` / `smtp.office365.com:587` (STARTTLS) | OAuth 2.0 (XOAUTH2) | 内置 PKCE + SASL XOAUTH2 + Loopback 回调服务 |
| **Gmail / Google Workspace** | `imap.gmail.com:993` / `smtp.gmail.com:465` | OAuth 2.0 / 应用专用密码 | 支持 XOAUTH2 与两步验证应用密码直连 |
| **阿里企业邮箱** | `imap.qiye.aliyun.com:993` / `smtp.qiye.aliyun.com:465` | 三方客户端安全密码 | 支持自定义企业域名手动配置 |

## 架构概览

- `crates/q-email-core`：纯 Rust 邮件核心引擎（零 OpenSSL C 依赖，使用 `rustls` + `bundled rusqlite` + `mail-parser` + `lettre`），涵盖 IMAP/SMTP 协议栈、OAuth2 PKCE、SQLite WAL + FTS5 中文/英文全文检索与单元测试。
- `src-tauri`：Tauri 2.0 桌面壳，集成 `keyring`（对接 Windows Credential Manager 安全隔离存储凭据）与 NSIS/MSI 安装包配置。
- `src/`：React 18 + TypeScript + Tailwind CSS 实现的 Windows 11 Fluent 风格四区三栏界面，内置 DOMPurify HTML 邮件安全沙箱、外部追踪图片默认拦截、`J/K` 快捷键与 `Ctrl+K` 全局命令面板。

## 本地开发与构建

```bash
# 1. 安装前端依赖
npm install

# 2. 运行前端类型检查与构建
npm run build

# 3. 运行 Rust 核心库单元测试（SQLite FTS5、域名识别、OAuth2 PKCE、MIME 解析）
cargo test --manifest-path crates/q-email-core/Cargo.toml

# 4. 在 Windows 上启动 Tauri 开发模式或构建安装包
npm run tauri dev
npm run tauri build
```

详细架构设计与 16 周演进路线见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。
