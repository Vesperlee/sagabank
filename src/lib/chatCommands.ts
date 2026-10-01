import type { AgentAction, AgentPage } from './agent';
import type { BankNotification } from './demoData';

type CommandContext = { frozen?: boolean; notifications?: BankNotification[] };
type CommandReply = { reply: string; action?: AgentAction };

const destinations: Record<string, AgentPage> = {
  overview: 'overview', home: 'overview', activity: 'activity', cards: 'cards',
  transfer: 'transfer', 'pay & transfer': 'transfer', 'pay and transfer': 'transfer',
  notifications: 'notifications', account: 'account', 'account details': 'account',
  help: 'help', support: 'help', 'help and support': 'help', 'help & support': 'help',
  settings: 'preferences', preferences: 'preferences',
  savings: 'savings', 'savings goal': 'savings', 'savings goals': 'savings',
};

/** A read-only reply from the same records shown by the notification bell. */
export function summarizeNotifications(notifications: BankNotification[] | undefined, unreadOnly = false): string {
  if (notifications === undefined) return 'Your current notifications are unavailable in this chat. Please try again from the updated app.';
  const items = unreadOnly ? notifications.filter(item => !item.read) : notifications;
  if (!items.length) return unreadOnly ? 'You have no unread notifications.' : 'You have no notifications.';
  const unreadCount = items.filter(item => !item.read).length;
  const heading = unreadOnly
    ? `You have ${items.length} unread demo notification${items.length === 1 ? '' : 's'}:`
    : `You have ${items.length} demo notification${items.length === 1 ? '' : 's'} (${unreadCount} unread):`;
  // Keep even a large notification collection within the chat reply limit.
  const visible = items.slice(0, 10).map(item => {
    const body = item.body.length > 420 ? `${item.body.slice(0, 417)}…` : item.body;
    return `• ${item.title}: ${body}`;
  });
  if (items.length > visible.length) visible.push(`Plus ${items.length - visible.length} more notifications.`);
  return [heading, ...visible].join('\n\n');
}

/** Only unambiguous whole commands bypass model interpretation; all other wording goes to AI. */
export function resolveChatCommand(text: string, context: CommandContext): CommandReply | null {
  const command = text.trim().toLowerCase().replace(/\s+/g, ' ')
    .replace(/[.!?]+$/, '').replace(/,? please$/, '')
    .replace(/^(?:please )?(?:(?:can|could|would) you )?(?:please )?/, '');
  const navigation = command.match(/^(?:open|show|go to|take me to) (?:my |the )?(.+?)(?: page| screen| menu)?$/);
  if (navigation) {
    const destination = navigation[1].replace(/^["'“‘](.+)["'”’]$/, '$1');
    const page = Object.hasOwn(destinations, destination) ? destinations[destination] : undefined;
    if (page) return { reply: `Opening ${destination}.`, action: { type: 'open_page', page } };
  }
  const card = command.match(/^(freeze|unfreeze) (?:my |the )?(?:(?:debit|demo) )?card$/);
  if (card) {
    const frozen = card[1] === 'freeze';
    if (context.frozen === frozen) return { reply: `Your demo card is already ${frozen ? 'frozen' : 'active'}.` };
    return {
      reply: `Please review the request to ${card[1]} your demo card on the separate approval screen. Your card has not been changed.`,
      action: { type: 'prepare_card_change', frozen },
    };
  }
  const summary = command.match(/^(?:(?:summari[sz]e|read|give me a summary of) (?:all )?(?:my |the )?|what are my )(unread )?notifications(?: without opening (?:them|the notification (?:icon|menu)))?$/);
  if (summary) return { reply: summarizeNotifications(context.notifications, Boolean(summary[1])) };
  return null;
}
