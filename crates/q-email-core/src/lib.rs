pub mod db;
pub mod mail_client;
pub mod models;
pub mod oauth;
pub mod providers;
pub mod rules;

use thiserror::Error;

#[derive(Debug, Error)]
pub enum MailError {
    #[error("数据库错误: {0}")]
    Database(#[from] rusqlite::Error),
    #[error("网络 I/O 错误: {0}")]
    Io(#[from] std::io::Error),
    #[error("TLS 握手错误: {0}")]
    Tls(String),
    #[error("IMAP 协议错误: {0}")]
    Imap(String),
    #[error("SMTP 发信错误: {0}")]
    Smtp(String),
    #[error("OAuth2 授权错误: {0}")]
    OAuth(String),
    #[error("参数无效: {0}")]
    InvalidInput(String),
    #[error("未找到记录: {0}")]
    NotFound(String),
}

pub type Result<T> = std::result::Result<T, MailError>;
