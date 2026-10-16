import { createConversationAuditHandler } from '../../server/conversationAudit';

// The approval screen reports approve / reject here; it only adds an audit entry.
export const POST = createConversationAuditHandler();
