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

const text = (max: number) => z.object({ bn: z.string().trim().max(max), en: z.string().trim().max(max).optional(), hi: z.string().trim().max(max).optional() });
/** A web link people tap in the apps: https only (never javascript: or data:), or empty for none. */
const httpsUrl = z
  .string()
  .trim()
  .max(500)
  .refine((v) => v === '' || (/^https:\/\//i.test(v) && URL.canParse(v)), 'Links must start with https://');

const sunOffset = z.number().int().min(-180).max(180);
/** Upasona times by the sun: minutes from sunrise (morning) and sunset (evening), negative = before. */
export const sunTimesSchema = z.object({ enabled: z.boolean(), morningOffsetMinutes: sunOffset, eveningOffsetMinutes: sunOffset });
export type SunTimesSetting = z.infer<typeof sunTimesSchema>;

type SettingText = { bn: string; en?: string; hi?: string };
export type PoweredBy = { enabled: boolean; text: SettingText; url: string };
export type SangathanProfile = {
  name: SettingText;
  tagline: SettingText;
  mission: SettingText;
  /** Page with the full principles and aims. */
  missionUrl: string;
  links: { website: string; facebook: string; youtube: string; instagram: string; telegram: string; twitter: string };
  contact: { phone: string; email: string; address: string };
};

/** Every runtime-configurable setting, with its schema and default. Admins edit these in the panel. */
export const SETTINGS = {
  /** Upasona times follow the sun of each region; off = the times typed in the schedule. */
  'upasona.sunTimes': { schema: sunTimesSchema, default: { enabled: true, morningOffsetMinutes: 0, eveningOffsetMinutes: 0 }, public: false },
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
  /** Days before the due day a push reminder goes to members with unpaid dues (0 = on the due day). */
  'membership.reminderOffsets': { schema: z.array(z.number().int().min(0).max(27)).max(10), default: [5, 2, 0] as number[], public: true },
  /**
   * The membership type (code) everyone who signs up to the app gets, active at once with that
   * type's fee; null = sign-ups are not members until they apply or an admin adds them.
   */
  'membership.signupTierCode': { schema: z.string().regex(/^[a-z0-9-_]{2,60}$/).nullable(), default: 'sodosso' as string | null, public: true },
  /** Days after a month's due day (or after joining) that premium stays on while that month is unpaid. */
  'premium.graceDays': { schema: z.number().int().min(0).max(90), default: 15, public: true },
  /** App features only premium members open. Feature keys as in the organisation feature list. */
  'premium.features': {
    schema: z.array(z.enum(['panjika', 'temples', 'chatbot', 'sanskrit', 'audio', 'videos', 'library', 'scripture', 'quiz', 'names', 'kids', 'pandits'])).max(20),
    default: ['panjika', 'temples', 'chatbot', 'sanskrit', 'audio', 'videos'] as string[],
    public: true,
  },
  /** Month bundles offered on the premium screen (each is that many months of dues paid at once). */
  'premium.packages': { schema: z.array(z.number().int().min(1).max(24)).min(1).max(6), default: [1, 3, 6, 12] as number[], public: true },
  /** What premium includes, shown on the premium screen (one line each). */
  'premium.benefits': {
    schema: z.array(z.object({ icon: z.string().max(40), title: z.object({ bn: z.string().max(120), en: z.string().max(120).optional(), hi: z.string().max(120).optional() }), body: z.object({ bn: z.string().max(300), en: z.string().max(300).optional(), hi: z.string().max(300).optional() }).optional() })).max(20),
    default: [
      { icon: 'calendar_month', title: { bn: 'পঞ্জিকা', en: 'Panjika' }, body: { bn: 'তিথি, নক্ষত্র, শুভ সময় ও উৎসবের পূর্ণ পঞ্জিকা', en: 'Full almanac: tithi, nakshatra, auspicious times and festivals' } },
      { icon: 'temple_hindu', title: { bn: 'মন্দির', en: 'Temples' }, body: { bn: 'কাছের মন্দির, সময়সূচি ও দিকনির্দেশ', en: 'Nearby temples, timings and directions' } },
      { icon: 'forum', title: { bn: 'জিজ্ঞাসা', en: 'Ask (Jiggasa)' }, body: { bn: 'শাস্ত্রভিত্তিক প্রশ্নোত্তর', en: 'Answers from approved scriptures' } },
      { icon: 'translate', title: { bn: 'সংস্কৃত ও হিন্দি শিক্ষা', en: 'Sanskrit & Hindi lessons' }, body: { bn: 'ধাপে ধাপে কোর্স, অনুশীলন ও সনদ', en: 'Step-by-step courses, practice and certificates' } },
      { icon: 'music_note', title: { bn: 'ভজন', en: 'Bhajans' }, body: { bn: 'ভজন ও কীর্তনের সম্পূর্ণ সংগ্রহ', en: 'The full bhajan and kirtan collection' } },
      { icon: 'smart_display', title: { bn: 'ভিডিও ও সাধ্যায় ক্লাস রেকর্ডিং', en: 'Videos & sadhay class recordings' }, body: { bn: 'প্রবচন, অনুশীলন ও সাপ্তাহিক ক্লাসের রেকর্ডিং', en: 'Discourses, practice and weekly class recordings' } },
    ] as { icon: string; title: { bn: string; en?: string; hi?: string }; body?: { bn: string; en?: string; hi?: string } }[],
    public: true,
  },
  /** How many months ahead a member may pay in advance. */
  'membership.maxAdvanceMonths': { schema: z.number().int().min(0).max(24), default: 12, public: true },
  /** Where members send dues (shown on the pay screen). */
  'membership.paymentAccounts': { schema: paymentAccounts(['bkash', 'nagad', 'rocket', 'upay', 'bank', 'cash', 'other']), default: [] as PaymentAccount[], public: true },
  /** Where donors send money (shown on the donate screen); empty = the membership accounts above. */
  'donations.paymentAccounts': { schema: paymentAccounts(['bkash', 'nagad', 'rocket', 'upay', 'bank', 'other']), default: [] as PaymentAccount[], public: true },
  /** The "Powered by" line at the foot of the web app and on the app's home, songothon and more screens. */
  'branding.poweredBy': {
    schema: z.object({ enabled: z.boolean(), text: text(120), url: httpsUrl }).refine((v) => !v.enabled || v.text.bn !== '', 'Write the Bangla text, or turn the line off'),
    default: { enabled: true, text: { bn: 'Powered by বাংলাদেশ অগ্নিবীর', en: 'Powered by Bangladesh Agniveer', hi: 'Powered by बांग्लादेश अग्निवीर' }, url: 'https://www.agniveerbangla.org/' } as PoweredBy,
    public: true,
  },
  /** Who the organisation is: the Songothon tab, the principles banner and the web footer. */
  'sangathan.profile': {
    schema: z.object({
      name: text(120).refine((v) => v.bn !== '', 'The organisation needs a Bangla name'),
      tagline: text(200),
      mission: text(1500),
      missionUrl: httpsUrl,
      links: z.object({ website: httpsUrl, facebook: httpsUrl, youtube: httpsUrl, instagram: httpsUrl, telegram: httpsUrl, twitter: httpsUrl }),
      contact: z.object({ phone: z.string().trim().max(40), email: z.union([z.literal(''), z.email()]), address: z.string().trim().max(300) }),
    }),
    default: {
      name: { bn: 'বাংলাদেশ অগ্নিবীর', en: 'Bangladesh Agniveer', hi: 'बांग्लादेश अग्निवीर' },
      tagline: { bn: 'বসুধৈব কুটুম্বকম্: সমগ্র বিশ্ব এক পরিবার', en: 'Vasudhaiva Kutumbakam: the world is one family', hi: 'वसुधैव कुटुम्बकम्: समस्त विश्व एक परिवार' },
      mission: {
        bn: 'এক জাতি, এক পরিবার ও এক মানবতার ধর্মে সবাইকে ঐক্যবদ্ধ করা এবং বেদের জ্ঞান সবার কাছে পৌঁছে দেওয়া।',
        en: 'To unite everyone as one people, one family and one humanity, and to bring the knowledge of the Vedas to all.',
        hi: 'सबको एक जाति, एक परिवार और एक मानवता के धर्म में एकजुट करना, और वेदों का ज्ञान सब तक पहुँचाना।',
      },
      missionUrl: 'https://www.agniveerbangla.org/p/about-us.html',
      links: {
        website: 'https://www.agniveerbangla.org/',
        facebook: 'https://www.facebook.com/BangladeshAgniveerOfficial',
        youtube: 'https://www.youtube.com/c/BangladeshAgniveerOfficial',
        instagram: 'https://www.instagram.com/bangladeshagniveer/',
        telegram: 'https://t.me/agniveerbd',
        twitter: 'https://twitter.com/bdagniveer',
      },
      contact: { phone: '', email: '', address: '' },
    } as SangathanProfile,
    public: true,
  },
  /** Publish the names and positions of members who hold a role. Off until an admin turns it on. */
  'sangathan.showCommittee': { schema: z.boolean(), default: false as boolean, public: true },
  'app.minSupportedVersion': { schema: z.object({ android: z.string(), ios: z.string() }), default: { android: '1.0.0', ios: '1.0.0' }, public: true },
} as const;

export type SettingKey = keyof typeof SETTINGS;
export type SettingValue<K extends SettingKey> = (typeof SETTINGS)[K]['default'];
