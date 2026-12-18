# Q-Email

基于 **Tauri 2.0 (Rust + React + TypeScript + WebView2)** 构建的 Windows 多平台邮件收发管理客户端。

## 支持平台与协议特性

| 平台 | 协议与端口 | 鉴权方式 | 已内置工程适配 |
| --- | --- | --- | --- |
| **QQ 邮箱（含微信绑定）** | `imap.qq.com:993` / `smtp.qq.com:465` | 16 位授权码 | 网页端授权码向导与同步范围提示 |
| **腾讯企业邮 / 企业微信邮箱** | `imap.exmail.qq.com:993` / `smtp.exmail.qq.com:465` | 客户端专用密码 | 微信安全登录专用密码配置指引 |
| **网易 163 / 126 / yeah.net** | `imap.163.com:993` / `smtp.163.com:465` | 授权密码 | **自动注入 RFC 2971 IMAP ID 命令**，彻底解决 `Unsafe Login` |
| **微软 Outlook / M365** | `outlook.office365.com:993` / `smtp.office365.com:587` (STARTTLS) | OAuth 2.0 (XOAUTH2) | 内置 PKCE + SASL XOAUTH2 + Loopback 回调与 `refresh_token` 静默刷新 |
| **Gmail / Google Workspace** | `imap.gmail.com:993` / `smtp.gmail.com:465` | OAuth 2.0 / 应用专用密码 | 支持 XOAUTH2 一键授权与两步验证应用密码直连 |
| **阿里企业邮箱** | `imap.qiye.aliyun.com:993` / `smtp.qiye.aliyun.com:465` | 三方客户端安全密码 | 支持自定义企业域名手动配置 |

## 已完成核心能力（阶段一至阶段四）

- **阶段一 · 协议与基础架构**：纯 Rust 核心库 `crates/q-email-core`（零 OpenSSL C 依赖，`rustls` + `bundled rusqlite` + `mail-parser` + `lettre`）、SQLite WAL + FTS5 `trigram` 中英文全文检索、Windows Credential Manager (`keyring`) 凭据隔离、Windows 11 Fluent 四区三栏界面与 `DOMPurify` 安全沙箱。
- **阶段二 · 实时同步与富媒体**：OAuth 2.0 PKCE 浏览器一键授权与自动令牌刷新、RFC 2177 `IMAP IDLE` 实时推送与状态徽标、SQLite 附件二进制缓存与一键下载、富文本编辑工具栏与多附件 SMTP 发送。
- **阶段三 · 效率与规则引擎**：RFC 5322 `References` / `In-Reply-To` 与中英文归一化主题会话聚合、本地自动过滤规则引擎（同步时自动标记已读/加星/移入回收站）、未读/附件筛选、多选批量操作与持久化深浅色主题切换。
- **阶段四 · 离线容错与桌面体验**：离线发件箱队列（SMTP 发送失败自动入队并支持一键重试）、Windows 系统托盘图标与关闭按钮最小化驻留、`IMAP IDLE` 桌面原生新邮件通知、支持 `portable.flag` 绿色便携数据目录与一键便携 `.exe` 构建脚本。

## Windows 一键构建绿色便携版 (.exe)

仓库内置了包含完整环境检测的一键构建脚本（自动检查 Windows 架构、磁盘空间、Node.js ≥ 18、npm、Rust/Cargo/MSVC Target、Visual Studio C++ Build Tools、WebView2 Runtime）：

```powershell
# 方式 1：在资源管理器中直接双击根目录脚本
.\build-portable.bat

# 方式 2：PowerShell 命令行运行（支持 -CheckOnly / -SkipTests / -Clean / -NoZip）
.\scripts\build-portable.ps1
.\scripts\build-portable.ps1 -CheckOnly

# 方式 3：通过 npm 脚本执行
npm run check:env
npm run build:portable
```

构建完成后，产物将输出到 `release-portable/`：
- `Q-Email-v0.1.0-portable-x64.exe`（单文件免安装可执行程序）
- `Q-Email-v0.1.0-portable-x64/`（含 `portable.flag`，数据自动存储在同目录 `data\q-email.db`）
- `Q-Email-v0.1.0-portable-x64.zip` 与 `SHA256SUMS.txt`

## 本地开发与验证

```bash
# 1. 安装前端依赖
npm install

# 2. 运行前端类型检查与构建
npm run build

# 3. 运行 Rust 核心库单元测试
cargo test --manifest-path crates/q-email-core/Cargo.toml

# 4. 在 Windows 上启动 Tauri 开发模式或构建安装包
npm run tauri dev
npm run tauri build
```

## 文档索引

- 详细架构设计与演进路线：[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- Windows 发布、签名与 OAuth 2.0 / CASA 合规检查清单：[docs/RELEASE_CHECKLIST.md](docs/RELEASE_CHECKLIST.md)
- Windows CI 打包工作流模板：[docs/ci-build-windows.yml.example](docs/ci-build-windows.yml.example)
