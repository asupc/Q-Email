# Q-Email Windows 发布与合规上线检查清单

本文档面向正式版打包发布、Windows 代码签名以及微软/Google OAuth 2.0 审核上线流程。

## 1. 启用 GitHub Actions Windows 自动打包
1. 将仓库中的模板文件 `docs/ci-build-windows.yml.example` 复制到 `.github/workflows/build-windows.yml`。
2. 推送至 `dev` 或打 Tag（如 `v1.0.0`），GitHub `windows-latest` Runner 将自动运行：
   - `npm ci && npm run build`
   - `cargo test --manifest-path crates/q-email-core/Cargo.toml`
   - `npx tauri build`（生成 `.exe` NSIS 安装包与 `.msi` 安装包）。

## 2. Windows 代码签名与 SmartScreen 信誉
- **推荐方案**：使用 **Azure Trusted Signing**（原 Azure Code Signing）或 OV/EV 代码签名证书对 `.exe` / `.msi` 签名。
- 未签名安装包在 Windows 11 首次运行时会触发 Defender SmartScreen 蓝屏拦截；在 `tauri.conf.json` 的 `bundle.windows.signCommand` 中配置 `signtool` 或 Trusted Signing CLI 即可在 CI 中自动签名。

## 3. Microsoft Entra ID（Outlook / Microsoft 365）OAuth 2.0 上线
- 微软 Exchange Online 已分阶段淘汰 SMTP AUTH 基本认证（2026 年底默认关闭，2027 年初全面强制），必须使用 OAuth 2.0 + SASL `XOAUTH2`。
- 配置步骤：
  1. 在 [Microsoft Entra Admin Center](https://entra.microsoft.com/) 注册多租户应用（支持“任何组织目录中的账户和个人 Microsoft 账户”）。
  2. 添加 **Mobile and desktop applications** 重定向 URI：`http://127.0.0.1`（匹配本地 Loopback PKCE 回调服务）。
  3. 勾选 API 权限：`IMAP.AccessAsUser.All`、`SMTP.Send`、`offline_access`。
  4. 将生成的 `Application (client) ID` 填入客户端 OAuth 配置或编译期默认常量。

## 4. Google Cloud OAuth 2.0 与 CASA Tier 2 安全评估（Gmail）
- 访问 Gmail IMAP/SMTP 所需的 `https://mail.google.com/` 属于受限权限（Restricted Scope）：
  - **测试阶段**：在 Google Cloud Console 配置 OAuth 同意屏幕为「测试中」，最多添加 100 名测试用户即可免审联调。
  - **公开发布**：需提交 Google OAuth 应用验证（隐私政策页面、演示视频说明权限用途），并完成年度 **CASA Tier 2** 安全评估（通常需预留 4–12 周周期）。
  - 个人小范围使用亦可通过 Google 账号两步验证生成的 **16 位应用专用密码** 直连 `imap.gmail.com:993` / `smtp.gmail.com:465`。

## 5. 国内邮箱与企业邮箱回归验证清单
- [ ] **QQ 邮箱 / 微信绑定邮箱**：验证 16 位授权码登录、30 天/全部同步范围提示。
- [ ] **网易 163 / 126 / yeah.net**：验证登录阶段自动发送 RFC 2971 `IMAP ID` 后 `EXAMINE INBOX` 不再报 `Unsafe Login`。
- [ ] **腾讯企业邮 / 企业微信邮箱**：验证 `imap.exmail.qq.com:993` 客户端专用密码。
- [ ] **阿里企业邮箱**：验证 `imap.qiye.aliyun.com:993` 三方客户端安全密码与自定义企业域名。
- [ ] **离线容错与后台驻留**：断网发送邮件验证自动进入待发队列并点击「重试」发出；点击窗口关闭按钮验证隐藏至 Windows 系统托盘且 `IMAP IDLE` 持续触发桌面通知。
