import { z } from 'zod';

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
  'chatbot.enabled': { schema: z.boolean(), default: true, public: true },
  'chatbot.blockedTopics': { schema: z.array(z.string().max(100)).max(500), default: [] as string[], public: false },
  'chatbot.disclaimer': { schema: z.object({ bn: z.string(), en: z.string().optional(), hi: z.string().optional() }), default: { bn: 'উত্তরগুলি শুধুমাত্র অনুমোদিত উৎস থেকে নেওয়া। ব্যক্তিগত সিদ্ধান্তের জন্য অভিজ্ঞ গুরু বা আচার্যের পরামর্শ নিন।', en: 'Answers come only from approved sources. For personal decisions, consult an experienced teacher.' }, public: true },
  'pranayam.disclaimer': { schema: z.object({ bn: z.string(), en: z.string().optional(), hi: z.string().optional() }), default: { bn: 'উচ্চ রক্তচাপ, হৃদরোগ, গর্ভাবস্থা, হাঁপানি বা সাম্প্রতিক অস্ত্রোপচার থাকলে প্রাণায়াম শুরুর আগে চিকিৎসকের পরামর্শ নিন। অস্বস্তি হলে সঙ্গে সঙ্গে থামুন।', en: 'If you have high blood pressure, heart disease, are pregnant, have asthma or recent surgery, consult a doctor before practising pranayama. Stop immediately if you feel discomfort.' }, public: true },
  'forum.autoHideThreshold': { schema: z.number().min(0).max(1), default: 0.8, public: false },
  'notifications.defaultQuietHours': { schema: z.object({ start: z.string(), end: z.string() }), default: { start: '22:00', end: '05:00' }, public: true },
  'app.minSupportedVersion': { schema: z.object({ android: z.string(), ios: z.string() }), default: { android: '1.0.0', ios: '1.0.0' }, public: true },
} as const;

export type SettingKey = keyof typeof SETTINGS;
export type SettingValue<K extends SettingKey> = (typeof SETTINGS)[K]['default'];
