use crate::models::{EmailMessage, MailRule, RuleAction, RuleField};

/// 按规则列表顺序对单封邮件执行本地自动过滤（标记已读、自动星标、移至回收站）
pub fn apply_rules_to_message(msg: &mut EmailMessage, rules: &[MailRule]) -> Vec<String> {
    let mut matched_ids = Vec::new();
    for rule in rules {
        if !rule.enabled || rule.contains.trim().is_empty() {
            continue;
        }
        let needle = rule.contains.trim().to_lowercase();
        let haystack = match rule.match_field {
            RuleField::From => format!("{} {}", msg.from_name, msg.from_email).to_lowercase(),
            RuleField::Subject => msg.subject.to_lowercase(),
            RuleField::Body => msg.body_text.to_lowercase(),
        };
        if haystack.contains(&needle) {
            match rule.action {
                RuleAction::MarkRead => msg.is_read = true,
                RuleAction::Star => msg.is_starred = true,
                RuleAction::MoveTrash => msg.folder_role = "trash".to_string(),
            }
            matched_ids.push(rule.id.clone());
        }
    }
    matched_ids
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Utc;

    #[test]
    fn applies_enabled_rules_and_skips_disabled() {
        let mut msg = EmailMessage {
            id: "m1".into(),
            account_id: "a1".into(),
            folder_role: "inbox".into(),
            uid: 1,
            message_id_header: None,
            thread_id: "t1".into(),
            subject: "【紧急】生产服务器告警".into(),
            from_name: "Monitor".into(),
            from_email: "noreply@monitor.local".into(),
            to_recipients: "me@company.com".into(),
            cc_recipients: String::new(),
            snippet: String::new(),
            body_text: "CPU 使用率超过 95%".into(),
            body_html: None,
            date_iso: Utc::now().to_rfc3339(),
            is_read: false,
            is_starred: false,
            has_attachments: false,
            attachments: vec![],
        };

        let rules = vec![
            MailRule {
                id: "r1".into(),
                name: "紧急告警加星".into(),
                enabled: true,
                match_field: RuleField::Subject,
                contains: "紧急".into(),
                action: RuleAction::Star,
            },
            MailRule {
                id: "r2".into(),
                name: "禁用规则不触发".into(),
                enabled: false,
                match_field: RuleField::From,
                contains: "noreply".into(),
                action: RuleAction::MoveTrash,
            },
        ];

        let hits = apply_rules_to_message(&mut msg, &rules);
        assert_eq!(hits, vec!["r1"]);
        assert!(msg.is_starred);
        assert_eq!(msg.folder_role, "inbox");
    }
}
