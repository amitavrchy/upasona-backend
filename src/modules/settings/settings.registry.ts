import { z } from 'zod';

type PaymentAccount = { method: 'bkash' | 'nagad' | 'rocket' | 'upay' | 'bank' | 'cash' | 'other'; label: string; account: string; accountType?: string; instructions?: { bn: string; en?: string; hi?: string } };
const paymentAccounts = (methods: [PaymentAccount['method'], ...PaymentAccount['method'][]]) =>
  z
    .array(
      z.object({
        method: z.enum(methods),
        label: z.string().trim().min(1).max(80),
        account: z.string().trim().max(120),
        accountType: z.string().trim().max(40).optional(),
        instructions: z.object({ bn: z.string().max(500), en: z.string().max(500).optional(), hi: z.string().max(500).optional() }).optional(),
      }),
    )
    .max(10);

/** Every runtime-configurable setting, with its schema and default. Admins edit these in the panel. */
export const SETTINGS = {
  'upasona.missedNudgeDelayMinutes': { schema: z.number().int().min(15).max(720), default: 90, public: false },
  'upasona.preReminderMinutes': { schema: z.number().int().min(1).max(60), default: 10, public: true },
  'upasona.scheduleSyncDays': { schema: z.number().int().min(30).max(90), default: 35, public: true },
  'ashtanga.dailyTargets': {
    schema: z.object({ asanaMinutes: z.number().int().min(1), pranayamaMinutes: z.number().int().min(1), pratyaharaMinutes: z.number().int().min(1), dharanaMinutes: z.number().int().min(1), dhyanaMinutes: z.number().int().min(1) }),
    default: { asanaMinutes: 20, pranayamaMinutes: 10, pratyaharaMinutes: 5, dharanaMinutes: 10, dhyanaMinutes: 15 },
    public: true,
  },
  /** How many of the eight limbs make a day green in the Ashtanga calendar (fewer: yellow). */
  'ashtanga.fullDayLimbs': { schema: z.number().int().min(1).max(8), default: 8, public: true },
  'chatbot.enabled': { schema: z.boolean(), default: true, public: true },
  'chatbot.blockedTopics': { schema: z.array(z.string().max(100)).max(500), default: [] as string[], public: false },
  'chatbot.disclaimer': { schema: z.object({ bn: z.string(), en: z.string().optional(), hi: z.string().optional() }), default: { bn: 'উত্তরগুলি শুধুমাত্র অনুমোদিত উৎস থেকে নেওয়া। ব্যক্তিগত সিদ্ধান্তের জন্য অভিজ্ঞ গুরু বা আচার্যের পরামর্শ নিন।', en: 'Answers come only from approved sources. For personal decisions, consult an experienced teacher.' }, public: true },
  'pranayam.disclaimer': { schema: z.object({ bn: z.string(), en: z.string().optional(), hi: z.string().optional() }), default: { bn: 'উচ্চ রক্তচাপ, হৃদরোগ, গর্ভাবস্থা, হাঁপানি বা সাম্প্রতিক অস্ত্রোপচার থাকলে প্রাণায়াম শুরুর আগে চিকিৎসকের পরামর্শ নিন। অস্বস্তি হলে সঙ্গে সঙ্গে থামুন।', en: 'If you have high blood pressure, heart disease, are pregnant, have asthma or recent surgery, consult a doctor before practising pranayama. Stop immediately if you feel discomfort.' }, public: true },
  'forum.autoHideThreshold': { schema: z.number().min(0).max(1), default: 0.8, public: false },
  'notifications.defaultQuietHours': { schema: z.object({ start: z.string(), end: z.string() }), default: { start: '22:00', end: '05:00' }, public: true },
  'membership.applicationsOpen': { schema: z.boolean(), default: true, public: true },
  /** Dues months and reminder days are counted in this time zone. */
  'membership.timezone': { schema: z.string().min(3).max(64).refine((tz) => Intl.supportedValuesOf('timeZone').includes(tz) || tz === 'UTC', 'Unknown time zone'), default: 'Asia/Dhaka', public: true },
  /** Each month's dues should be paid by this day. */
  'membership.dueDay': { schema: z.number().int().min(1).max(28), default: 10, public: true },
  /** Days of the month a push reminder goes to members with unpaid dues. */
  'membership.reminderDays': { schema: z.array(z.number().int().min(1).max(28)).max(10), default: [1, 10, 20] as number[], public: false },
  /** How many months ahead a member may pay in advance. */
  'membership.maxAdvanceMonths': { schema: z.number().int().min(0).max(24), default: 12, public: true },
  /** Where members send dues (shown on the pay screen). */
  'membership.paymentAccounts': { schema: paymentAccounts(['bkash', 'nagad', 'rocket', 'upay', 'bank', 'cash', 'other']), default: [] as PaymentAccount[], public: true },
  /** Where donors send money (shown on the donate screen); empty = the membership accounts above. */
  'donations.paymentAccounts': { schema: paymentAccounts(['bkash', 'nagad', 'rocket', 'upay', 'bank', 'other']), default: [] as PaymentAccount[], public: true },
  'app.minSupportedVersion': { schema: z.object({ android: z.string(), ios: z.string() }), default: { android: '1.0.0', ios: '1.0.0' }, public: true },
} as const;

export type SettingKey = keyof typeof SETTINGS;
export type SettingValue<K extends SettingKey> = (typeof SETTINGS)[K]['default'];
