export type AuthMethod = "auth_code" | "oauth2" | "password";

export interface ProviderPreset {
  id: string;
  name: string;
  domains: string[];
  accentColor: string;
  imapHost: string;
  imapPort: number;
  smtpHost: string;
  smtpPort: number;
  smtpStarttls: boolean;
  authMethod: AuthMethod;
  requiresImapId: boolean;
  oauthAuthUrl?: string | null;
  oauthTokenUrl?: string | null;
  oauthScopes: string[];
  setupHint: string;
}

export interface Account {
  id: string;
  providerId: string;
  displayName: string;
  email: string;
  imapHost: string;
  imapPort: number;
  smtpHost: string;
  smtpPort: number;
  smtpStarttls: boolean;
  authMethod: AuthMethod;
  requiresImapId: boolean;
  accentColor: string;
  lastSyncedAt?: string | null;
  createdAt: string;
}

export interface NewAccountInput {
  providerId: string;
  displayName: string;
  email: string;
  secret: string;
  imapHost: string;
  imapPort: number;
  smtpHost: string;
  smtpPort: number;
  smtpStarttls: boolean;
  authMethod: AuthMethod;
  requiresImapId: boolean;
  accentColor: string;
}

export interface AttachmentMeta {
  filename: string;
  contentType: string;
  sizeBytes: number;
}

export interface AttachmentBlob {
  filename: string;
  contentType: string;
  dataBase64: string;
}

export interface OutgoingAttachment {
  filename: string;
  contentType: string;
  dataBase64: string;
}

export interface EmailMessage {
  id: string;
  accountId: string;
  folderRole: string;
  uid: number;
  messageIdHeader?: string | null;
  threadId: string;
  subject: string;
  fromName: string;
  fromEmail: string;
  toRecipients: string;
  ccRecipients: string;
  snippet: string;
  bodyText: string;
  bodyHtml?: string | null;
  dateIso: string;
  isRead: boolean;
  isStarred: boolean;
  hasAttachments: boolean;
  attachments: AttachmentMeta[];
}

export interface SendMailRequest {
  accountId: string;
  to: string[];
  cc: string[];
  bcc?: string[];
  subject: string;
  bodyText: string;
  bodyHtml?: string | null;
  attachments: OutgoingAttachment[];
}

export interface OutboxItem {
  id: string;
  accountId: string;
  request: SendMailRequest;
  retryCount: number;
  lastError?: string | null;
  createdAt: string;
}

export interface SyncReport {
  accountId: string;
  fetchedCount: number;
  syncedAt: string;
}

export type RuleField = "from" | "subject" | "body";
export type RuleAction = "mark_read" | "star" | "move_trash";

export interface MailRule {
  id: string;
  name: string;
  enabled: boolean;
  matchField: RuleField;
  contains: string;
  action: RuleAction;
}

export interface NewRuleInput {
  name: string;
  matchField: RuleField;
  contains: string;
  action: RuleAction;
}

export interface UnreadCounts {
  totalInbox: number;
  byAccount: Record<string, number>;
  byFolder: Record<string, number>;
}

export interface ContactItem {
  name: string;
  email: string;
}

export interface SaveDraftInput {
  id?: string | null;
  accountId: string;
  to: string;
  cc: string;
  subject: string;
  bodyText: string;
  bodyHtml?: string | null;
}

export type ComposeMode = "new" | "reply" | "reply_all" | "forward" | "draft";

export interface SavedAttachmentItem {
  id: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  sha256: string;
  sourceMessageId?: string | null;
  sourceSubject?: string | null;
  sourceFrom?: string | null;
  note: string;
  savedAt: string;
}
