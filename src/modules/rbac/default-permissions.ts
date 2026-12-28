import { ADMIN_ACTIONS, ADMIN_MODULES, type AdminAction, type AdminModule, type UserRole } from '../../db/core.schema.js';

const CONTENT: AdminModule[] = [
  'upasona', 'pranayam', 'ashtanga', 'scripture', 'daily_content', 'library', 'panjika', 'audio', 'sanskrit',
  'quiz', 'names', 'kids', 'temples', 'events', 'pandits', 'donations', 'media', 'sources', 'regions',
  'translations', 'chatbot', 'videos',
];

/**
 * What staff limited to one division may open at all, on top of their role's permissions. Every
 * route of the full modules filters by division; the others hold no personal data and are read
 * for form pickers (regions, sources) or posters (media). Anything not listed (users, messaging,
 * audit, pandits, forum…) shows other divisions' people, so it stays with central staff.
 */
export const DIVISION_ACCESS: Partial<Record<AdminModule, readonly AdminAction[]>> = {
  membership: ADMIN_ACTIONS,
  payments: ADMIN_ACTIONS,
  funds: ADMIN_ACTIONS,
  donations: ADMIN_ACTIONS,
  events: ADMIN_ACTIONS,
  regions: ['read'],
  sources: ['read'],
  media: ['read', 'write'],
};

export type PermissionMatrix = Partial<Record<UserRole, Partial<Record<AdminModule, AdminAction[]>>>>;

/** Starting matrix; Super Admin can change it from the admin panel (role_permissions table). */
export function defaultPermissions(): PermissionMatrix {
  const all = Object.fromEntries(ADMIN_MODULES.map((m) => [m, [...ADMIN_ACTIONS]])) as Record<AdminModule, AdminAction[]>;
  const editor: Partial<Record<AdminModule, AdminAction[]>> = { dashboard: ['read'], notifications: ['read', 'write'] };
  const reviewer: Partial<Record<AdminModule, AdminAction[]>> = { dashboard: ['read'] };
  for (const m of CONTENT) {
    editor[m] = ['read', 'write', 'publish', 'delete'];
    reviewer[m] = ['read', 'review'];
  }
  const moderator: Partial<Record<AdminModule, AdminAction[]>> = {
    dashboard: ['read'],
    users: ['read'],
    forum: ['read', 'write', 'review', 'delete'],
    chatbot: ['read', 'review'],
    temples: ['read', 'review'],
    pandits: ['read', 'review'],
    events: ['read', 'review'],
    audit: ['read'],
    // Messaging opens the phone's own SMS/WhatsApp app; a tenant can switch moderators off.
    messaging: ['read', 'write'],
    // No payment gateway: moderators check the transaction IDs donors and members send in.
    payments: ['read', 'review'],
  };
  // Membership holds people's contact details and money: editors manage it, reviewers only read it.
  editor.membership = ['read', 'write'];
  reviewer.membership = ['read'];
  // The organisation's accounts: editors keep them; removing an entry stays with super admins.
  editor.funds = ['read', 'write'];
  editor.messaging = ['read', 'write'];
  editor.payments = ['read', 'review'];
  // Tenants (organisations, their apps and schemas) are platform business: super admins of the main app only.
  return { super_admin: all, editor, content_reviewer: reviewer, moderator };
}
