# Q-Email 系统架构与实施路线

## 1. 分层架构

1. **WebView2 UI 层（React + TypeScript + Tailwind CSS）**：负责四区三栏布局、DOMPurify 清洗后的 HTML 沙箱渲染、快捷键与写信交互，严禁直接发起网络请求。
2. **Tauri IPC 桥接层（`src-tauri`）**：负责命令路由、系统托盘/窗口生命周期与 Windows Credential Manager (`keyring`) 凭据存取。
3. **Rust 邮件核心层（`crates/q-email-core`）**：纯 Rust 实现，基于 `tokio-rustls` 与 `lettre` 处理 IMAP/SMTP 长连接、网易 163 RFC 2971 `ID` 注入、SASL `XOAUTH2` 鉴权、OAuth2 PKCE Loopback 回调及 `mail-parser` 多编码 MIME 解析。
4. **本地存储层（SQLite WAL + FTS5）**：所有账号、文件夹、邮件元数据与正文落盘于本地 SQLite，使用 `trigram` 分词器实现毫秒级中英文检索。

## 2. 阶段实施路线（当前已完成阶段一核心骨架与协议基础）

- **阶段一（W1–W3，已落地基础版）**：Tauri 2.0 + Rust 核心库脚手架、SQLite FTS5 表结构、6 大平台服务商预设、IMAP/SMTP 真实连接与网易 163 ID 适配、四区三栏 Fluent UI。
- **阶段二（W4–W7）**：完整 OAuth2 Token 交换与静默刷新、IMAP IDLE 实时推送、Tiptap 富文本编辑器与附件上传下载。
- **阶段三（W8–W11）**：多账号会话聚合（In-Reply-To / References）、大列表虚拟滚动优化、本地附件缓存管理与自定义过滤规则。
- **阶段四（W12–W16）**：Windows 11 Mica/托盘驻留/Toast 交互通知、Google CASA Tier 2 与 Microsoft Entra 发布者认证、代码签名与自动更新通道。
