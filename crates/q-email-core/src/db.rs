use std::path::Path;
use std::sync::Mutex;

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use uuid::Uuid;

use crate::models::{
    Account, AttachmentBlob, AttachmentMeta, AuthMethod, EmailMessage, Folder, MailRule,
    ContactItem, NewAccountInput, NewRuleInput, OutboxItem, RuleAction, RuleField,
    SaveDraftInput, SavedAttachmentItem, SendMailRequest, UnreadCounts,
};
use crate::{MailError, Result};

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FolderDigest {
    pub total_count: i64,
    pub window_count: i64,
    pub unread_count: i64,
    pub fingerprint: String,
}

pub struct MailDatabase {
    conn: Mutex<Connection>,
}

impl MailDatabase {
    pub fn open<P: AsRef<Path>>(path: P) -> Result<Self> {
        let conn = Connection::open(path)?;
        let db = Self {
            conn: Mutex::new(conn),
        };
        db.init_schema()?;
        Ok(db)
    }

    pub fn open_in_memory() -> Result<Self> {
        let conn = Connection::open_in_memory()?;
        let db = Self {
            conn: Mutex::new(conn),
        };
        db.init_schema()?;
        Ok(db)
    }

    fn init_schema(&self) -> Result<()> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        conn.execute_batch(
            r#"
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;
            PRAGMA temp_store = MEMORY;
            PRAGMA cache_size = -32000;
            PRAGMA busy_timeout = 5000;
            PRAGMA foreign_keys = ON;

            CREATE TABLE IF NOT EXISTS accounts (
                id TEXT PRIMARY KEY,
                provider_id TEXT NOT NULL,
                display_name TEXT NOT NULL,
                email TEXT NOT NULL UNIQUE,
                imap_host TEXT NOT NULL,
                imap_port INTEGER NOT NULL,
                smtp_host TEXT NOT NULL,
                smtp_port INTEGER NOT NULL,
                smtp_starttls INTEGER NOT NULL DEFAULT 0,
                auth_method TEXT NOT NULL,
                requires_imap_id INTEGER NOT NULL DEFAULT 0,
                accent_color TEXT NOT NULL,
                last_synced_at TEXT,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS folders (
                id TEXT PRIMARY KEY,
                account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                name TEXT NOT NULL,
                remote_name TEXT NOT NULL,
                role TEXT NOT NULL,
                UNIQUE(account_id, role)
            );

            CREATE TABLE IF NOT EXISTS messages (
                id TEXT PRIMARY KEY,
                account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                folder_role TEXT NOT NULL,
                uid INTEGER NOT NULL,
                message_id_header TEXT,
                thread_id TEXT NOT NULL,
                subject TEXT NOT NULL,
                from_name TEXT NOT NULL,
                from_email TEXT NOT NULL,
                to_recipients TEXT NOT NULL,
                cc_recipients TEXT NOT NULL DEFAULT '',
                snippet TEXT NOT NULL,
                body_text TEXT NOT NULL,
                body_html TEXT,
                date_iso TEXT NOT NULL,
                is_read INTEGER NOT NULL DEFAULT 0,
                is_starred INTEGER NOT NULL DEFAULT 0,
                has_attachments INTEGER NOT NULL DEFAULT 0,
                attachments_json TEXT NOT NULL DEFAULT '[]',
                UNIQUE(account_id, folder_role, uid)
            );

            CREATE TABLE IF NOT EXISTS attachment_blobs (
                id TEXT PRIMARY KEY,
                message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
                filename TEXT NOT NULL,
                content_type TEXT NOT NULL,
                data BLOB NOT NULL,
                UNIQUE(message_id, filename)
            );

            CREATE TABLE IF NOT EXISTS mail_rules (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                enabled INTEGER NOT NULL DEFAULT 1,
                match_field TEXT NOT NULL,
                contains TEXT NOT NULL,
                action TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS outbox_queue (
                id TEXT PRIMARY KEY,
                account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                payload_json TEXT NOT NULL,
                retry_count INTEGER NOT NULL DEFAULT 0,
                last_error TEXT,
                created_at TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_messages_account_folder_date
                ON messages(account_id, folder_role, date_iso DESC);
            CREATE INDEX IF NOT EXISTS idx_messages_folder_date
                ON messages(folder_role, date_iso DESC);
            CREATE INDEX IF NOT EXISTS idx_messages_starred_date
                ON messages(is_starred, date_iso DESC);
            CREATE INDEX IF NOT EXISTS idx_messages_account_starred_date
                ON messages(account_id, is_starred, date_iso DESC);
            CREATE INDEX IF NOT EXISTS idx_messages_thread
                ON messages(thread_id, date_iso ASC);
            CREATE INDEX IF NOT EXISTS idx_messages_date
                ON messages(date_iso DESC);
            CREATE INDEX IF NOT EXISTS idx_messages_unread
                ON messages(is_read, account_id, folder_role) WHERE is_read = 0;

            CREATE TABLE IF NOT EXISTS app_kv (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS deleted_tombstones (
                account_id TEXT NOT NULL,
                folder_role TEXT NOT NULL,
                uid INTEGER NOT NULL,
                message_id_header TEXT NOT NULL DEFAULT '',
                deleted_at TEXT NOT NULL,
                PRIMARY KEY (account_id, folder_role, uid)
            );
            CREATE INDEX IF NOT EXISTS idx_deleted_tombstones_msgid
                ON deleted_tombstones(account_id, message_id_header);

            CREATE TABLE IF NOT EXISTS saved_attachments (
                id TEXT PRIMARY KEY,
                filename TEXT NOT NULL,
                content_type TEXT NOT NULL,
                size_bytes INTEGER NOT NULL,
                sha256 TEXT NOT NULL,
                source_message_id TEXT,
                source_subject TEXT,
                source_from TEXT,
                note TEXT NOT NULL DEFAULT '',
                saved_at TEXT NOT NULL,
                data BLOB NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_saved_attachments_saved_at
                ON saved_attachments(saved_at DESC);
            CREATE INDEX IF NOT EXISTS idx_saved_attachments_sha256
                ON saved_attachments(sha256);

            CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
                message_pk UNINDEXED,
                subject,
                from_name,
                from_email,
                body_text,
                tokenize='trigram'
            );
            "#,
        )?;
        // 幂等增量列迁移（旧库无痛升级）
        let _ = conn.execute("ALTER TABLE messages ADD COLUMN is_pinned INTEGER NOT NULL DEFAULT 0", []);
        let _ = conn.execute("ALTER TABLE messages ADD COLUMN snoozed_until TEXT", []);
        Ok(())
    }

    pub fn insert_account(&self, input: &NewAccountInput) -> Result<Account> {
        let now = Utc::now().to_rfc3339();
        let id = Uuid::new_v4().to_string();
        let auth_str = auth_to_str(&input.auth_method);

        let conn = self.conn.lock().expect("db mutex poisoned");
        conn.execute(
            r#"
            INSERT INTO accounts (
                id, provider_id, display_name, email, imap_host, imap_port,
                smtp_host, smtp_port, smtp_starttls, auth_method,
                requires_imap_id, accent_color, last_synced_at, created_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, NULL, ?13)
            "#,
            params![
                id,
                input.provider_id,
                input.display_name,
                input.email,
                input.imap_host,
                input.imap_port,
                input.smtp_host,
                input.smtp_port,
                input.smtp_starttls as i32,
                auth_str,
                input.requires_imap_id as i32,
                input.accent_color,
                now
            ],
        )?;

        let default_folders = [
            ("收件箱", "INBOX", "inbox"),
            ("已发送", "Sent", "sent"),
            ("草稿箱", "Drafts", "drafts"),
            ("星标邮件", "Starred", "starred"),
            ("已删除", "Trash", "trash"),
        ];
        for (name, remote, role) in default_folders {
            conn.execute(
                "INSERT INTO folders (id, account_id, name, remote_name, role) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![Uuid::new_v4().to_string(), id, name, remote, role],
            )?;
        }

        Ok(Account {
            id,
            provider_id: input.provider_id.clone(),
            display_name: input.display_name.clone(),
            email: input.email.clone(),
            imap_host: input.imap_host.clone(),
            imap_port: input.imap_port,
            smtp_host: input.smtp_host.clone(),
            smtp_port: input.smtp_port,
            smtp_starttls: input.smtp_starttls,
            auth_method: input.auth_method.clone(),
            requires_imap_id: input.requires_imap_id,
            accent_color: input.accent_color.clone(),
            last_synced_at: None,
            created_at: now,
        })
    }

    pub fn list_accounts(&self) -> Result<Vec<Account>> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let mut stmt = conn.prepare(
            "SELECT id, provider_id, display_name, email, imap_host, imap_port, smtp_host, smtp_port, smtp_starttls, auth_method, requires_imap_id, accent_color, last_synced_at, created_at FROM accounts ORDER BY created_at ASC",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok(Account {
                id: row.get(0)?,
                provider_id: row.get(1)?,
                display_name: row.get(2)?,
                email: row.get(3)?,
                imap_host: row.get(4)?,
                imap_port: row.get::<_, u16>(5)?,
                smtp_host: row.get(6)?,
                smtp_port: row.get::<_, u16>(7)?,
                smtp_starttls: row.get::<_, i32>(8)? != 0,
                auth_method: str_to_auth(&row.get::<_, String>(9)?),
                requires_imap_id: row.get::<_, i32>(10)? != 0,
                accent_color: row.get(11)?,
                last_synced_at: row.get(12)?,
                created_at: row.get(13)?,
            })
        })?;
        let mut out = Vec::new();
        for item in rows {
            out.push(item?);
        }
        Ok(out)
    }

    pub fn get_account(&self, account_id: &str) -> Result<Option<Account>> {
        let list = self.list_accounts()?;
        Ok(list.into_iter().find(|a| a.id == account_id))
    }

    pub fn delete_account(&self, account_id: &str) -> Result<()> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        conn.execute("DELETE FROM accounts WHERE id = ?1", params![account_id])?;
        Ok(())
    }

    pub fn update_account_profile(
        &self,
        account_id: &str,
        display_name: &str,
        email: Option<&str>,
        accent_color: Option<&str>,
    ) -> Result<Account> {
        let trimmed_name = display_name.trim();
        if trimmed_name.is_empty() {
            return Err(MailError::InvalidInput("发件人名称不能为空".into()));
        }
        let next_email = match email.map(str::trim).filter(|s| !s.is_empty()) {
            Some(addr) => {
                if !addr.contains('@') {
                    return Err(MailError::InvalidInput("发件人邮箱格式无效".into()));
                }
                Some(addr.to_string())
            }
            None => None,
        };
        let next_color = accent_color
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string());

        {
            let conn = self.conn.lock().expect("db mutex poisoned");
            let current = conn
                .query_row(
                    "SELECT email, accent_color FROM accounts WHERE id = ?1",
                    params![account_id],
                    |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
                )
                .optional()?
                .ok_or_else(|| MailError::NotFound("账号不存在".into()))?;

            let final_email = next_email.unwrap_or(current.0);
            let final_color = next_color.unwrap_or(current.1);

            conn.execute(
                "UPDATE accounts SET display_name = ?1, email = ?2, accent_color = ?3 WHERE id = ?4",
                params![trimmed_name, final_email, final_color, account_id],
            )?;
        }

        self.get_account(account_id)?
            .ok_or_else(|| MailError::NotFound("账号不存在".into()))
    }

    pub fn update_last_synced(&self, account_id: &str, iso: &str) -> Result<()> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        conn.execute(
            "UPDATE accounts SET last_synced_at = ?1 WHERE id = ?2",
            params![iso, account_id],
        )?;
        Ok(())
    }

    pub fn list_folders(&self, account_id: &str) -> Result<Vec<Folder>> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let mut stmt = conn.prepare(
            r#"
            SELECT f.id, f.account_id, f.name, f.remote_name, f.role,
                   (SELECT COUNT(*) FROM messages m WHERE m.account_id = f.account_id AND m.folder_role = f.role AND m.is_read = 0) AS unread_cnt,
                   (SELECT COUNT(*) FROM messages m WHERE m.account_id = f.account_id AND m.folder_role = f.role) AS total_cnt
            FROM folders f
            WHERE f.account_id = ?1
            "#,
        )?;
        let rows = stmt.query_map(params![account_id], |row| {
            Ok(Folder {
                id: row.get(0)?,
                account_id: row.get(1)?,
                name: row.get(2)?,
                remote_name: row.get(3)?,
                role: row.get(4)?,
                unread_count: row.get(5)?,
                total_count: row.get(6)?,
            })
        })?;
        let mut out = Vec::new();
        for item in rows {
            out.push(item?);
        }
        Ok(out)
    }

    pub fn upsert_message(&self, msg: &EmailMessage) -> Result<String> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let msg_id_hdr = msg.message_id_header.as_deref().unwrap_or("").trim();
        let tombstoned: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM deleted_tombstones WHERE account_id = ?1 AND ((folder_role = ?2 AND uid = ?3) OR (?4 != '' AND message_id_header = ?4))",
                params![msg.account_id, msg.folder_role, msg.uid, msg_id_hdr],
                |r| r.get(0),
            )
            .unwrap_or(0);
        if tombstoned > 0 {
            return Ok(msg.id.clone());
        }
        // 当真实 IMAP 同步拉回已发送邮件（uid < 1e12）时，清理发信瞬间写入的本地占位记录（uid >= 1e12），避免重复显示两条
        if msg.folder_role == "sent" && msg.uid > 0 && msg.uid < 1_000_000_000_000 {
            let norm_addr = |raw: &str| -> String {
                let first = raw.split(&[',', ';'][..]).next().unwrap_or("").trim();
                if let (Some(l), Some(r)) = (first.find('<'), first.find('>')) {
                    if r > l + 1 {
                        return first[l + 1..r].trim().to_ascii_lowercase();
                    }
                }
                first.to_ascii_lowercase()
            };
            let target_to = norm_addr(&msg.to_recipients);
            let target_ts = chrono::DateTime::parse_from_rfc3339(&msg.date_iso)
                .ok()
                .map(|d| d.timestamp());
            let mut dup_ids: Vec<String> = Vec::new();
            if let Ok(mut stmt) = conn.prepare(
                "SELECT id, to_recipients, date_iso FROM messages WHERE account_id = ?1 AND folder_role = 'sent' AND uid >= 1000000000000 AND subject = ?2",
            ) {
                if let Ok(rows) = stmt.query_map(params![msg.account_id, msg.subject], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                    ))
                }) {
                    for row in rows.flatten() {
                        let (cand_id, cand_to, cand_date) = row;
                        let to_match = target_to.is_empty()
                            || norm_addr(&cand_to) == target_to
                            || cand_to.to_ascii_lowercase().contains(&target_to);
                        let time_match = match (
                            target_ts,
                            chrono::DateTime::parse_from_rfc3339(&cand_date)
                                .ok()
                                .map(|d| d.timestamp()),
                        ) {
                            (Some(a), Some(b)) => (a - b).abs() <= 900,
                            _ => true,
                        };
                        if to_match && time_match {
                            dup_ids.push(cand_id);
                        }
                    }
                }
            }
            for dup_id in dup_ids {
                let _ = conn.execute("DELETE FROM messages WHERE id = ?1", params![dup_id]);
                let _ = conn.execute(
                    "DELETE FROM messages_fts WHERE message_pk = ?1",
                    params![dup_id],
                );
            }
        }

        let attachments_json =
            serde_json::to_string(&msg.attachments).unwrap_or_else(|_| "[]".to_string());

        conn.execute(
            r#"
            INSERT INTO messages (
                id, account_id, folder_role, uid, message_id_header, thread_id,
                subject, from_name, from_email, to_recipients, cc_recipients,
                snippet, body_text, body_html, date_iso, is_read, is_starred,
                has_attachments, attachments_json
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19)
            ON CONFLICT(account_id, folder_role, uid) DO UPDATE SET
                subject = excluded.subject,
                snippet = excluded.snippet,
                body_text = excluded.body_text,
                body_html = excluded.body_html,
                is_read = excluded.is_read,
                is_starred = excluded.is_starred,
                has_attachments = excluded.has_attachments,
                attachments_json = excluded.attachments_json
            "#,
            params![
                msg.id,
                msg.account_id,
                msg.folder_role,
                msg.uid,
                msg.message_id_header,
                msg.thread_id,
                msg.subject,
                msg.from_name,
                msg.from_email,
                msg.to_recipients,
                msg.cc_recipients,
                msg.snippet,
                msg.body_text,
                msg.body_html,
                msg.date_iso,
                msg.is_read as i32,
                msg.is_starred as i32,
                msg.has_attachments as i32,
                attachments_json
            ],
        )?;

        let persisted_id: String = conn.query_row(
            "SELECT id FROM messages WHERE account_id = ?1 AND folder_role = ?2 AND uid = ?3",
            params![msg.account_id, msg.folder_role, msg.uid],
            |row| row.get(0),
        )?;

        conn.execute(
            "DELETE FROM messages_fts WHERE message_pk = ?1",
            params![persisted_id],
        )?;
        conn.execute(
            "INSERT INTO messages_fts (message_pk, subject, from_name, from_email, body_text) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![persisted_id, msg.subject, msg.from_name, msg.from_email, msg.body_text],
        )?;
        Ok(persisted_id)
    }

    pub fn save_attachment_blob(
        &self,
        message_id: &str,
        filename: &str,
        content_type: &str,
        bytes: &[u8],
    ) -> Result<()> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        conn.execute(
            r#"
            INSERT INTO attachment_blobs (id, message_id, filename, content_type, data)
            VALUES (?1, ?2, ?3, ?4, ?5)
            ON CONFLICT(message_id, filename) DO UPDATE SET
                content_type = excluded.content_type,
                data = excluded.data
            "#,
            params![
                Uuid::new_v4().to_string(),
                message_id,
                filename,
                content_type,
                bytes
            ],
        )?;
        Ok(())
    }

    pub fn get_attachment_blob(
        &self,
        message_id: &str,
        filename: &str,
    ) -> Result<AttachmentBlob> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let row = conn.query_row(
            "SELECT filename, content_type, data FROM attachment_blobs WHERE message_id = ?1 AND filename = ?2",
            params![message_id, filename],
            |r| {
                let fname: String = r.get(0)?;
                let ctype: String = r.get(1)?;
                let data: Vec<u8> = r.get(2)?;
                Ok((fname, ctype, data))
            },
        );
        match row {
            Ok((filename, content_type, data)) => Ok(AttachmentBlob {
                filename,
                content_type,
                data_base64: STANDARD.encode(data),
            }),
            Err(rusqlite::Error::QueryReturnedNoRows) => {
                Err(MailError::NotFound(format!("未找到附件缓存: {}", filename)))
            }
            Err(e) => Err(MailError::Database(e)),
        }
    }

    pub fn get_attachment_bytes(
        &self,
        message_id: &str,
        filename: &str,
    ) -> Result<(String, Vec<u8>)> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let row = conn.query_row(
            "SELECT filename, data FROM attachment_blobs WHERE message_id = ?1 AND filename = ?2",
            params![message_id, filename],
            |r| {
                let fname: String = r.get(0)?;
                let data: Vec<u8> = r.get(1)?;
                Ok((fname, data))
            },
        );
        match row {
            Ok(pair) => Ok(pair),
            Err(rusqlite::Error::QueryReturnedNoRows) => {
                Err(MailError::NotFound(format!("未找到附件缓存: {}", filename)))
            }
            Err(e) => Err(MailError::Database(e)),
        }
    }

    pub fn list_messages(
        &self,
        account_id: Option<&str>,
        folder_role: &str,
        limit: i64,
    ) -> Result<Vec<EmailMessage>> {
        self.list_messages_paged(account_id, folder_role, limit, 0, true)
    }

    /// 分页查询邮件；当 include_body = false 时跳过 body_text / body_html 大字段以极大降低 I/O 与网络体积
    pub fn list_messages_paged(
        &self,
        account_id: Option<&str>,
        folder_role: &str,
        limit: i64,
        offset: i64,
        include_body: bool,
    ) -> Result<Vec<EmailMessage>> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let safe_limit = limit.clamp(1, 5000);
        let safe_offset = offset.max(0);
        let cols = if include_body {
            "id, account_id, folder_role, uid, message_id_header, thread_id, subject, from_name, from_email, to_recipients, cc_recipients, snippet, body_text, body_html, date_iso, is_read, is_starred, has_attachments, attachments_json"
        } else {
            "id, account_id, folder_role, uid, message_id_header, thread_id, subject, from_name, from_email, to_recipients, cc_recipients, snippet, '' AS body_text, NULL AS body_html, date_iso, is_read, is_starred, has_attachments, attachments_json"
        };

        if folder_role == "starred" {
            let sql = match account_id {
                Some(_) => format!(
                    "SELECT {} FROM messages WHERE account_id = ?1 AND is_starred = 1 ORDER BY date_iso DESC, id DESC LIMIT ?2 OFFSET ?3",
                    cols
                ),
                None => format!(
                    "SELECT {} FROM messages WHERE is_starred = 1 ORDER BY date_iso DESC, id DESC LIMIT ?1 OFFSET ?2",
                    cols
                ),
            };
            let mut stmt = conn.prepare(&sql)?;
            let rows = if let Some(aid) = account_id {
                stmt.query_map(params![aid, safe_limit, safe_offset], map_message_row)?
                    .collect::<std::result::Result<Vec<_>, _>>()?
            } else {
                stmt.query_map(params![safe_limit, safe_offset], map_message_row)?
                    .collect::<std::result::Result<Vec<_>, _>>()?
            };
            return Ok(rows);
        }

        let sql = match account_id {
            Some(_) => format!(
                "SELECT {} FROM messages WHERE account_id = ?1 AND folder_role = ?2 ORDER BY date_iso DESC, id DESC LIMIT ?3 OFFSET ?4",
                cols
            ),
            None => format!(
                "SELECT {} FROM messages WHERE folder_role = ?1 ORDER BY date_iso DESC, id DESC LIMIT ?2 OFFSET ?3",
                cols
            ),
        };
        let mut stmt = conn.prepare(&sql)?;
        let rows = if let Some(aid) = account_id {
            stmt.query_map(
                params![aid, folder_role, safe_limit, safe_offset],
                map_message_row,
            )?
            .collect::<std::result::Result<Vec<_>, _>>()?
        } else {
            stmt.query_map(
                params![folder_role, safe_limit, safe_offset],
                map_message_row,
            )?
            .collect::<std::result::Result<Vec<_>, _>>()?
        };
        Ok(rows)
    }

    /// 计算指定文件夹与窗口的轻量级指纹（<1ms），供客户端先比对本地缓存再决定是否拉取邮件列表
    pub fn get_folder_digest(
        &self,
        account_id: Option<&str>,
        folder_role: &str,
        limit: i64,
        offset: i64,
    ) -> Result<FolderDigest> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let safe_limit = limit.clamp(1, 5000);
        let safe_offset = offset.max(0);

        let (total_count, unread_count): (i64, i64) = if folder_role == "starred" {
            match account_id {
                Some(aid) => conn.query_row(
                    "SELECT COUNT(*), COALESCE(SUM(CASE WHEN is_read = 0 THEN 1 ELSE 0 END), 0) FROM messages WHERE account_id = ?1 AND is_starred = 1",
                    params![aid],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )?,
                None => conn.query_row(
                    "SELECT COUNT(*), COALESCE(SUM(CASE WHEN is_read = 0 THEN 1 ELSE 0 END), 0) FROM messages WHERE is_starred = 1",
                    [],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )?,
            }
        } else {
            match account_id {
                Some(aid) => conn.query_row(
                    "SELECT COUNT(*), COALESCE(SUM(CASE WHEN is_read = 0 THEN 1 ELSE 0 END), 0) FROM messages WHERE account_id = ?1 AND folder_role = ?2",
                    params![aid, folder_role],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )?,
                None => conn.query_row(
                    "SELECT COUNT(*), COALESCE(SUM(CASE WHEN is_read = 0 THEN 1 ELSE 0 END), 0) FROM messages WHERE folder_role = ?1",
                    params![folder_role],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )?,
            }
        };

        let mut hash: u64 = 0xcbf29ce484222325;
        let mut window_count: i64 = 0;
        let mut feed_row = |id: String,
                            is_read: i32,
                            is_starred: i32,
                            role: String,
                            date_iso: String,
                            has_att: i32| {
            let line = format!(
                "{}|{}|{}|{}|{}|{}\n",
                id,
                if is_read != 0 { 1 } else { 0 },
                if is_starred != 0 { 1 } else { 0 },
                role,
                date_iso,
                if has_att != 0 { 1 } else { 0 },
            );
            for b in line.as_bytes() {
                hash ^= *b as u64;
                hash = hash.wrapping_mul(0x100000001b3);
            }
            window_count += 1;
        };

        if folder_role == "starred" {
            if let Some(aid) = account_id {
                let mut stmt = conn.prepare(
                    "SELECT id, is_read, is_starred, folder_role, date_iso, has_attachments FROM messages WHERE account_id = ?1 AND is_starred = 1 ORDER BY date_iso DESC, id DESC LIMIT ?2 OFFSET ?3",
                )?;
                let mut rows = stmt.query(params![aid, safe_limit, safe_offset])?;
                while let Some(r) = rows.next()? {
                    feed_row(r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?);
                }
            } else {
                let mut stmt = conn.prepare(
                    "SELECT id, is_read, is_starred, folder_role, date_iso, has_attachments FROM messages WHERE is_starred = 1 ORDER BY date_iso DESC, id DESC LIMIT ?1 OFFSET ?2",
                )?;
                let mut rows = stmt.query(params![safe_limit, safe_offset])?;
                while let Some(r) = rows.next()? {
                    feed_row(r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?);
                }
            }
        } else if let Some(aid) = account_id {
            let mut stmt = conn.prepare(
                "SELECT id, is_read, is_starred, folder_role, date_iso, has_attachments FROM messages WHERE account_id = ?1 AND folder_role = ?2 ORDER BY date_iso DESC, id DESC LIMIT ?3 OFFSET ?4",
            )?;
            let mut rows = stmt.query(params![aid, folder_role, safe_limit, safe_offset])?;
            while let Some(r) = rows.next()? {
                feed_row(r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?);
            }
        } else {
            let mut stmt = conn.prepare(
                "SELECT id, is_read, is_starred, folder_role, date_iso, has_attachments FROM messages WHERE folder_role = ?1 ORDER BY date_iso DESC, id DESC LIMIT ?2 OFFSET ?3",
            )?;
            let mut rows = stmt.query(params![folder_role, safe_limit, safe_offset])?;
            while let Some(r) = rows.next()? {
                feed_row(r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?);
            }
        }

        Ok(FolderDigest {
            total_count,
            window_count,
            unread_count,
            fingerprint: format!("{:016x}", hash),
        })
    }

    /// 按 ID 批量获取完整邮件正文（供阅读窗格与会话模式按需加载）
    pub fn get_messages_by_ids(&self, message_ids: &[String]) -> Result<Vec<EmailMessage>> {
        if message_ids.is_empty() {
            return Ok(vec![]);
        }
        let conn = self.conn.lock().expect("db mutex poisoned");
        let mut stmt = conn.prepare(
            "SELECT id, account_id, folder_role, uid, message_id_header, thread_id, subject, from_name, from_email, to_recipients, cc_recipients, snippet, body_text, body_html, date_iso, is_read, is_starred, has_attachments, attachments_json FROM messages WHERE id = ?1",
        )?;
        let mut out = Vec::with_capacity(message_ids.len());
        for id in message_ids.iter().take(200) {
            if let Ok(msg) = stmt.query_row(params![id], map_message_row) {
                out.push(msg);
            }
        }
        Ok(out)
    }

    pub fn list_thread_messages(&self, thread_id: &str) -> Result<Vec<EmailMessage>> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let mut stmt = conn.prepare(
            "SELECT id, account_id, folder_role, uid, message_id_header, thread_id, subject, from_name, from_email, to_recipients, cc_recipients, snippet, body_text, body_html, date_iso, is_read, is_starred, has_attachments, attachments_json FROM messages WHERE thread_id = ?1 ORDER BY date_iso ASC",
        )?;
        let rows = stmt
            .query_map(params![thread_id], map_message_row)?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn search_messages(&self, query: &str, limit: i64) -> Result<Vec<EmailMessage>> {
        self.search_messages_with_options(query, limit, true)
    }

    pub fn search_messages_with_options(
        &self,
        query: &str,
        limit: i64,
        include_body: bool,
    ) -> Result<Vec<EmailMessage>> {
        let q = query.trim();
        if q.is_empty() {
            return self.list_messages_paged(None, "inbox", limit, 0, include_body);
        }
        let conn = self.conn.lock().expect("db mutex poisoned");
        let char_count = q.chars().count();
        let body_cols_m = if include_body {
            "m.body_text, m.body_html"
        } else {
            "'' AS body_text, NULL AS body_html"
        };
        let body_cols = if include_body {
            "body_text, body_html"
        } else {
            "'' AS body_text, NULL AS body_html"
        };
        if char_count >= 3 {
            let escaped = format!("\"{}\"", q.replace('"', "\"\""));
            let sql = format!(
                r#"
                SELECT m.id, m.account_id, m.folder_role, m.uid, m.message_id_header, m.thread_id,
                       m.subject, m.from_name, m.from_email, m.to_recipients, m.cc_recipients,
                       m.snippet, {}, m.date_iso, m.is_read, m.is_starred,
                       m.has_attachments, m.attachments_json
                FROM messages_fts f
                JOIN messages m ON m.id = f.message_pk
                WHERE messages_fts MATCH ?1
                ORDER BY m.date_iso DESC
                LIMIT ?2
                "#,
                body_cols_m
            );
            let mut stmt = conn.prepare(&sql)?;
            let rows = stmt
                .query_map(params![escaped, limit], map_message_row)?
                .collect::<std::result::Result<Vec<_>, _>>()?;
            return Ok(rows);
        }

        let like = format!("%{}%", q);
        let sql = format!(
            r#"
            SELECT id, account_id, folder_role, uid, message_id_header, thread_id,
                   subject, from_name, from_email, to_recipients, cc_recipients,
                   snippet, {}, date_iso, is_read, is_starred,
                   has_attachments, attachments_json
            FROM messages
            WHERE subject LIKE ?1 OR from_name LIKE ?1 OR from_email LIKE ?1 OR body_text LIKE ?1
            ORDER BY date_iso DESC
            LIMIT ?2
            "#,
            body_cols
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt
            .query_map(params![like, limit], map_message_row)?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn get_message(&self, message_id: &str) -> Result<Option<EmailMessage>> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        conn.query_row(
            r#"
            SELECT id, account_id, folder_role, uid, message_id_header, thread_id,
                   subject, from_name, from_email, to_recipients, cc_recipients,
                   snippet, body_text, body_html, date_iso, is_read, is_starred,
                   has_attachments, attachments_json
            FROM messages
            WHERE id = ?1
            "#,
            params![message_id],
            map_message_row,
        )
        .optional()
        .map_err(Into::into)
    }

    pub fn set_read(&self, message_id: &str, is_read: bool) -> Result<()> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        conn.execute(
            "UPDATE messages SET is_read = ?1 WHERE id = ?2",
            params![is_read as i32, message_id],
        )?;
        Ok(())
    }

    pub fn batch_set_read(&self, message_ids: &[String], is_read: bool) -> Result<usize> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let mut updated = 0;
        for id in message_ids {
            updated += conn.execute(
                "UPDATE messages SET is_read = ?1 WHERE id = ?2",
                params![is_read as i32, id],
            )?;
        }
        Ok(updated)
    }

    pub fn toggle_star(&self, message_id: &str) -> Result<bool> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let current: i32 = conn.query_row(
            "SELECT is_starred FROM messages WHERE id = ?1",
            params![message_id],
            |row| row.get(0),
        )?;
        let next = if current == 0 { 1 } else { 0 };
        conn.execute(
            "UPDATE messages SET is_starred = ?1 WHERE id = ?2",
            params![next, message_id],
        )?;
        Ok(next != 0)
    }

    pub fn move_to_trash(&self, message_id: &str) -> Result<()> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        conn.execute(
            "UPDATE messages SET folder_role = 'trash' WHERE id = ?1",
            params![message_id],
        )?;
        Ok(())
    }

    pub fn batch_move_to_trash(&self, message_ids: &[String]) -> Result<usize> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let mut updated = 0;
        for id in message_ids {
            updated += conn.execute(
                "UPDATE messages SET folder_role = 'trash' WHERE id = ?1",
                params![id],
            )?;
        }
        Ok(updated)
    }

    /// 永久删除单封邮件（同步记录墓碑防止同步回流，并清理正文、FTS 索引与附件二进制）
    pub fn delete_message_permanently(&self, message_id: &str) -> Result<bool> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let now = Utc::now().to_rfc3339();
        if let Ok((acc_id, role, uid, msg_hdr)) = conn.query_row(
            "SELECT account_id, folder_role, uid, COALESCE(message_id_header, '') FROM messages WHERE id = ?1",
            params![message_id],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?, r.get::<_, String>(3)?)),
        ) {
            let _ = conn.execute(
                "INSERT OR REPLACE INTO deleted_tombstones (account_id, folder_role, uid, message_id_header, deleted_at) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![acc_id, role, uid, msg_hdr.trim(), now],
            );
        }
        let _ = conn.execute(
            "DELETE FROM messages_fts WHERE message_pk = ?1",
            params![message_id],
        );
        let _ = conn.execute(
            "DELETE FROM attachment_blobs WHERE message_id = ?1",
            params![message_id],
        );
        let affected = conn.execute("DELETE FROM messages WHERE id = ?1", params![message_id])?;
        Ok(affected > 0)
    }

    /// 批量永久删除邮件（同步记录墓碑防止同步回流，并清理正文、FTS 索引与附件二进制）
    pub fn batch_delete_messages_permanently(&self, message_ids: &[String]) -> Result<usize> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let now = Utc::now().to_rfc3339();
        let mut deleted = 0;
        for id in message_ids {
            if let Ok((acc_id, role, uid, msg_hdr)) = conn.query_row(
                "SELECT account_id, folder_role, uid, COALESCE(message_id_header, '') FROM messages WHERE id = ?1",
                params![id],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?, r.get::<_, String>(3)?)),
            ) {
                let _ = conn.execute(
                    "INSERT OR REPLACE INTO deleted_tombstones (account_id, folder_role, uid, message_id_header, deleted_at) VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![acc_id, role, uid, msg_hdr.trim(), now],
                );
            }
            let _ = conn.execute("DELETE FROM messages_fts WHERE message_pk = ?1", params![id]);
            let _ = conn.execute(
                "DELETE FROM attachment_blobs WHERE message_id = ?1",
                params![id],
            );
            deleted += conn.execute("DELETE FROM messages WHERE id = ?1", params![id])?;
        }
        Ok(deleted)
    }

    pub fn insert_rule(&self, input: &NewRuleInput) -> Result<MailRule> {
        let id = Uuid::new_v4().to_string();
        let conn = self.conn.lock().expect("db mutex poisoned");
        conn.execute(
            "INSERT INTO mail_rules (id, name, enabled, match_field, contains, action) VALUES (?1, ?2, 1, ?3, ?4, ?5)",
            params![
                id,
                input.name,
                rule_field_to_str(&input.match_field),
                input.contains,
                rule_action_to_str(&input.action)
            ],
        )?;
        Ok(MailRule {
            id,
            name: input.name.clone(),
            enabled: true,
            match_field: input.match_field.clone(),
            contains: input.contains.clone(),
            action: input.action.clone(),
        })
    }

    pub fn list_rules(&self) -> Result<Vec<MailRule>> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let mut stmt = conn.prepare(
            "SELECT id, name, enabled, match_field, contains, action FROM mail_rules ORDER BY rowid ASC",
        )?;
        let rows = stmt
            .query_map([], |row| {
                Ok(MailRule {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    enabled: row.get::<_, i32>(2)? != 0,
                    match_field: str_to_rule_field(&row.get::<_, String>(3)?),
                    contains: row.get(4)?,
                    action: str_to_rule_action(&row.get::<_, String>(5)?),
                })
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn toggle_rule(&self, rule_id: &str) -> Result<bool> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let current: i32 = conn.query_row(
            "SELECT enabled FROM mail_rules WHERE id = ?1",
            params![rule_id],
            |row| row.get(0),
        )?;
        let next = if current == 0 { 1 } else { 0 };
        conn.execute(
            "UPDATE mail_rules SET enabled = ?1 WHERE id = ?2",
            params![next, rule_id],
        )?;
        Ok(next != 0)
    }

    pub fn delete_rule(&self, rule_id: &str) -> Result<()> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        conn.execute("DELETE FROM mail_rules WHERE id = ?1", params![rule_id])?;
        Ok(())
    }

    /// 离线发件箱入队：网络中断或 SMTP 临时错误时持久化保存待发邮件
    pub fn enqueue_outbox(&self, req: &SendMailRequest, last_error: Option<&str>) -> Result<OutboxItem> {
        let id = Uuid::new_v4().to_string();
        let now = Utc::now().to_rfc3339();
        let payload = serde_json::to_string(req)
            .map_err(|e| MailError::InvalidInput(format!("序列化待发邮件失败: {}", e)))?;
        let conn = self.conn.lock().expect("db mutex poisoned");
        conn.execute(
            "INSERT INTO outbox_queue (id, account_id, payload_json, retry_count, last_error, created_at) VALUES (?1, ?2, ?3, 0, ?4, ?5)",
            params![id, req.account_id, payload, last_error, now],
        )?;
        Ok(OutboxItem {
            id,
            account_id: req.account_id.clone(),
            request: req.clone(),
            retry_count: 0,
            last_error: last_error.map(|s| s.to_string()),
            created_at: now,
        })
    }

    pub fn list_outbox(&self) -> Result<Vec<OutboxItem>> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let mut stmt = conn.prepare(
            "SELECT id, account_id, payload_json, retry_count, last_error, created_at FROM outbox_queue ORDER BY created_at ASC",
        )?;
        let rows = stmt.query_map([], |row| {
            let payload: String = row.get(2)?;
            let req: SendMailRequest = serde_json::from_str(&payload).unwrap_or(SendMailRequest {
                account_id: row.get(1)?,
                to: vec![],
                cc: vec![],
                bcc: vec![],
                subject: "(损坏的队列记录)".into(),
                body_text: String::new(),
                body_html: None,
                attachments: vec![],
            });
            Ok(OutboxItem {
                id: row.get(0)?,
                account_id: row.get(1)?,
                request: req,
                retry_count: row.get(3)?,
                last_error: row.get(4)?,
                created_at: row.get(5)?,
            })
        })?;
        let mut out = Vec::new();
        for item in rows {
            out.push(item?);
        }
        Ok(out)
    }

    pub fn record_outbox_retry(&self, item_id: &str, err_msg: &str) -> Result<()> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        conn.execute(
            "UPDATE outbox_queue SET retry_count = retry_count + 1, last_error = ?1 WHERE id = ?2",
            params![err_msg, item_id],
        )?;
        Ok(())
    }

    pub fn delete_outbox_item(&self, item_id: &str) -> Result<()> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        conn.execute("DELETE FROM outbox_queue WHERE id = ?1", params![item_id])?;
        Ok(())
    }
}

fn map_message_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<EmailMessage> {
    let att_str: String = row.get(18)?;
    let attachments: Vec<AttachmentMeta> = serde_json::from_str(&att_str).unwrap_or_default();
    Ok(EmailMessage {
        id: row.get(0)?,
        account_id: row.get(1)?,
        folder_role: row.get(2)?,
        uid: row.get(3)?,
        message_id_header: row.get(4)?,
        thread_id: row.get(5)?,
        subject: row.get(6)?,
        from_name: row.get(7)?,
        from_email: row.get(8)?,
        to_recipients: row.get(9)?,
        cc_recipients: row.get(10)?,
        snippet: row.get(11)?,
        body_text: row.get(12)?,
        body_html: row.get(13)?,
        date_iso: row.get(14)?,
        is_read: row.get::<_, i32>(15)? != 0,
        is_starred: row.get::<_, i32>(16)? != 0,
        has_attachments: row.get::<_, i32>(17)? != 0,
        attachments,
    })
}

fn auth_to_str(method: &AuthMethod) -> &'static str {
    match method {
        AuthMethod::AuthCode => "auth_code",
        AuthMethod::OAuth2 => "oauth2",
        AuthMethod::Password => "password",
    }
}

fn str_to_auth(s: &str) -> AuthMethod {
    match s {
        "oauth2" => AuthMethod::OAuth2,
        "password" => AuthMethod::Password,
        _ => AuthMethod::AuthCode,
    }
}

fn rule_field_to_str(f: &RuleField) -> &'static str {
    match f {
        RuleField::From => "from",
        RuleField::Subject => "subject",
        RuleField::Body => "body",
    }
}

fn str_to_rule_field(s: &str) -> RuleField {
    match s {
        "subject" => RuleField::Subject,
        "body" => RuleField::Body,
        _ => RuleField::From,
    }
}

fn rule_action_to_str(a: &RuleAction) -> &'static str {
    match a {
        RuleAction::MarkRead => "mark_read",
        RuleAction::Star => "star",
        RuleAction::MoveTrash => "move_trash",
    }
}

fn str_to_rule_action(s: &str) -> RuleAction {
    match s {
        "star" => RuleAction::Star,
        "move_trash" => RuleAction::MoveTrash,
        _ => RuleAction::MarkRead,
    }
}

impl MailDatabase {
    pub fn get_kv(&self, key: &str) -> Result<Option<String>> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        conn.query_row(
            "SELECT value FROM app_kv WHERE key = ?1",
            params![key],
            |r| r.get(0),
        )
        .optional()
        .map_err(Into::into)
    }

    pub fn set_kv(&self, key: &str, value: &str) -> Result<()> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        conn.execute(
            "INSERT INTO app_kv (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )?;
        Ok(())
    }

    pub fn get_unread_counts(&self, account_id: Option<&str>) -> Result<UnreadCounts> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let mut by_account = std::collections::HashMap::new();
        let mut total_inbox = 0i64;
        {
            let mut stmt = conn.prepare(
                "SELECT account_id, COUNT(*) FROM messages WHERE folder_role = 'inbox' AND is_read = 0 GROUP BY account_id",
            )?;
            let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?;
            for row in rows {
                let (acc_id, cnt) = row?;
                total_inbox += cnt;
                by_account.insert(acc_id, cnt);
            }
        }
        let mut by_folder = std::collections::HashMap::new();
        if let Some(acc) = account_id {
            let mut stmt = conn.prepare(
                "SELECT folder_role, COUNT(*) FROM messages WHERE account_id = ?1 AND is_read = 0 GROUP BY folder_role",
            )?;
            let rows = stmt.query_map(params![acc], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?;
            for row in rows {
                let (role, cnt) = row?;
                by_folder.insert(role, cnt);
            }
        } else {
            let mut stmt = conn.prepare(
                "SELECT folder_role, COUNT(*) FROM messages WHERE is_read = 0 GROUP BY folder_role",
            )?;
            let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?;
            for row in rows {
                let (role, cnt) = row?;
                by_folder.insert(role, cnt);
            }
        }
        Ok(UnreadCounts {
            total_inbox,
            by_account,
            by_folder,
        })
    }

    pub fn mark_all_read(&self, account_id: Option<&str>, folder_role: &str) -> Result<usize> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let n = if let Some(acc) = account_id {
            conn.execute(
                "UPDATE messages SET is_read = 1 WHERE account_id = ?1 AND folder_role = ?2 AND is_read = 0",
                params![acc, folder_role],
            )?
        } else {
            conn.execute(
                "UPDATE messages SET is_read = 1 WHERE folder_role = ?1 AND is_read = 0",
                params![folder_role],
            )?
        };
        Ok(n)
    }

    pub fn save_draft(&self, input: &SaveDraftInput) -> Result<String> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let id = input.id.clone().unwrap_or_else(|| format!("draft-{}", Uuid::new_v4()));
        let now = Utc::now().to_rfc3339();
        let uid = Utc::now().timestamp_millis();
        let snippet: String = input.body_text.chars().take(120).collect();
        let subject = if input.subject.trim().is_empty() {
            "(草稿)"
        } else {
            input.subject.trim()
        };
        conn.execute(
            r#"
            INSERT INTO messages (
                id, account_id, folder_role, uid, message_id_header, thread_id,
                subject, from_name, from_email, to_recipients, cc_recipients,
                snippet, body_text, body_html, date_iso, is_read, is_starred,
                has_attachments, attachments_json
            ) VALUES (?1, ?2, 'drafts', ?3, NULL, ?1, ?4, '我 (草稿)', '', ?5, ?6, ?7, ?8, ?9, ?10, 1, 0, 0, '[]')
            ON CONFLICT(id) DO UPDATE SET
                account_id = excluded.account_id,
                subject = excluded.subject,
                to_recipients = excluded.to_recipients,
                cc_recipients = excluded.cc_recipients,
                snippet = excluded.snippet,
                body_text = excluded.body_text,
                body_html = excluded.body_html,
                date_iso = excluded.date_iso
            "#,
            params![
                id,
                input.account_id,
                uid,
                subject,
                input.to,
                input.cc,
                snippet,
                input.body_text,
                input.body_html,
                now
            ],
        )?;
        Ok(id)
    }

    pub fn delete_draft(&self, draft_id: &str) -> Result<()> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        conn.execute(
            "DELETE FROM messages WHERE id = ?1 AND folder_role = 'drafts'",
            params![draft_id],
        )?;
        Ok(())
    }

    pub fn list_contacts(&self, limit: i64) -> Result<Vec<ContactItem>> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let mut stmt = conn.prepare(
            "SELECT from_name, from_email, to_recipients, cc_recipients FROM messages ORDER BY date_iso DESC LIMIT 3000",
        )?;
        let mut map: std::collections::HashMap<String, (String, i64)> =
            std::collections::HashMap::new();

        fn insert_contact(
            map: &mut std::collections::HashMap<String, (String, i64)>,
            name: &str,
            raw_email: &str,
        ) {
            let email = raw_email
                .trim()
                .trim_matches(|c| c == '<' || c == '>' || c == '"' || c == '\'')
                .to_ascii_lowercase();
            if email.is_empty() || !email.contains('@') || email.contains(' ') {
                return;
            }
            let clean_name = name.trim().trim_matches('"').to_string();
            let entry = map.entry(email.clone()).or_insert_with(|| (String::new(), 0));
            entry.1 += 1;
            if !clean_name.is_empty()
                && clean_name.to_ascii_lowercase() != email
                && (entry.0.is_empty() || entry.0.eq_ignore_ascii_case(&email))
            {
                entry.0 = clean_name;
            }
        }

        fn parse_addr_list(
            map: &mut std::collections::HashMap<String, (String, i64)>,
            raw: &str,
        ) {
            for part in raw.split(|c| c == ',' || c == ';' || c == '，' || c == '；') {
                let p = part.trim();
                if p.is_empty() {
                    continue;
                }
                if let (Some(lt), Some(gt)) = (p.find('<'), p.rfind('>')) {
                    if lt < gt {
                        let name_part = p[..lt].trim();
                        let email_part = p[lt + 1..gt].trim();
                        insert_contact(map, name_part, email_part);
                        continue;
                    }
                }
                insert_contact(map, "", p);
            }
        }

        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let from_name: String = row.get(0)?;
            let from_email: String = row.get(1)?;
            let to_recips: String = row.get(2)?;
            let cc_recips: String = row.get(3)?;
            insert_contact(&mut map, &from_name, &from_email);
            parse_addr_list(&mut map, &to_recips);
            parse_addr_list(&mut map, &cc_recips);
        }

        let mut ranked: Vec<(i64, ContactItem)> = map
            .into_iter()
            .map(|(email, (name, count))| {
                let display = if name.is_empty() {
                    email.split('@').next().unwrap_or(&email).to_string()
                } else {
                    name
                };
                (
                    count,
                    ContactItem {
                        name: display,
                        email,
                    },
                )
            })
            .collect();
        ranked.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.email.cmp(&b.1.email)));
        ranked.truncate(limit.max(0) as usize);
        Ok(ranked.into_iter().map(|(_, item)| item).collect())
    }

    pub fn toggle_pin(&self, message_id: &str) -> Result<bool> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let cur: i32 = conn
            .query_row(
                "SELECT is_pinned FROM messages WHERE id = ?1",
                params![message_id],
                |r| r.get(0),
            )
            .unwrap_or(0);
        let next = if cur == 0 { 1 } else { 0 };
        conn.execute(
            "UPDATE messages SET is_pinned = ?1 WHERE id = ?2",
            params![next, message_id],
        )?;
        Ok(next == 1)
    }

    pub fn set_snooze(&self, message_id: &str, until_iso: Option<&str>) -> Result<()> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        conn.execute(
            "UPDATE messages SET snoozed_until = ?1 WHERE id = ?2",
            params![until_iso, message_id],
        )?;
        Ok(())
    }

    pub fn list_pinned_ids(&self) -> Result<Vec<String>> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let mut stmt = conn.prepare("SELECT id FROM messages WHERE is_pinned = 1")?;
        let rows = stmt
            .query_map([], |r| r.get::<_, String>(0))?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    /// 高级搜索：支持 from: / to: / subject: / has:attachment / before:YYYY-MM-DD / after:YYYY-MM-DD
    pub fn search_messages_advanced(&self, query: &str, limit: i64) -> Result<Vec<EmailMessage>> {
        self.search_messages_advanced_with_options(query, limit, true)
    }

    pub fn search_messages_advanced_with_options(
        &self,
        query: &str,
        limit: i64,
        include_body: bool,
    ) -> Result<Vec<EmailMessage>> {
        let q = query.trim();
        let has_operator = ["from:", "to:", "subject:", "has:attachment", "before:", "after:"]
            .iter()
            .any(|op| q.to_ascii_lowercase().contains(op));
        if !has_operator {
            return self.search_messages_with_options(q, limit, include_body);
        }

        let mut clauses: Vec<String> = Vec::new();
        let mut free_terms: Vec<String> = Vec::new();
        let mut values: Vec<String> = Vec::new();

        for token in q.split_whitespace() {
            let lower = token.to_ascii_lowercase();
            if let Some(v) = lower.strip_prefix("from:") {
                if !v.is_empty() {
                    let pat = format!("%{}%", v);
                    clauses.push("(LOWER(from_email) LIKE ? OR LOWER(from_name) LIKE ?)".into());
                    values.push(pat.clone());
                    values.push(pat);
                }
            } else if let Some(v) = lower.strip_prefix("to:") {
                if !v.is_empty() {
                    clauses.push("LOWER(to_recipients) LIKE ?".into());
                    values.push(format!("%{}%", v));
                }
            } else if let Some(v) = lower.strip_prefix("subject:") {
                if !v.is_empty() {
                    clauses.push("LOWER(subject) LIKE ?".into());
                    values.push(format!("%{}%", v));
                }
            } else if lower == "has:attachment" || lower == "has:attachments" {
                clauses.push("has_attachments = 1".into());
            } else if let Some(v) = lower.strip_prefix("after:") {
                if !v.is_empty() {
                    clauses.push("date_iso >= ?".into());
                    values.push(v.to_string());
                }
            } else if let Some(v) = lower.strip_prefix("before:") {
                if !v.is_empty() {
                    clauses.push("date_iso <= ?".into());
                    values.push(format!("{}T23:59:59Z", v));
                }
            } else {
                free_terms.push(token.to_string());
            }
        }
        if !free_terms.is_empty() {
            let kw = format!("%{}%", free_terms.join(" ").to_lowercase());
            clauses.push("(LOWER(subject) LIKE ? OR LOWER(body_text) LIKE ? OR LOWER(from_name) LIKE ?)".into());
            values.push(kw.clone());
            values.push(kw.clone());
            values.push(kw);
        }
        if clauses.is_empty() {
            return self.search_messages("", limit);
        }
        let body_cols = if include_body {
            "body_text, body_html"
        } else {
            "'' AS body_text, NULL AS body_html"
        };
        let sql = format!(
            "SELECT id, account_id, folder_role, uid, message_id_header, thread_id, subject, from_name, from_email, to_recipients, cc_recipients, snippet, {}, date_iso, is_read, is_starred, has_attachments, attachments_json FROM messages WHERE {} ORDER BY date_iso DESC LIMIT {}",
            body_cols,
            clauses.join(" AND "),
            limit.max(1)
        );
        let conn = self.conn.lock().expect("db mutex poisoned");
        let mut stmt = conn.prepare(&sql)?;
        let param_refs: Vec<&dyn rusqlite::ToSql> = values
            .iter()
            .map(|s| s as &dyn rusqlite::ToSql)
            .collect();
        let rows = stmt
            .query_map(param_refs.as_slice(), map_message_row)?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(rows)
    }


    pub fn save_vault_attachment(
        &self,
        filename: &str,
        content_type: &str,
        data: &[u8],
        sha256: &str,
        source_message_id: Option<&str>,
        source_subject: Option<&str>,
        source_from: Option<&str>,
        note: &str,
    ) -> Result<SavedAttachmentItem> {
        let now = Utc::now().to_rfc3339();
        let conn = self.conn.lock().expect("db mutex poisoned");
        let existing_id: Option<String> = conn
            .query_row(
                "SELECT id FROM saved_attachments WHERE sha256 = ?1 AND filename = ?2 LIMIT 1",
                params![sha256, filename],
                |row| row.get(0),
            )
            .optional()?;

        if let Some(id) = existing_id {
            conn.execute(
                "UPDATE saved_attachments SET saved_at = ?1, note = CASE WHEN ?2 <> '' THEN ?2 ELSE note END WHERE id = ?3",
                params![now, note, id],
            )?;
            let item = conn.query_row(
                "SELECT id, filename, content_type, size_bytes, sha256, source_message_id, source_subject, source_from, note, saved_at FROM saved_attachments WHERE id = ?1",
                params![id],
                |row| {
                    Ok(SavedAttachmentItem {
                        id: row.get(0)?,
                        filename: row.get(1)?,
                        content_type: row.get(2)?,
                        size_bytes: row.get::<_, i64>(3)? as usize,
                        sha256: row.get(4)?,
                        source_message_id: row.get(5)?,
                        source_subject: row.get(6)?,
                        source_from: row.get(7)?,
                        note: row.get(8)?,
                        saved_at: row.get(9)?,
                    })
                },
            )?;
            return Ok(item);
        }

        let id = Uuid::new_v4().to_string();
        conn.execute(
            r#"
            INSERT INTO saved_attachments (
                id, filename, content_type, size_bytes, sha256,
                source_message_id, source_subject, source_from, note, saved_at, data
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
            "#,
            params![
                id,
                filename,
                content_type,
                data.len() as i64,
                sha256,
                source_message_id,
                source_subject,
                source_from,
                note,
                now,
                data
            ],
        )?;

        Ok(SavedAttachmentItem {
            id,
            filename: filename.to_string(),
            content_type: content_type.to_string(),
            size_bytes: data.len(),
            sha256: sha256.to_string(),
            source_message_id: source_message_id.map(|s| s.to_string()),
            source_subject: source_subject.map(|s| s.to_string()),
            source_from: source_from.map(|s| s.to_string()),
            note: note.to_string(),
            saved_at: now,
        })
    }

    pub fn list_vault_attachments(
        &self,
        query: Option<&str>,
        limit: usize,
    ) -> Result<Vec<SavedAttachmentItem>> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let capped = limit.clamp(1, 500) as i64;
        let q = query.map(str::trim).filter(|s| !s.is_empty());
        let mut out = Vec::new();
        if let Some(kw) = q {
            let pattern = format!("%{}%", kw.to_lowercase());
            let mut stmt = conn.prepare(
                r#"
                SELECT id, filename, content_type, size_bytes, sha256,
                       source_message_id, source_subject, source_from, note, saved_at
                FROM saved_attachments
                WHERE lower(filename) LIKE ?1
                   OR lower(COALESCE(source_subject, '')) LIKE ?1
                   OR lower(COALESCE(source_from, '')) LIKE ?1
                   OR lower(note) LIKE ?1
                   OR lower(content_type) LIKE ?1
                ORDER BY saved_at DESC
                LIMIT ?2
                "#,
            )?;
            let rows = stmt.query_map(params![pattern, capped], |row| {
                Ok(SavedAttachmentItem {
                    id: row.get(0)?,
                    filename: row.get(1)?,
                    content_type: row.get(2)?,
                    size_bytes: row.get::<_, i64>(3)? as usize,
                    sha256: row.get(4)?,
                    source_message_id: row.get(5)?,
                    source_subject: row.get(6)?,
                    source_from: row.get(7)?,
                    note: row.get(8)?,
                    saved_at: row.get(9)?,
                })
            })?;
            for r in rows {
                out.push(r?);
            }
        } else {
            let mut stmt = conn.prepare(
                r#"
                SELECT id, filename, content_type, size_bytes, sha256,
                       source_message_id, source_subject, source_from, note, saved_at
                FROM saved_attachments
                ORDER BY saved_at DESC
                LIMIT ?1
                "#,
            )?;
            let rows = stmt.query_map(params![capped], |row| {
                Ok(SavedAttachmentItem {
                    id: row.get(0)?,
                    filename: row.get(1)?,
                    content_type: row.get(2)?,
                    size_bytes: row.get::<_, i64>(3)? as usize,
                    sha256: row.get(4)?,
                    source_message_id: row.get(5)?,
                    source_subject: row.get(6)?,
                    source_from: row.get(7)?,
                    note: row.get(8)?,
                    saved_at: row.get(9)?,
                })
            })?;
            for r in rows {
                out.push(r?);
            }
        }
        Ok(out)
    }

    pub fn get_vault_attachment_blob(&self, id: &str) -> Result<Option<AttachmentBlob>> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let row = conn
            .query_row(
                "SELECT filename, content_type, data FROM saved_attachments WHERE id = ?1",
                params![id],
                |r| {
                    let filename: String = r.get(0)?;
                    let content_type: String = r.get(1)?;
                    let bytes: Vec<u8> = r.get(2)?;
                    Ok(AttachmentBlob {
                        filename,
                        content_type,
                        data_base64: STANDARD.encode(bytes),
                    })
                },
            )
            .optional()?;
        Ok(row)
    }

    pub fn delete_vault_attachment(&self, id: &str) -> Result<bool> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let affected = conn.execute("DELETE FROM saved_attachments WHERE id = ?1", params![id])?;
        Ok(affected > 0)
    }

    pub fn export_folder_mbox(&self, account_id: Option<&str>, folder_role: &str) -> Result<String> {
        let msgs = self.list_messages(account_id, folder_role, 5000)?;
        let mut out = String::new();
        for m in msgs {
            out.push_str(&format!(
                "From {} {}
From: {} <{}>
To: {}
Cc: {}
Subject: {}
Date: {}

{}

",
                if m.from_email.is_empty() { "unknown@local" } else { &m.from_email },
                m.date_iso,
                m.from_name,
                m.from_email,
                m.to_recipients,
                m.cc_recipients,
                m.subject,
                m.date_iso,
                m.body_text
            ));
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sqlite_fts5_rules_batch_and_outbox_work_end_to_end() {
        let db = MailDatabase::open_in_memory().expect("open memory db");
        let acc = db
            .insert_account(&NewAccountInput {
                provider_id: "qq".into(),
                display_name: "测试 QQ".into(),
                email: "tester@qq.com".into(),
                secret: "dummy".into(),
                imap_host: "imap.qq.com".into(),
                imap_port: 993,
                smtp_host: "smtp.qq.com".into(),
                smtp_port: 465,
                smtp_starttls: false,
                auth_method: AuthMethod::AuthCode,
                requires_imap_id: false,
                accent_color: "#1D4ED8".into(),
            })
            .expect("insert account");

        let renamed = db
            .update_account_profile(&acc.id, "黄茂秋", Some("tester@qq.com"), Some("#0F766E"))
            .expect("update account profile");
        assert_eq!(renamed.display_name, "黄茂秋");
        assert_eq!(renamed.accent_color, "#0F766E");

        let msg = EmailMessage {
            id: Uuid::new_v4().to_string(),
            account_id: acc.id.clone(),
            folder_role: "inbox".into(),
            uid: 101,
            message_id_header: Some("<msg1@qq.com>".into()),
            thread_id: "thread-shared".into(),
            subject: "Q4 季度架构评审会议纪要".into(),
            from_name: "产品总监".into(),
            from_email: "pm@company.com".into(),
            to_recipients: "tester@qq.com".into(),
            cc_recipients: String::new(),
            snippet: "请确认 Tauri 2.0 方案与 OAuth2 审核排期".into(),
            body_text: "附件包含详细的 Q4 季度架构评审会议纪要与 Tauri 2.0 选型结论。".into(),
            body_html: None,
            date_iso: Utc::now().to_rfc3339(),
            is_read: false,
            is_starred: false,
            has_attachments: true,
            attachments: vec![AttachmentMeta {
                filename: "report.txt".into(),
                content_type: "text/plain".into(),
                size_bytes: 11,
            }],
        };
        let pid = db.upsert_message(&msg).expect("upsert msg");
        db.save_attachment_blob(&pid, "report.txt", "text/plain", b"hello world")
            .expect("save blob");

        let blob = db.get_attachment_blob(&pid, "report.txt").expect("get blob");
        assert_eq!(blob.data_base64, STANDARD.encode(b"hello world"));

        let thread = db.list_thread_messages("thread-shared").expect("thread");
        assert_eq!(thread.len(), 1);

        let updated = db.batch_set_read(&[pid.clone()], true).expect("batch read");
        assert_eq!(updated, 1);

        let rule = db
            .insert_rule(&NewRuleInput {
                name: "自动归档通知".into(),
                match_field: RuleField::From,
                contains: "noreply".into(),
                action: RuleAction::MarkRead,
            })
            .expect("insert rule");
        assert_eq!(db.list_rules().expect("list rules").len(), 1);
        assert!(!db.toggle_rule(&rule.id).expect("toggle rule"));
        db.delete_rule(&rule.id).expect("delete rule");

        let queued = db
            .enqueue_outbox(
                &SendMailRequest {
                    account_id: acc.id.clone(),
                    to: vec!["peer@163.com".into()],
                    cc: vec![],
                bcc: vec![],
                    subject: "离线待发测试".into(),
                    body_text: "网络恢复后自动重发".into(),
                    body_html: None,
                    attachments: vec![],
                },
                Some("network timeout"),
            )
            .expect("enqueue outbox");
        assert_eq!(db.list_outbox().expect("list outbox").len(), 1);
        db.record_outbox_retry(&queued.id, "retry 1")
            .expect("record retry");
        assert_eq!(db.list_outbox().expect("list outbox")[0].retry_count, 1);
        db.delete_outbox_item(&queued.id).expect("delete outbox");
        assert_eq!(db.list_outbox().expect("list outbox").len(), 0);
    }

    #[test]
    fn saved_attachment_vault_roundtrip_search_and_delete() {
        let db = MailDatabase::open_in_memory().expect("open memory db");
        let saved = db
            .save_vault_attachment(
                "contract-2026.pdf",
                "application/pdf",
                b"%PDF-1.7-demo",
                "deadbeef1234",
                Some("msg-1"),
                Some("年度合同归档"),
                Some("boss@company.com"),
                "重要合同",
            )
            .expect("save vault attachment");
        assert_eq!(saved.filename, "contract-2026.pdf");
        assert_eq!(saved.size_bytes, 13);

        // 幂等去重：同 sha256 + filename 复用原记录
        let saved_again = db
            .save_vault_attachment(
                "contract-2026.pdf",
                "application/pdf",
                b"%PDF-1.7-demo",
                "deadbeef1234",
                Some("msg-1"),
                Some("年度合同归档"),
                Some("boss@company.com"),
                "更新备注",
            )
            .expect("dedup save");
        assert_eq!(saved_again.id, saved.id);
        assert_eq!(saved_again.note, "更新备注");

        let by_name = db.list_vault_attachments(Some("contract"), 50).expect("search name");
        assert_eq!(by_name.len(), 1);
        let by_note = db.list_vault_attachments(Some("更新备注"), 50).expect("search note");
        assert_eq!(by_note.len(), 1);
        let miss = db.list_vault_attachments(Some("不存在"), 50).expect("search miss");
        assert_eq!(miss.len(), 0);

        let blob = db
            .get_vault_attachment_blob(&saved.id)
            .expect("get blob")
            .expect("blob exists");
        assert_eq!(blob.data_base64, STANDARD.encode(b"%PDF-1.7-demo"));

        assert!(db.delete_vault_attachment(&saved.id).expect("delete"));
        assert!(db.list_vault_attachments(None, 50).expect("list empty").is_empty());
    }

    #[test]
    fn permanent_delete_clears_messages_fts_and_attachments() {
        let db = MailDatabase::open_in_memory().unwrap();
        let acc = db
            .insert_account(&NewAccountInput {
                provider_id: "custom".into(),
                display_name: "Tester".into(),
                email: "tester@example.com".into(),
                secret: "dummy".into(),
                imap_host: "imap.example.com".into(),
                imap_port: 993,
                smtp_host: "smtp.example.com".into(),
                smtp_port: 465,
                smtp_starttls: false,
                auth_method: AuthMethod::Password,
                requires_imap_id: false,
                accent_color: "#2563EB".into(),
            })
            .unwrap();
        let make_msg = |id: &str, uid: i64, role: &str| EmailMessage {
            id: id.into(),
            account_id: acc.id.clone(),
            folder_role: role.into(),
            uid,
            message_id_header: None,
            thread_id: id.into(),
            subject: format!("UniqueDeleteTarget {}", id),
            from_name: "Alice".into(),
            from_email: "alice@example.com".into(),
            to_recipients: "tester@example.com".into(),
            cc_recipients: "".into(),
            snippet: "body".into(),
            body_text: "body".into(),
            body_html: None,
            date_iso: "2026-12-20T00:00:00Z".into(),
            is_read: false,
            is_starred: false,
            has_attachments: false,
            attachments: vec![],
        };
        db.upsert_message(&make_msg("m1", 101, "inbox")).unwrap();
        db.upsert_message(&make_msg("m2", 102, "sent")).unwrap();
        db.upsert_message(&make_msg("m3", 103, "trash")).unwrap();

        assert!(db.delete_message_permanently("m1").unwrap());
        assert!(db.get_message("m1").unwrap().is_none());
        let search_m1 = db.search_messages("UniqueDeleteTarget", 10).unwrap();
        assert!(!search_m1.iter().any(|m| m.id == "m1"));

        // Re-syncing the same (account_id, folder_role, uid) must be blocked by deleted_tombstones
        db.upsert_message(&make_msg("m1-resync", 101, "inbox")).unwrap();
        assert!(db.get_message("m1-resync").unwrap().is_none());

        let batch_n = db
            .batch_delete_messages_permanently(&["m2".into(), "m3".into()])
            .unwrap();
        assert_eq!(batch_n, 2);
        assert!(db.get_message("m2").unwrap().is_none());
        assert!(db.get_message("m3").unwrap().is_none());

        // Batch-deleted UIDs must also remain blocked from resurrection
        db.upsert_message(&make_msg("m2-resync", 102, "sent")).unwrap();
        assert!(db.get_message("m2-resync").unwrap().is_none());
    }

    #[test]
    fn list_messages_paged_supports_offset_and_summary_mode() {
        let db = MailDatabase::open_in_memory().unwrap();
        let acc = db
            .insert_account(&NewAccountInput {
                provider_id: "custom".into(),
                display_name: "Pager".into(),
                email: "pager@example.com".into(),
                secret: "dummy".into(),
                imap_host: "imap.example.com".into(),
                imap_port: 993,
                smtp_host: "smtp.example.com".into(),
                smtp_port: 465,
                smtp_starttls: false,
                auth_method: AuthMethod::Password,
                requires_imap_id: false,
                accent_color: "#2563EB".into(),
            })
            .unwrap();
        for i in 1..=5 {
            db.upsert_message(&EmailMessage {
                id: format!("p{}", i),
                account_id: acc.id.clone(),
                folder_role: "inbox".into(),
                uid: i,
                message_id_header: None,
                thread_id: format!("t{}", i),
                subject: format!("Sub {}", i),
                from_name: "Bob".into(),
                from_email: "bob@example.com".into(),
                to_recipients: "pager@example.com".into(),
                cc_recipients: String::new(),
                snippet: format!("snip {}", i),
                body_text: format!("full body {}", i),
                body_html: Some(format!("<p>html {}</p>", i)),
                date_iso: format!("2026-12-20T00:0{}:00Z", i),
                is_read: false,
                is_starred: false,
                has_attachments: false,
                attachments: vec![],
            })
            .unwrap();
        }
        let page1 = db
            .list_messages_paged(Some(&acc.id), "inbox", 2, 0, false)
            .unwrap();
        assert_eq!(page1.len(), 2);
        assert_eq!(page1[0].id, "p5");
        assert!(page1[0].body_text.is_empty());
        assert!(page1[0].body_html.is_none());

        let page2 = db
            .list_messages_paged(Some(&acc.id), "inbox", 2, 2, false)
            .unwrap();
        assert_eq!(page2.len(), 2);
        assert_eq!(page2[0].id, "p3");

        let full = db
            .get_messages_by_ids(&["p5".into(), "p3".into()])
            .unwrap();
        assert_eq!(full.len(), 2);
        assert_eq!(full[0].body_text, "full body 5");
        assert_eq!(full[0].body_html.as_deref(), Some("<p>html 5</p>"));

        let d1 = db.get_folder_digest(Some(&acc.id), "inbox", 2, 0).unwrap();
        assert_eq!(d1.total_count, 5);
        assert_eq!(d1.window_count, 2);
        assert_eq!(d1.unread_count, 5);
        let d1_again = db.get_folder_digest(Some(&acc.id), "inbox", 2, 0).unwrap();
        assert_eq!(d1.fingerprint, d1_again.fingerprint);

        db.set_read("p5", true).unwrap();
        let d2 = db.get_folder_digest(Some(&acc.id), "inbox", 2, 0).unwrap();
        assert_eq!(d2.unread_count, 4);
        assert_ne!(d1.fingerprint, d2.fingerprint);
    }
}
