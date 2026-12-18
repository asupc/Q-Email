use std::sync::Arc;

use chrono::Utc;
use lettre::message::{header::ContentType, MultiPart, SinglePart};
use lettre::transport::smtp::authentication::{Credentials, Mechanism};
use lettre::{AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor};
use mail_parser::{MessageParser, MimeHeaders};
use rustls::pki_types::ServerName;
use rustls::{ClientConfig, RootCertStore};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;
use tokio_rustls::TlsConnector;
use uuid::Uuid;

use crate::models::{Account, AttachmentMeta, AuthMethod, EmailMessage, SendMailRequest};
use crate::oauth::build_xoauth2_token;
use crate::{MailError, Result};

/// 构建纯 Rustls TLS 连接器（内置 Mozilla 根证书，零 OpenSSL 依赖）
fn build_tls_connector() -> TlsConnector {
    let mut roots = RootCertStore::empty();
    roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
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
        // 读取服务端 Greeting
        let mut greeting = String::new();
        session.reader.read_line(&mut greeting).await?;
        if !greeting.starts_with("* OK") {
            return Err(MailError::Imap(format!("异常的服务端欢迎语: {}", greeting.trim())));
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
                return Err(MailError::Imap(format!("命令失败 [{}]: {}", cmd.split_whitespace().next().unwrap_or(""), status)));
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
                let cmd = format!(
                    "LOGIN {} {}",
                    quote_imap(&account.email),
                    quote_imap(secret)
                );
                self.command(&cmd).await?;
            }
        }

        // 网易 163/126/yeah.net 强制要求 RFC 2971 IMAP ID，否则 EXAMINE/SELECT 会报 Unsafe Login
        if account.requires_imap_id {
            let _ = self
                .command(
                    r#"ID ("name" "Q-Email" "version" "0.1.0" "vendor" "Q-Email" "contact" "dev@q-email.local")"#,
                )
                .await;
        }
        Ok(())
    }

    async fn fetch_recent_inbox(&mut self, account: &Account, limit: usize) -> Result<Vec<EmailMessage>> {
        let select_lines = self.command("SELECT INBOX").await?;
        let exists = select_lines
            .iter()
            .find_map(|l| {
                let parts: Vec<&str> = l.split_whitespace().collect();
                if parts.len() >= 3 && parts[0] == "*" && parts[2].eq_ignore_ascii_case("EXISTS") {
                    parts[1].parse::<usize>().ok()
                } else {
                    None
                }
            })
            .unwrap_or(0);

        if exists == 0 {
            return Ok(vec![]);
        }

        let start = exists.saturating_sub(limit).saturating_add(1).max(1);
        let range = format!("{}:{}", start, exists);
        let raw_lines = self
            .command(&format!("FETCH {} (UID FLAGS BODY.PEEK[])", range))
            .await?;

        let raw_blob = raw_lines.concat();
        let mut messages = Vec::new();
        for (idx, chunk) in raw_blob.split("* ").enumerate() {
            if !chunk.contains("FETCH") {
                continue;
            }
            if let Some(body_start) = chunk.find("\r\n") {
                let header_meta = &chunk[..body_start];
                let uid = extract_uid(header_meta).unwrap_or((start + idx) as i64);
                let is_read = header_meta.contains("\\Seen");
                let is_starred = header_meta.contains("\\Flagged");
                let mime_bytes = chunk[body_start + 2..].as_bytes();
                let parsed = parse_raw_mime(account, uid, is_read, is_starred, mime_bytes);
                messages.push(parsed);
            }
        }
        Ok(messages)
    }

    async fn logout(&mut self) {
        let _ = self.command("LOGOUT").await;
    }
}

fn quote_imap(input: &str) -> String {
    let escaped = input.replace('\\', "\\\\").replace('"', "\\\"");
    format!("\"{}\"", escaped)
}

fn extract_uid(meta: &str) -> Option<i64> {
    let idx = meta.find("UID ")?;
    meta[idx + 4..]
        .split(|c: char| !c.is_ascii_digit())
        .next()?
        .parse::<i64>()
        .ok()
}

/// 使用 mail-parser 解析多编码（UTF-8/GBK/GB18030）与嵌套附件 MIME 报文
pub fn parse_raw_mime(
    account: &Account,
    uid: i64,
    is_read: bool,
    is_starred: bool,
    raw: &[u8],
) -> EmailMessage {
    let parser = MessageParser::default();
    if let Some(parsed) = parser.parse(raw) {
        let subject = parsed.subject().unwrap_or("(无主题)").to_string();
        let (from_name, from_email) = parsed
            .from()
            .and_then(|addrs| addrs.first())
            .map(|a| {
                let email = a.address().unwrap_or("unknown@local").to_string();
                let name = a.name().map(|n| n.to_string()).unwrap_or_else(|| email.clone());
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

        let attachments: Vec<AttachmentMeta> = parsed
            .attachments()
            .map(|att| AttachmentMeta {
                filename: att.attachment_name().unwrap_or("attachment.bin").to_string(),
                content_type: att
                    .content_type()
                    .map(|ct| format!("{}/{}", ct.ctype(), ct.subtype().unwrap_or("octet-stream")))
                    .unwrap_or_else(|| "application/octet-stream".into()),
                size_bytes: att.len(),
            })
            .collect();

        let date_iso = parsed
            .date()
            .map(|d| d.to_rfc3339())
            .unwrap_or_else(|| Utc::now().to_rfc3339());

        let message_id_header = parsed.message_id().map(|s| s.to_string());
        let thread_id = message_id_header
            .clone()
            .unwrap_or_else(|| format!("{}-{}", account.id, uid));

        return EmailMessage {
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
            has_attachments: !attachments.is_empty(),
            attachments,
        };
    }

    EmailMessage {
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
    }
}

/// 验证账号 IMAP 连接与鉴权是否成功
pub async fn test_imap_connection(account: &Account, secret: &str) -> Result<()> {
    let mut session = ImapSession::connect(&account.imap_host, account.imap_port).await?;
    session.login(account, secret).await?;
    session.command("SELECT INBOX").await?;
    session.logout().await;
    Ok(())
}

/// 同步收件箱最近 N 封邮件
pub async fn sync_inbox(account: &Account, secret: &str, limit: usize) -> Result<Vec<EmailMessage>> {
    let mut session = ImapSession::connect(&account.imap_host, account.imap_port).await?;
    session.login(account, secret).await?;
    let msgs = session.fetch_recent_inbox(account, limit).await?;
    session.logout().await;
    Ok(msgs)
}

/// 通过 lettre 异步 SMTP 发送邮件（支持 TLS 465、STARTTLS 587 及 XOAUTH2/授权码）
pub async fn send_smtp_email(
    account: &Account,
    secret: &str,
    req: &SendMailRequest,
) -> Result<()> {
    if req.to.is_empty() {
        return Err(MailError::InvalidInput("收件人不能为空".into()));
    }

    let from_addr = format!("{} <{}>", account.display_name, account.email)
        .parse()
        .map_err(|e| MailError::InvalidInput(format!("发件人格式无效: {}", e)))?;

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

    let email = if let Some(html) = &req.body_html {
        builder
            .multipart(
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
                    ),
            )
            .map_err(|e| MailError::Smtp(e.to_string()))?
    } else {
        builder
            .header(ContentType::TEXT_PLAIN)
            .body(req.body_text.clone())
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_utf8_mime_correctly() {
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
        let raw = b"From: Alice <alice@163.com>\r\nTo: me@qq.com\r\nSubject: Hello Q-Email\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nWelcome to Q-Email desktop client!";
        let msg = parse_raw_mime(&acc, 42, false, false, raw);
        assert_eq!(msg.subject, "Hello Q-Email");
        assert_eq!(msg.from_email, "alice@163.com");
        assert!(msg.body_text.contains("Welcome to Q-Email"));
    }
}
