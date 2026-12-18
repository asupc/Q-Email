use std::path::Path;
use std::sync::Mutex;

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use uuid::Uuid;

use crate::models::{
    Account, AttachmentBlob, AttachmentMeta, AuthMethod, EmailMessage, Folder, MailRule,
    NewAccountInput, NewRuleInput, OutboxItem, RuleAction, RuleField, SendMailRequest,
};
use crate::{MailError, Result};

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
            CREATE INDEX IF NOT EXISTS idx_messages_thread
                ON messages(thread_id, date_iso ASC);
            CREATE INDEX IF NOT EXISTS idx_messages_date
                ON messages(date_iso DESC);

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

    pub fn list_messages(
        &self,
        account_id: Option<&str>,
        folder_role: &str,
        limit: i64,
    ) -> Result<Vec<EmailMessage>> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let mut out = Vec::new();

        if folder_role == "starred" {
            let sql = match account_id {
                Some(_) => "SELECT id, account_id, folder_role, uid, message_id_header, thread_id, subject, from_name, from_email, to_recipients, cc_recipients, snippet, body_text, body_html, date_iso, is_read, is_starred, has_attachments, attachments_json FROM messages WHERE account_id = ?1 AND is_starred = 1 ORDER BY date_iso DESC LIMIT ?2",
                None => "SELECT id, account_id, folder_role, uid, message_id_header, thread_id, subject, from_name, from_email, to_recipients, cc_recipients, snippet, body_text, body_html, date_iso, is_read, is_starred, has_attachments, attachments_json FROM messages WHERE is_starred = 1 ORDER BY date_iso DESC LIMIT ?1",
            };
            let mut stmt = conn.prepare(sql)?;
            let rows = if let Some(aid) = account_id {
                stmt.query_map(params![aid, limit], map_message_row)?
                    .collect::<std::result::Result<Vec<_>, _>>()?
            } else {
                stmt.query_map(params![limit], map_message_row)?
                    .collect::<std::result::Result<Vec<_>, _>>()?
            };
            out.extend(rows);
            return Ok(out);
        }

        let sql = match account_id {
            Some(_) => "SELECT id, account_id, folder_role, uid, message_id_header, thread_id, subject, from_name, from_email, to_recipients, cc_recipients, snippet, body_text, body_html, date_iso, is_read, is_starred, has_attachments, attachments_json FROM messages WHERE account_id = ?1 AND folder_role = ?2 ORDER BY date_iso DESC LIMIT ?3",
            None => "SELECT id, account_id, folder_role, uid, message_id_header, thread_id, subject, from_name, from_email, to_recipients, cc_recipients, snippet, body_text, body_html, date_iso, is_read, is_starred, has_attachments, attachments_json FROM messages WHERE folder_role = ?1 ORDER BY date_iso DESC LIMIT ?2",
        };
        let mut stmt = conn.prepare(sql)?;
        let rows = if let Some(aid) = account_id {
            stmt.query_map(params![aid, folder_role, limit], map_message_row)?
                .collect::<std::result::Result<Vec<_>, _>>()?
        } else {
            stmt.query_map(params![folder_role, limit], map_message_row)?
                .collect::<std::result::Result<Vec<_>, _>>()?
        };
        out.extend(rows);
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
        let q = query.trim();
        if q.is_empty() {
            return self.list_messages(None, "inbox", limit);
        }
        let conn = self.conn.lock().expect("db mutex poisoned");
        let char_count = q.chars().count();
        if char_count >= 3 {
            let escaped = format!("\"{}\"", q.replace('"', "\"\""));
            let mut stmt = conn.prepare(
                r#"
                SELECT m.id, m.account_id, m.folder_role, m.uid, m.message_id_header, m.thread_id,
                       m.subject, m.from_name, m.from_email, m.to_recipients, m.cc_recipients,
                       m.snippet, m.body_text, m.body_html, m.date_iso, m.is_read, m.is_starred,
                       m.has_attachments, m.attachments_json
                FROM messages_fts f
                JOIN messages m ON m.id = f.message_pk
                WHERE messages_fts MATCH ?1
                ORDER BY m.date_iso DESC
                LIMIT ?2
                "#,
            )?;
            let rows = stmt
                .query_map(params![escaped, limit], map_message_row)?
                .collect::<std::result::Result<Vec<_>, _>>()?;
            return Ok(rows);
        }

        let like = format!("%{}%", q);
        let mut stmt = conn.prepare(
            r#"
            SELECT id, account_id, folder_role, uid, message_id_header, thread_id,
                   subject, from_name, from_email, to_recipients, cc_recipients,
                   snippet, body_text, body_html, date_iso, is_read, is_starred,
                   has_attachments, attachments_json
            FROM messages
            WHERE subject LIKE ?1 OR from_name LIKE ?1 OR from_email LIKE ?1 OR body_text LIKE ?1
            ORDER BY date_iso DESC
            LIMIT ?2
            "#,
        )?;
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
}
