use std::sync::Arc;
use std::time::Duration;

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use chrono::Utc;
use lettre::message::{header::ContentType, Attachment, MultiPart, SinglePart};
use lettre::transport::smtp::authentication::{Credentials, Mechanism};
use lettre::{AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor};
use mail_parser::{MessageParser, MimeHeaders};
use rustls::pki_types::ServerName;
use rustls::{ClientConfig, RootCertStore};
use sha2::{Digest, Sha256};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;
use tokio::time::timeout;
use tokio_rustls::TlsConnector;
use uuid::Uuid;

use crate::models::{
    Account, AttachmentMeta, AuthMethod, EmailMessage, IdleNotification, SendMailRequest,
};
use crate::oauth::build_xoauth2_token;
use crate::{MailError, Result};

pub struct ExtractedAttachment {
    pub filename: String,
    pub content_type: String,
    pub bytes: Vec<u8>,
}

pub struct ParsedEmailBundle {
    pub message: EmailMessage,
    pub attachments: Vec<ExtractedAttachment>,
}

/// 剥离中英文回复/转发前缀（Re:/Fwd:/回复:/转发:），用于无 References 头时的会话归并
pub fn normalize_subject_for_thread(subject: &str) -> String {
    let mut s = subject.trim().to_string();
    loop {
        let lower = s.to_lowercase();
        let stripped = if lower.starts_with("re:") {
            Some(s[3..].trim_start())
        } else if lower.starts_with("fwd:") {
            Some(s[4..].trim_start())
        } else if lower.starts_with("fw:") {
            Some(s[3..].trim_start())
        } else if s.starts_with("回复:") || s.starts_with("回复：") {
            Some(s.trim_start_matches("回复:").trim_start_matches("回复：").trim_start())
        } else if s.starts_with("转发:") || s.starts_with("转发：") {
            Some(s.trim_start_matches("转发:").trim_start_matches("转发：").trim_start())
        } else {
            None
        };
        match stripped {
            Some(next) if next.len() < s.len() => s = next.to_string(),
            _ => break,
        }
    }
    s.to_lowercase()
}

fn compute_thread_id(
    references_root: Option<&str>,
    in_reply_to: Option<&str>,
    message_id: Option<&str>,
    subject: &str,
) -> String {
    if let Some(root) = references_root.filter(|s| !s.trim().is_empty()) {
        return format!("ref:{}", root.trim());
    }
    if let Some(reply) = in_reply_to.filter(|s| !s.trim().is_empty()) {
        return format!("ref:{}", reply.trim());
    }
    let norm = normalize_subject_for_thread(subject);
    if !norm.is_empty() && norm != "(无主题)" {
        let hash = Sha256::digest(norm.as_bytes());
        return format!("subj:{:x}", hash)[..21].to_string();
    }
    if let Some(mid) = message_id {
        return format!("ref:{}", mid.trim());
    }
    format!("solo:{}", Uuid::new_v4())
}

fn build_tls_connector() -> TlsConnector {
    let mut roots = RootCertStore::empty();
    roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    #[allow(deprecated)]
    let config = ClientConfig::builder_with_provider(Arc::new(
        rustls::crypto::ring::default_provider(),
    ))
    .with_safe_default_protocol_versions()
    .expect("valid TLS protocol versions")
    .with_root_certificates(roots)
    .with_no_client_auth();
    TlsConnector::from(Arc::new(config))
}

struct ImapSession {
    reader: BufReader<tokio::io::ReadHalf<tokio_rustls::client::TlsStream<TcpStream>>>,
    writer: tokio::io::WriteHalf<tokio_rustls::client::TlsStream<TcpStream>>,
    tag_seq: u32,
}

impl ImapSession {
    async fn connect(host: &str, port: u16) -> Result<Self> {
        let tcp = TcpStream::connect((host, port)).await?;
        let connector = build_tls_connector();
        let server_name = ServerName::try_from(host.to_string())
            .map_err(|_| MailError::Tls(format!("无效的主机名: {}", host)))?;
        let tls = connector
            .connect(server_name, tcp)
            .await
            .map_err(|e| MailError::Tls(e.to_string()))?;
        let (r, w) = tokio::io::split(tls);
        let mut session = Self {
            reader: BufReader::new(r),
            writer: w,
            tag_seq: 0,
        };
        let mut greeting = String::new();
        session.reader.read_line(&mut greeting).await?;
        if !greeting.starts_with("* OK") {
            return Err(MailError::Imap(format!(
                "异常的服务端欢迎语: {}",
                greeting.trim()
            )));
        }
        Ok(session)
    }

    async fn command(&mut self, cmd: &str) -> Result<Vec<String>> {
        self.tag_seq += 1;
        let tag = format!("A{:04}", self.tag_seq);
        let wire = format!("{} {}\r\n", tag, cmd);
        self.writer.write_all(wire.as_bytes()).await?;
        self.writer.flush().await?;

        let mut lines = Vec::new();
        loop {
            let mut line = String::new();
            let n = self.reader.read_line(&mut line).await?;
            if n == 0 {
                return Err(MailError::Imap("IMAP 连接意外断开".into()));
            }
            if line.starts_with(&tag) {
                let status = line[tag.len()..].trim();
                if status.starts_with("OK") {
                    break;
                }
                return Err(MailError::Imap(format!(
                    "命令失败 [{}]: {}",
                    cmd.split_whitespace().next().unwrap_or(""),
                    status
                )));
            }
            lines.push(line);
        }
        Ok(lines)
    }

    async fn login(&mut self, account: &Account, secret: &str) -> Result<()> {
        match account.auth_method {
            AuthMethod::OAuth2 => {
                let xoauth = build_xoauth2_token(&account.email, secret);
                self.command(&format!("AUTHENTICATE XOAUTH2 {}", xoauth))
                    .await?;
            }
            AuthMethod::AuthCode | AuthMethod::Password => {
                let cmd = format!("LOGIN {} {}", quote_imap(&account.email), quote_imap(secret));
                self.command(&cmd).await?;
            }
        }

        if account.requires_imap_id {
            let _ = self
                .command(
                    r#"ID ("name" "Q-Email" "version" "0.3.0" "vendor" "Q-Email" "contact" "dev@q-email.local")"#,
                )
                .await;
        }
        Ok(())
    }

    async fn select_inbox_exists(&mut self) -> Result<usize> {
        let select_lines = self.command("SELECT INBOX").await?;
        Ok(parse_exists_count(&select_lines).unwrap_or(0))
    }

    async fn select_folder_exists(&mut self, remote_name: &str) -> Result<usize> {
        let select_lines = self
            .command(&format!("SELECT {}", quote_imap(remote_name)))
            .await?;
        Ok(parse_exists_count(&select_lines).unwrap_or(0))
    }

    async fn discover_sent_folder(&mut self) -> Result<Option<String>> {
        let lines = self.command(r#"LIST "" "*""#).await?;
        Ok(find_sent_mailbox_in_list(&lines))
    }

    async fn fetch_recent_inbox(
        &mut self,
        account: &Account,
        limit: usize,
    ) -> Result<Vec<ParsedEmailBundle>> {
        let exists = self.select_inbox_exists().await?;
        if exists == 0 {
            return Ok(vec![]);
        }

        let start = exists.saturating_sub(limit).saturating_add(1).max(1);
        self.fetch_inbox_range(account, start, exists).await
    }

    async fn fetch_inbox_range(
        &mut self,
        account: &Account,
        start: usize,
        end: usize,
    ) -> Result<Vec<ParsedEmailBundle>> {
        if start == 0 || end < start {
            return Ok(vec![]);
        }
        let range = format!("{}:{}", start, end);

        self.tag_seq += 1;
        let tag = format!("A{:04}", self.tag_seq);
        let wire = format!("{} FETCH {} (UID FLAGS BODY.PEEK[])\r\n", tag, range);
        self.writer.write_all(wire.as_bytes()).await?;
        self.writer.flush().await?;

        let mut bundles = Vec::new();
        let mut fallback_idx = start;

        loop {
            let mut header_bytes = Vec::new();
            let n = self.reader.read_until(b'\n', &mut header_bytes).await?;
            if n == 0 {
                return Err(MailError::Imap("IMAP 连接在 FETCH 期间意外断开".into()));
            }
            let header_line = String::from_utf8_lossy(&header_bytes);
            if header_line.starts_with(&tag) {
                let status = header_line[tag.len()..].trim();
                if status.starts_with("OK") {
                    break;
                }
                return Err(MailError::Imap(format!("FETCH 失败: {}", status)));
            }

            if !header_line.starts_with("* ") || !header_line.contains("FETCH") {
                continue;
            }

            if let Some(lit_len) = parse_literal_len(&header_line) {
                let mut mime_bytes = vec![0u8; lit_len];
                self.reader.read_exact(&mut mime_bytes).await?;

                // 读取字面量后面的收尾元数据行（部分服务器将 FLAGS/UID 放在 BODY[] 之后）
                let mut trailer_bytes = Vec::new();
                let _ = self.reader.read_until(b'\n', &mut trailer_bytes).await?;
                let trailer_line = String::from_utf8_lossy(&trailer_bytes);
                let combined_meta = format!("{} {}", header_line, trailer_line);

                let uid = extract_uid(&combined_meta).unwrap_or(fallback_idx as i64);
                fallback_idx += 1;
                if combined_meta.to_ascii_lowercase().contains("\\deleted") {
                    continue;
                }
                let is_read = combined_meta.contains("\\Seen");
                let is_starred = combined_meta.contains("\\Flagged");

                bundles.push(parse_raw_mime_with_attachments(
                    account,
                    uid,
                    is_read,
                    is_starred,
                    &mime_bytes,
                ));
            }
        }
        Ok(bundles)
    }

    async fn store_flags(
        &mut self,
        uid: i64,
        add_flags: &[&str],
        remove_flags: &[&str],
    ) -> Result<()> {
        self.command("SELECT INBOX").await?;
        if !add_flags.is_empty() {
            let cmd = format!(
                "UID STORE {} +FLAGS.SILENT ({})",
                uid,
                add_flags.join(" ")
            );
            self.command(&cmd).await?;
        }
        if !remove_flags.is_empty() {
            let cmd = format!(
                "UID STORE {} -FLAGS.SILENT ({})",
                uid,
                remove_flags.join(" ")
            );
            self.command(&cmd).await?;
        }
        Ok(())
    }

    async fn idle_once(&mut self, wait_secs: u64) -> Result<IdleNotification> {
        self.command("SELECT INBOX").await?;
        self.tag_seq += 1;
        let tag = format!("A{:04}", self.tag_seq);
        self.writer
            .write_all(format!("{} IDLE\r\n", tag).as_bytes())
            .await?;
        self.writer.flush().await?;

        let mut continuation = String::new();
        self.reader.read_line(&mut continuation).await?;
        if !continuation.starts_with('+') {
            return Err(MailError::Imap(format!(
                "服务端不支持 IDLE 推送: {}",
                continuation.trim()
            )));
        }

        let mut result = IdleNotification::Timeout;
        let wait_result = timeout(Duration::from_secs(wait_secs), async {
            loop {
                let mut line = String::new();
                let n = self.reader.read_line(&mut line).await?;
                if n == 0 {
                    return Err(MailError::Imap("IDLE 连接断开".into()));
                }
                if let Some(cnt) = parse_exists_line(&line) {
                    return Ok(IdleNotification::NewMail { exists: cnt });
                }
            }
        })
        .await;

        if let Ok(inner) = wait_result {
            result = inner?;
        }

        self.writer.write_all(b"DONE\r\n").await?;
        self.writer.flush().await?;
        loop {
            let mut line = String::new();
            let n = self.reader.read_line(&mut line).await?;
            if n == 0 || line.starts_with(&tag) {
                break;
            }
        }
        Ok(result)
    }

    async fn logout(&mut self) {
        let _ = self.command("LOGOUT").await;
    }
}

/// 从 `LIST "" "*"` 返回行中提取末尾的邮箱文件夹名称（支持带引号与不带引号）
fn extract_list_mailbox_name(line: &str) -> Option<String> {
    let trimmed = line.trim();
    if !trimmed.starts_with("* LIST ") {
        return None;
    }
    if let Some(without_end_quote) = trimmed.strip_suffix('"') {
        let start = without_end_quote.rfind('"')?;
        return Some(without_end_quote[start + 1..].to_string());
    }
    trimmed.split_whitespace().last().map(|s| s.to_string())
}

/// 优先按 RFC 6154 `\Sent` 属性识别“已发送”文件夹，其次匹配国内外常见名称
fn find_sent_mailbox_in_list(lines: &[String]) -> Option<String> {
    for line in lines {
        if line.contains("\\Sent") || line.to_ascii_lowercase().contains("\\sent") {
            if let Some(name) = extract_list_mailbox_name(line) {
                return Some(name);
            }
        }
    }
    let candidates = [
        "Sent Messages",
        "Sent Items",
        "Sent",
        "[Gmail]/Sent Mail",
        "&XfJT0ZAB-",
        "已发送",
    ];
    let names: Vec<String> = lines
        .iter()
        .filter_map(|l| extract_list_mailbox_name(l))
        .collect();
    for cand in candidates {
        if let Some(found) = names.iter().find(|n| n.eq_ignore_ascii_case(cand)) {
            return Some(found.clone());
        }
    }
    None
}

fn parse_exists_count(lines: &[String]) -> Option<usize> {
    lines.iter().find_map(|l| parse_exists_line(l))
}

fn parse_exists_line(line: &str) -> Option<usize> {
    let parts: Vec<&str> = line.split_whitespace().collect();
    if parts.len() >= 3 && parts[0] == "*" && parts[2].eq_ignore_ascii_case("EXISTS") {
        parts[1].parse::<usize>().ok()
    } else {
        None
    }
}

fn quote_imap(input: &str) -> String {
    let escaped = input.replace('\\', "\\\\").replace('"', "\\\"");
    format!("\"{}\"", escaped)
}

/// 解析 IMAP FETCH 响应行末尾的字面量字节长度，例如 `... BODY[] {12345}\r\n`
fn parse_literal_len(line: &str) -> Option<usize> {
    let trimmed = line.trim_end_matches(|c| c == '\r' || c == '\n');
    let without_brace = trimmed.strip_suffix('}')?;
    let start = without_brace.rfind('{')?;
    without_brace[start + 1..].parse::<usize>().ok()
}

fn extract_uid(meta: &str) -> Option<i64> {
    let upper = meta.to_ascii_uppercase();
    let idx = upper.find("UID ")?;
    meta[idx + 4..]
        .trim_start()
        .split(|c: char| !c.is_ascii_digit())
        .next()?
        .parse::<i64>()
        .ok()
}

pub fn parse_raw_mime_with_attachments(
    account: &Account,
    uid: i64,
    is_read: bool,
    is_starred: bool,
    raw: &[u8],
) -> ParsedEmailBundle {
    let parser = MessageParser::default();
    if let Some(parsed) = parser.parse(raw) {
        let subject = parsed.subject().unwrap_or("(无主题)").to_string();
        let (from_name, from_email) = parsed
            .from()
            .and_then(|addrs| addrs.first())
            .map(|a| {
                let email = a.address().unwrap_or("unknown@local").to_string();
                let name = a
                    .name()
                    .map(|n| n.to_string())
                    .unwrap_or_else(|| email.clone());
                (name, email)
            })
            .unwrap_or_else(|| ("未知发件人".into(), "unknown@local".into()));

        let to_recipients = parsed
            .to()
            .map(|list| {
                list.iter()
                    .filter_map(|a| a.address())
                    .collect::<Vec<_>>()
                    .join(", ")
            })
            .unwrap_or_else(|| account.email.clone());

        let cc_recipients = parsed
            .cc()
            .map(|list| {
                list.iter()
                    .filter_map(|a| a.address())
                    .collect::<Vec<_>>()
                    .join(", ")
            })
            .unwrap_or_default();

        let body_text = parsed.body_text(0).map(|c| c.into_owned()).unwrap_or_default();
        let body_html = parsed.body_html(0).map(|c| c.into_owned());
        let snippet: String = body_text
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .chars()
            .take(140)
            .collect();

        let mut meta_list = Vec::new();
        let mut extracted = Vec::new();
        for att in parsed.attachments() {
            let filename = att
                .attachment_name()
                .unwrap_or("attachment.bin")
                .to_string();
            let content_type = att
                .content_type()
                .map(|ct| format!("{}/{}", ct.ctype(), ct.subtype().unwrap_or("octet-stream")))
                .unwrap_or_else(|| "application/octet-stream".into());
            let bytes = att.contents().to_vec();
            meta_list.push(AttachmentMeta {
                filename: filename.clone(),
                content_type: content_type.clone(),
                size_bytes: bytes.len(),
            });
            extracted.push(ExtractedAttachment {
                filename,
                content_type,
                bytes,
            });
        }

        let date_iso = parsed
            .date()
            .map(|d| d.to_rfc3339())
            .unwrap_or_else(|| Utc::now().to_rfc3339());

        let message_id_header = parsed.message_id().map(|s| s.to_string());
        let references_root = parsed
            .references()
            .as_text_list()
            .and_then(|list| list.first().map(|s| s.to_string()));
        let in_reply_to = parsed.in_reply_to().as_text();
        let thread_id = compute_thread_id(
            references_root.as_deref(),
            in_reply_to,
            message_id_header.as_deref(),
            &subject,
        );

        return ParsedEmailBundle {
            message: EmailMessage {
                id: Uuid::new_v4().to_string(),
                account_id: account.id.clone(),
                folder_role: "inbox".into(),
                uid,
                message_id_header,
                thread_id,
                subject,
                from_name,
                from_email,
                to_recipients,
                cc_recipients,
                snippet,
                body_text,
                body_html,
                date_iso,
                is_read,
                is_starred,
                has_attachments: !meta_list.is_empty(),
                attachments: meta_list,
            },
            attachments: extracted,
        };
    }

    ParsedEmailBundle {
        message: EmailMessage {
            id: Uuid::new_v4().to_string(),
            account_id: account.id.clone(),
            folder_role: "inbox".into(),
            uid,
            message_id_header: None,
            thread_id: format!("{}-{}", account.id, uid),
            subject: "(报文解析降级)".into(),
            from_name: "未知发件人".into(),
            from_email: "unknown@local".into(),
            to_recipients: account.email.clone(),
            cc_recipients: String::new(),
            snippet: String::from_utf8_lossy(raw).chars().take(120).collect(),
            body_text: String::from_utf8_lossy(raw).into_owned(),
            body_html: None,
            date_iso: Utc::now().to_rfc3339(),
            is_read,
            is_starred,
            has_attachments: false,
            attachments: vec![],
        },
        attachments: vec![],
    }
}

pub async fn test_imap_connection(account: &Account, secret: &str) -> Result<()> {
    let mut session = ImapSession::connect(&account.imap_host, account.imap_port).await?;
    session.login(account, secret).await?;
    session.command("SELECT INBOX").await?;
    session.logout().await;
    Ok(())
}

pub async fn sync_inbox_with_attachments(
    account: &Account,
    secret: &str,
    limit: usize,
) -> Result<Vec<ParsedEmailBundle>> {
    let mut session = ImapSession::connect(&account.imap_host, account.imap_port).await?;
    session.login(account, secret).await?;
    let bundles = session.fetch_recent_inbox(account, limit).await?;
    session.logout().await;
    Ok(bundles)
}

/// 获取收件箱总邮件数（用于全量历史分批同步）
pub async fn get_inbox_total_count(account: &Account, secret: &str) -> Result<usize> {
    let mut session = ImapSession::connect(&account.imap_host, account.imap_port).await?;
    session.login(account, secret).await?;
    let total = session.select_inbox_exists().await;
    session.logout().await;
    total
}

/// 按序号区间分批拉取收件箱邮件 [start, end]（1-indexed，含端点）
pub async fn sync_inbox_range(
    account: &Account,
    secret: &str,
    start: usize,
    end: usize,
) -> Result<Vec<ParsedEmailBundle>> {
    let mut session = ImapSession::connect(&account.imap_host, account.imap_port).await?;
    session.login(account, secret).await?;
    let _ = session.select_inbox_exists().await?;
    let bundles = session.fetch_inbox_range(account, start, end).await;
    session.logout().await;
    bundles
}

/// 自动识别远端“已发送”文件夹（RFC 6154 `\Sent` 或常见中英文名称）并拉取最近邮件
pub async fn sync_sent_with_attachments(
    account: &Account,
    secret: &str,
    limit: usize,
) -> Result<Vec<ParsedEmailBundle>> {
    let mut session = ImapSession::connect(&account.imap_host, account.imap_port).await?;
    session.login(account, secret).await?;
    let Some(sent_name) = session.discover_sent_folder().await? else {
        session.logout().await;
        return Ok(vec![]);
    };
    let exists = match session.select_folder_exists(&sent_name).await {
        Ok(cnt) => cnt,
        Err(_) => {
            session.logout().await;
            return Ok(vec![]);
        }
    };
    if exists == 0 {
        session.logout().await;
        return Ok(vec![]);
    }
    let start = exists.saturating_sub(limit).saturating_add(1).max(1);
    let mut bundles = session.fetch_inbox_range(account, start, exists).await?;
    for bundle in &mut bundles {
        bundle.message.folder_role = "sent".into();
        bundle.message.is_read = true;
    }
    session.logout().await;
    Ok(bundles)
}

fn find_folder_in_list_by_role(lines: &[String], role: &str) -> Option<String> {
    let (attr, candidates): (&str, &[&str]) = match role {
        "sent" => return find_sent_mailbox_in_list(lines),
        "drafts" => ("\\Drafts", &["Drafts", "[Gmail]/Drafts", "&g0l6P3ux-", "草稿箱"]),
        "trash" => ("\\Trash", &["Deleted Messages", "Deleted Items", "Trash", "[Gmail]/Trash", "&XfJSIJZk-", "已删除"]),
        "junk" => ("\\Junk", &["Junk", "Spam", "[Gmail]/Spam", "&V4NXPpCuTvY-", "垃圾邮件"]),
        _ => return None,
    };
    let attr_lower = attr.to_ascii_lowercase();
    for line in lines {
        if line.to_ascii_lowercase().contains(&attr_lower) {
            if let Some(name) = extract_list_mailbox_name(line) {
                return Some(name);
            }
        }
    }
    let names: Vec<String> = lines
        .iter()
        .filter_map(|l| extract_list_mailbox_name(l))
        .collect();
    for cand in candidates {
        if let Some(found) = names.iter().find(|n| n.eq_ignore_ascii_case(cand)) {
            return Some(found.clone());
        }
    }
    None
}

/// 获取远端 IMAP 全部文件夹列表（用于自定义文件夹浏览）
pub async fn list_remote_folders(account: &Account, secret: &str) -> Result<Vec<String>> {
    let mut session = ImapSession::connect(&account.imap_host, account.imap_port).await?;
    session.login(account, secret).await?;
    let lines = session.command(r#"LIST "" "*""#).await?;
    session.logout().await;
    let mut out = Vec::new();
    for l in lines {
        if let Some(name) = extract_list_mailbox_name(&l) {
            if !out.contains(&name) {
                out.push(name);
            }
        }
    }
    Ok(out)
}

/// 同步指定角色文件夹（drafts / trash / junk）或远端自定义文件夹名
pub async fn sync_folder_by_role(
    account: &Account,
    secret: &str,
    folder_role: &str,
    limit: usize,
) -> Result<Vec<ParsedEmailBundle>> {
    let mut session = ImapSession::connect(&account.imap_host, account.imap_port).await?;
    session.login(account, secret).await?;
    let lines = session.command(r#"LIST "" "*""#).await?;
    let Some(remote_name) = find_folder_in_list_by_role(&lines, folder_role) else {
        session.logout().await;
        return Ok(vec![]);
    };
    let exists = match session.select_folder_exists(&remote_name).await {
        Ok(c) => c,
        Err(_) => {
            session.logout().await;
            return Ok(vec![]);
        }
    };
    if exists == 0 {
        session.logout().await;
        return Ok(vec![]);
    }
    let start = exists.saturating_sub(limit).saturating_add(1).max(1);
    let mut bundles = session.fetch_inbox_range(account, start, exists).await?;
    for b in &mut bundles {
        b.message.folder_role = folder_role.into();
    }
    session.logout().await;
    Ok(bundles)
}

/// 获取远端“已发送”文件夹总封数（支持全量分批同步）
pub async fn get_sent_total_count(account: &Account, secret: &str) -> Result<Option<(String, usize)>> {
    let mut session = ImapSession::connect(&account.imap_host, account.imap_port).await?;
    session.login(account, secret).await?;
    let Some(sent_name) = session.discover_sent_folder().await? else {
        session.logout().await;
        return Ok(None);
    };
    let exists = session.select_folder_exists(&sent_name).await.unwrap_or(0);
    session.logout().await;
    Ok(Some((sent_name, exists)))
}

/// 按序号区间分批拉取远端“已发送”文件夹邮件
pub async fn sync_sent_range(
    account: &Account,
    secret: &str,
    remote_name: &str,
    start: usize,
    end: usize,
) -> Result<Vec<ParsedEmailBundle>> {
    let mut session = ImapSession::connect(&account.imap_host, account.imap_port).await?;
    session.login(account, secret).await?;
    let _ = session.select_folder_exists(remote_name).await?;
    let mut bundles = session.fetch_inbox_range(account, start, end).await?;
    for b in &mut bundles {
        b.message.folder_role = "sent".into();
        b.message.is_read = true;
    }
    session.logout().await;
    Ok(bundles)
}

/// 快速仅同步邮件头（不拉取大附件），提升大邮箱首屏速度
pub async fn sync_inbox_headers_only(
    account: &Account,
    secret: &str,
    limit: usize,
) -> Result<Vec<ParsedEmailBundle>> {
    let mut session = ImapSession::connect(&account.imap_host, account.imap_port).await?;
    session.login(account, secret).await?;
    let exists = session.select_inbox_exists().await?;
    if exists == 0 {
        session.logout().await;
        return Ok(vec![]);
    }
    let start = exists.saturating_sub(limit).saturating_add(1).max(1);
    let range = format!("{}:{}", start, exists);
    session.tag_seq += 1;
    let tag = format!("A{:04}", session.tag_seq);
    let wire = format!("{} FETCH {} (UID FLAGS BODY.PEEK[HEADER])\r\n", tag, range);
    session.writer.write_all(wire.as_bytes()).await?;
    session.writer.flush().await?;
    let mut bundles = Vec::new();
    let mut fallback_idx = start;
    loop {
        let mut header_bytes = Vec::new();
        let n = session.reader.read_until(b'\n', &mut header_bytes).await?;
        if n == 0 {
            break;
        }
        let header_line = String::from_utf8_lossy(&header_bytes);
        if header_line.starts_with(&tag) {
            break;
        }
        if !header_line.starts_with("* ") || !header_line.contains("FETCH") {
            continue;
        }
        if let Some(lit_len) = parse_literal_len(&header_line) {
            let mut raw = vec![0u8; lit_len];
            session.reader.read_exact(&mut raw).await?;
            let mut trailer = Vec::new();
            let _ = session.reader.read_until(b'\n', &mut trailer).await?;
            let meta = format!("{} {}", header_line, String::from_utf8_lossy(&trailer));
            let uid = extract_uid(&meta).unwrap_or(fallback_idx as i64);
            fallback_idx += 1;
            if meta.to_ascii_lowercase().contains("\\deleted") {
                continue;
            }
            let is_read = meta.contains("\\Seen");
            let is_starred = meta.contains("\\Flagged");
            let mut bundle = parse_raw_mime_with_attachments(account, uid, is_read, is_starred, &raw);
            if bundle.message.body_text.trim().is_empty() {
                bundle.message.body_text = "[快速同步仅拉取邮件头，点击同步可获取完整正文与附件]".into();
                bundle.message.snippet = bundle.message.body_text.clone();
            }
            bundles.push(bundle);
        }
    }
    session.logout().await;
    Ok(bundles)
}

/// 按文件夹角色（inbox/sent/drafts/trash/junk/自定义文件夹）批量从远端 IMAP 邮箱永久删除邮件
/// 兼容 Gmail（先移入 Trash 再清除）、阿里/QQ/163/Outlook（UID STORE +FLAGS (\Deleted) + UID EXPUNGE + EXPUNGE + CLOSE）
pub async fn delete_remote_messages(
    account: &Account,
    secret: &str,
    items: &[(String, i64)],
) -> Result<usize> {
    let mut by_role: std::collections::BTreeMap<String, Vec<i64>> =
        std::collections::BTreeMap::new();
    for (role, uid) in items {
        // 过滤本地草稿/本地发送生成的毫秒级伪 UID（超过 32 位 IMAP UID 上限）
        if *uid > 0 && *uid <= u32::MAX as i64 {
            let entry = by_role.entry(role.clone()).or_default();
            if !entry.contains(uid) {
                entry.push(*uid);
            }
        }
    }
    if by_role.is_empty() {
        return Ok(0);
    }

    let mut session = ImapSession::connect(&account.imap_host, account.imap_port).await?;
    session.login(account, secret).await?;

    let is_gmail = account.imap_host.to_ascii_lowercase().contains("gmail");
    let needs_list = is_gmail || by_role.keys().any(|r| !r.eq_ignore_ascii_case("inbox"));
    let list_lines = if needs_list {
        session.command(r#"LIST "" "*""#).await.unwrap_or_default()
    } else {
        Vec::new()
    };
    let gmail_trash = if is_gmail {
        find_folder_in_list_by_role(&list_lines, "trash")
    } else {
        None
    };

    let mut deleted_count = 0usize;
    for (role, uids) in by_role {
        let remote_folder = if role.eq_ignore_ascii_case("inbox") {
            Some("INBOX".to_string())
        } else if let Some(found) = find_folder_in_list_by_role(&list_lines, &role) {
            Some(found)
        } else {
            list_lines
                .iter()
                .filter_map(|l| extract_list_mailbox_name(l))
                .find(|n| n.eq_ignore_ascii_case(&role))
        };

        let Some(folder_name) = remote_folder else {
            continue;
        };
        if session.select_folder_exists(&folder_name).await.is_err() {
            continue;
        }
        for chunk in uids.chunks(100) {
            let uid_set = chunk
                .iter()
                .map(|u| u.to_string())
                .collect::<Vec<_>>()
                .join(",");

            // Gmail 在 INBOX/Sent 直接 +FLAGS (\Deleted) 仅归档，需先移入 Trash
            if is_gmail && !role.eq_ignore_ascii_case("trash") {
                if let Some(ref trash_name) = gmail_trash {
                    let move_cmd = format!("UID MOVE {} {}", uid_set, quote_imap(trash_name));
                    if session.command(&move_cmd).await.is_ok() {
                        deleted_count += chunk.len();
                        continue;
                    }
                    let copy_cmd = format!("UID COPY {} {}", uid_set, quote_imap(trash_name));
                    let _ = session.command(&copy_cmd).await;
                }
            }

            let cmd = format!("UID STORE {} +FLAGS (\\Deleted)", uid_set);
            if session.command(&cmd).await.is_ok() {
                deleted_count += chunk.len();
            }
            // 同时尝试 RFC 4315 UID EXPUNGE
            let _ = session.command(&format!("UID EXPUNGE {}", uid_set)).await;
        }
        let _ = session.command("EXPUNGE").await;
        let _ = session.command("CLOSE").await;
    }

    session.logout().await;
    Ok(deleted_count)
}

/// 远端删除单封收件箱邮件（兼容旧调用方）
pub async fn mark_remote_deleted(account: &Account, secret: &str, uid: i64) -> Result<()> {
    let _ = delete_remote_messages(account, secret, &[("inbox".to_string(), uid)]).await?;
    Ok(())
}

pub async fn idle_wait_once(
    account: &Account,
    secret: &str,
    timeout_secs: u64,
) -> Result<IdleNotification> {
    let mut session = ImapSession::connect(&account.imap_host, account.imap_port).await?;
    session.login(account, secret).await?;
    let note = session.idle_once(timeout_secs).await?;
    session.logout().await;
    Ok(note)
}

/// 将已读 (\Seen) 或星标 (\Flagged) 状态回写至 IMAP 服务器，避免下次同步被覆盖
pub async fn set_imap_flags(
    account: &Account,
    secret: &str,
    uid: i64,
    add_flags: &[&str],
    remove_flags: &[&str],
) -> Result<()> {
    if uid <= 0 {
        return Ok(());
    }
    let mut session = ImapSession::connect(&account.imap_host, account.imap_port).await?;
    session.login(account, secret).await?;
    let res = session.store_flags(uid, add_flags, remove_flags).await;
    session.logout().await;
    res
}

pub async fn send_smtp_email(
    account: &Account,
    secret: &str,
    req: &SendMailRequest,
) -> Result<()> {
    if req.to.is_empty() {
        return Err(MailError::InvalidInput("收件人不能为空".into()));
    }

    let from_email: lettre::Address = account
        .email
        .trim()
        .parse()
        .map_err(|e| MailError::InvalidInput(format!("发件人邮箱格式无效: {}", e)))?;
    let sender_name = account.display_name.trim();
    let from_addr = lettre::message::Mailbox::new(
        if sender_name.is_empty() {
            None
        } else {
            Some(sender_name.to_string())
        },
        from_email,
    );

    let mut builder = Message::builder().from(from_addr).subject(&req.subject);
    for recipient in &req.to {
        let addr = recipient
            .trim()
            .parse()
            .map_err(|e| MailError::InvalidInput(format!("收件人无效 {}: {}", recipient, e)))?;
        builder = builder.to(addr);
    }
    for cc in &req.cc {
        if !cc.trim().is_empty() {
            let addr = cc
                .trim()
                .parse()
                .map_err(|e| MailError::InvalidInput(format!("抄送人无效 {}: {}", cc, e)))?;
            builder = builder.cc(addr);
        }
    }
    for bcc in &req.bcc {
        if !bcc.trim().is_empty() {
            let addr = bcc
                .trim()
                .parse()
                .map_err(|e| MailError::InvalidInput(format!("密送人无效 {}: {}", bcc, e)))?;
            builder = builder.bcc(addr);
        }
    }

    let body_part = if let Some(html) = &req.body_html {
        MultiPart::alternative()
            .singlepart(
                SinglePart::builder()
                    .header(ContentType::TEXT_PLAIN)
                    .body(req.body_text.clone()),
            )
            .singlepart(
                SinglePart::builder()
                    .header(ContentType::TEXT_HTML)
                    .body(html.clone()),
            )
    } else {
        MultiPart::alternative().singlepart(
            SinglePart::builder()
                .header(ContentType::TEXT_PLAIN)
                .body(req.body_text.clone()),
        )
    };

    let email = if req.attachments.is_empty() {
        builder
            .multipart(body_part)
            .map_err(|e| MailError::Smtp(e.to_string()))?
    } else {
        let mut mixed = MultiPart::mixed().multipart(body_part);
        for att in &req.attachments {
            let raw_bytes = STANDARD
                .decode(&att.data_base64)
                .map_err(|e| MailError::InvalidInput(format!("附件 Base64 解码失败: {}", e)))?;
            let ct = ContentType::parse(&att.content_type)
                .unwrap_or_else(|_| ContentType::parse("application/octet-stream").unwrap());
            let part = Attachment::new(att.filename.clone()).body(raw_bytes, ct);
            mixed = mixed.singlepart(part);
        }
        builder
            .multipart(mixed)
            .map_err(|e| MailError::Smtp(e.to_string()))?
    };

    let creds = Credentials::new(account.email.clone(), secret.to_string());
    let mut transport_builder = if account.smtp_starttls {
        AsyncSmtpTransport::<Tokio1Executor>::starttls_relay(&account.smtp_host)
            .map_err(|e| MailError::Smtp(e.to_string()))?
    } else {
        AsyncSmtpTransport::<Tokio1Executor>::relay(&account.smtp_host)
            .map_err(|e| MailError::Smtp(e.to_string()))?
    };
    transport_builder = transport_builder.port(account.smtp_port).credentials(creds);

    if account.auth_method == AuthMethod::OAuth2 {
        transport_builder = transport_builder.authentication(vec![Mechanism::Xoauth2]);
    }

    let mailer = transport_builder.build();
    mailer
        .send(email)
        .await
        .map_err(|e| MailError::Smtp(format!("SMTP 发送失败: {}", e)))?;
    Ok(())
}


/// 读取本地文件为待发送附件（用于桌面端拖拽文件添加附件）
pub fn read_local_file_as_attachment(
    path: &std::path::Path,
) -> Result<crate::models::OutgoingAttachment> {
    let meta = std::fs::metadata(path)
        .map_err(|e| MailError::InvalidInput(format!("无法读取文件信息: {}", e)))?;
    if !meta.is_file() {
        return Err(MailError::InvalidInput("仅支持拖入普通文件，暂不支持文件夹".into()));
    }
    const MAX_BYTES: u64 = 25 * 1024 * 1024;
    if meta.len() > MAX_BYTES {
        return Err(MailError::InvalidInput("单个附件不能超过 25 MB".into()));
    }
    let bytes = std::fs::read(path)
        .map_err(|e| MailError::InvalidInput(format!("读取本地文件失败: {}", e)))?;
    let filename = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("attachment.bin")
        .to_string();
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let content_type = match ext.as_str() {
        "pdf" => "application/pdf",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "txt" | "log" | "md" => "text/plain; charset=utf-8",
        "csv" => "text/csv; charset=utf-8",
        "html" | "htm" => "text/html; charset=utf-8",
        "json" => "application/json",
        "zip" => "application/zip",
        "doc" => "application/msword",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xls" => "application/vnd.ms-excel",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "ppt" => "application/vnd.ms-powerpoint",
        "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "mp4" => "video/mp4",
        "mp3" => "audio/mpeg",
        _ => "application/octet-stream",
    }
    .to_string();
    let data_base64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Ok(crate::models::OutgoingAttachment {
        filename,
        content_type,
        data_base64,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_multipart_mime_with_attachment_payload() {
        let acc = Account {
            id: "acc-1".into(),
            provider_id: "qq".into(),
            display_name: "Me".into(),
            email: "me@qq.com".into(),
            imap_host: "imap.qq.com".into(),
            imap_port: 993,
            smtp_host: "smtp.qq.com".into(),
            smtp_port: 465,
            smtp_starttls: false,
            auth_method: AuthMethod::AuthCode,
            requires_imap_id: false,
            accent_color: "#1D4ED8".into(),
            last_synced_at: None,
            created_at: Utc::now().to_rfc3339(),
        };
        let raw = concat!(
            "From: Alice <alice@163.com>\r\n",
            "To: me@qq.com\r\n",
            "Subject: Report Attached\r\n",
            "MIME-Version: 1.0\r\n",
            "Content-Type: multipart/mixed; boundary=\"B123\"\r\n\r\n",
            "--B123\r\n",
            "Content-Type: text/plain; charset=utf-8\r\n\r\n",
            "Please see attached report.\r\n",
            "--B123\r\n",
            "Content-Type: text/plain; name=\"note.txt\"\r\n",
            "Content-Disposition: attachment; filename=\"note.txt\"\r\n\r\n",
            "Q-Email Phase 2 Attachment!\r\n",
            "--B123--\r\n"
        );
        let bundle = parse_raw_mime_with_attachments(&acc, 77, false, false, raw.as_bytes());
        assert_eq!(bundle.message.subject, "Report Attached");
        assert!(bundle.message.has_attachments);
        assert_eq!(bundle.attachments.len(), 1);
        assert_eq!(bundle.attachments[0].filename, "note.txt");
        assert_eq!(bundle.attachments[0].bytes, b"Q-Email Phase 2 Attachment!");
    }

    #[test]
    fn normalizes_chinese_and_english_reply_subjects() {
        assert_eq!(
            normalize_subject_for_thread("Re: 回复：Fwd: Q4 预算评审"),
            "q4 预算评审"
        );
        let t1 = compute_thread_id(None, None, None, "Q4 预算评审");
        let t2 = compute_thread_id(None, None, None, "回复: Q4 预算评审");
        assert_eq!(t1, t2);
    }

    #[test]
    fn groups_by_references_root_header() {
        let t = compute_thread_id(
            Some("root-123@company.com"),
            Some("mid-456@company.com"),
            Some("mid-789@company.com"),
            "Re: Anything",
        );
        assert_eq!(t, "ref:root-123@company.com");
    }

    #[test]
    fn detects_sent_folder_by_rfc6154_or_common_name() {
        let gmail = vec![
            r#"* LIST (\HasNoChildren) "/" "INBOX""#.to_string(),
            r#"* LIST (\HasNoChildren \Sent) "/" "[Gmail]/Sent Mail""#.to_string(),
        ];
        assert_eq!(
            find_sent_mailbox_in_list(&gmail),
            Some("[Gmail]/Sent Mail".to_string())
        );

        let alimail = vec![
            r#"* LIST (\HasNoChildren) "/" "INBOX""#.to_string(),
            r#"* LIST (\HasNoChildren) "/" "Sent Messages""#.to_string(),
        ];
        assert_eq!(
            find_sent_mailbox_in_list(&alimail),
            Some("Sent Messages".to_string())
        );
    }

    #[test]
    fn parses_imap_fetch_literal_byte_length() {
        assert_eq!(
            parse_literal_len("* 12 FETCH (UID 345 FLAGS (\\Seen) BODY[] {12345}\r\n"),
            Some(12345)
        );
        assert_eq!(parse_literal_len("* 12 FETCH (UID 345)\r\n"), None);
    }

    #[test]
    fn parses_imap_idle_exists_response() {
        assert_eq!(parse_exists_line("* 42 EXISTS\r\n"), Some(42));
        assert_eq!(parse_exists_line("* OK Still here\r\n"), None);
    }
}
