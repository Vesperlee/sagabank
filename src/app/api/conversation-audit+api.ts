import { createConversationAuditHandler, createConversationAuditListHandler } from '../../server/conversationAudit';

// The approval screen reports approve / reject here; it only adds an audit entry.
export const POST = createConversationAuditHandler();

// The web log viewer (Settings, "(Admin show logs)") reads the user's own entries.
export const GET = createConversationAuditListHandler();
