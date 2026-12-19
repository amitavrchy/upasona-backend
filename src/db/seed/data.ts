// Sample content for `pnpm db:seed`. Everything here is either public-domain Sanskrit source text or
// short editorial text written for the app (CC BY-SA 4.0). Places, people and dates are demo data.
import type { LocalizedText } from '../../common/localized.js';
import type { LevelConfig } from '../../modules/pranayam/pranayam.schema.js';

export const L = (bn: string, en: string, hi?: string): LocalizedText => (hi ? { bn, en, hi } : { bn, en });

export const REGIONS = [
  // Bangladesh's eight divisions: a sadhay is announced to one division, and members pick theirs.
  { code: 'bd', name: L('ঢাকা বিভাগ', 'Dhaka Division', 'ढाका संभाग'), country: 'BD', timezone: 'Asia/Dhaka', latitude: 23.8103, longitude: 90.4125, isDefault: true },
  { code: 'bd-ctg', name: L('চট্টগ্রাম বিভাগ', 'Chattogram Division', 'चट्टग्राम संभाग'), country: 'BD', timezone: 'Asia/Dhaka', latitude: 22.3569, longitude: 91.7832, isDefault: false },
  { code: 'bd-raj', name: L('রাজশাহী বিভাগ', 'Rajshahi Division', 'राजशाही संभाग'), country: 'BD', timezone: 'Asia/Dhaka', latitude: 24.3745, longitude: 88.6042, isDefault: false },
  { code: 'bd-khu', name: L('খুলনা বিভাগ', 'Khulna Division', 'खुलना संभाग'), country: 'BD', timezone: 'Asia/Dhaka', latitude: 22.8456, longitude: 89.5403, isDefault: false },
  { code: 'bd-bar', name: L('বরিশাল বিভাগ', 'Barishal Division', 'बरिशाल संभाग'), country: 'BD', timezone: 'Asia/Dhaka', latitude: 22.701, longitude: 90.3535, isDefault: false },
  { code: 'bd-syl', name: L('সিলেট বিভাগ', 'Sylhet Division', 'सिलहट संभाग'), country: 'BD', timezone: 'Asia/Dhaka', latitude: 24.8949, longitude: 91.8687, isDefault: false },
  { code: 'bd-ran', name: L('রংপুর বিভাগ', 'Rangpur Division', 'रंगपुर संभाग'), country: 'BD', timezone: 'Asia/Dhaka', latitude: 25.7439, longitude: 89.2752, isDefault: false },
  { code: 'bd-mym', name: L('ময়মনসিংহ বিভাগ', 'Mymensingh Division', 'मयमनसिंह संभाग'), country: 'BD', timezone: 'Asia/Dhaka', latitude: 24.7471, longitude: 90.4203, isDefault: false },
  { code: 'in-kol', name: L('ভারত (কলকাতা)', 'India (Kolkata)', 'भारत (कोलकाता)'), country: 'IN', timezone: 'Asia/Kolkata', latitude: 22.5726, longitude: 88.3639, isDefault: false },
];

/** Morning and evening times per region for the 30-day schedule. */
export const SCHEDULE_TIMES: Record<string, { morning: string; evening: string }> = {
  bd: { morning: '05:30', evening: '18:15' },
  'in-kol': { morning: '05:15', evening: '18:00' },
};

export const UPASONA_SESSIONS = [
  {
    slug: 'morning-gayatri',
    slot: 'morning' as const,
    title: L('প্রভাতী উপাসনা — গায়ত্রী', 'Morning upasona: Gayatri', 'प्रातः उपासना — गायत्री'),
    lyrics: { bn: 'ওঁ ভূর্ভুবঃ স্বঃ\nতৎসবিতুর্বরেণ্যং\nভর্গো দেবস্য ধীমহি\nধিয়ো যো নঃ প্রচোদয়াৎ', en: 'Om bhur bhuvah svah\ntat savitur varenyam\nbhargo devasya dhimahi\ndhiyo yo nah prachodayat', sa: 'ॐ भूर्भुवः स्वः\nतत्सवितुर्वरेण्यं\nभर्गो देवस्य धीमहि\nधियो यो नः प्रचोदयात्' },
    meaning: L('আমরা সেই বরণীয় দিব্য জ্যোতির ধ্যান করি; তিনি আমাদের বুদ্ধিকে প্রেরণা দিন।', 'We meditate on the adorable radiance of the divine; may it inspire our understanding.', 'हम उस वरणीय दिव्य तेज का ध्यान करते हैं; वह हमारी बुद्धि को प्रेरित करे।'),
    durationSeconds: 900,
  },
  {
    slug: 'evening-shanti',
    slot: 'evening' as const,
    title: L('সান্ধ্য উপাসনা — শান্তিপাঠ', 'Evening upasona: Shanti path', 'सायं उपासना — शान्ति पाठ'),
    lyrics: { bn: 'অসতো মা সদ্গময়\nতমসো মা জ্যোতির্গময়\nমৃত্যোর্মা অমৃতং গময়\nওঁ শান্তিঃ শান্তিঃ শান্তিঃ', en: 'Asato ma sad gamaya\ntamaso ma jyotir gamaya\nmrityor ma amritam gamaya\nOm shantih shantih shantih', sa: 'असतो मा सद्गमय\nतमसो मा ज्योतिर्गमय\nमृत्योर्मा अमृतं गमय\nॐ शान्तिः शान्तिः शान्तिः' },
    meaning: L('অসত্য থেকে সত্যে, অন্ধকার থেকে আলোয়, মৃত্যু থেকে অমৃতে আমাদের নিয়ে চলো। (বৃহদারণ্যক উপনিষদ ১.৩.২৮)', 'Lead us from the unreal to the real, from darkness to light, from death to immortality. (Brihadaranyaka Upanishad 1.3.28)', 'असत्य से सत्य की ओर, अंधकार से प्रकाश की ओर, मृत्यु से अमरता की ओर ले चलो। (बृहदारण्यक उपनिषद् १.३.२८)'),
    durationSeconds: 600,
  },
];

export const BENEFIT_CARDS = [
  { title: L('নিজেকে নিজেই তোলো', 'Lift yourself by yourself'), quote: L('নিজের দ্বারাই নিজেকে উদ্ধার করো, নিজেকে অবনত কোরো না।', 'Let one raise oneself by oneself, and not let oneself sink.'), body: L('প্রতিদিনের ছোট অভ্যাসই মনকে বন্ধু করে তোলে।', 'Small daily practice is how the mind becomes your friend.'), reference: 'Bhagavad Gita 6.5', weight: 3 },
  { title: L('পরিমিতিতেই যোগ', 'Yoga lives in balance'), quote: L('যার আহার-বিহার, কর্ম ও নিদ্রা পরিমিত, তার যোগ দুঃখ নাশ করে।', 'For one who is moderate in food, rest, work and sleep, yoga destroys sorrow.'), body: L('আজ একটু সময় দিলেই যথেষ্ট — নিয়মিততাই আসল।', 'A few minutes today is enough: regularity is what counts.'), reference: 'Bhagavad Gita 6.17', weight: 2 },
  { title: L('ওঠো, জাগো', 'Arise, awake'), quote: L('ওঠো, জাগো, শ্রেষ্ঠ গুরুর কাছে গিয়ে জ্ঞান লাভ করো।', 'Arise, awake, and learn by approaching the wise.'), body: null, reference: 'Katha Upanishad 1.3.14', weight: 1 },
];

export const NUDGE_TEMPLATES = [
  { kind: 'pre_reminder' as const, title: L('উপাসনার সময় আসছে', 'Upasona in 10 minutes'), body: L('{{slot}} উপাসনা ১০ মিনিট পরে। একটু প্রস্তুত হয়ে নিন।', 'Your {{slot}} upasona starts in 10 minutes.') },
  { kind: 'reminder' as const, title: L('উপাসনার সময়', 'Time for upasona'), body: L('শান্ত হয়ে বসুন — আজকের উপাসনা শুরু করুন।', 'Sit quietly and begin today’s upasona.') },
  { kind: 'missed' as const, title: L('এখনও সময় আছে', 'There is still time'), body: L('আজকের উপাসনা বাকি। কয়েক মিনিটই যথেষ্ট।', 'Today’s upasona is still open. A few minutes is enough.') },
  { kind: 'restart' as const, title: L('আবার শুরু করুন', 'Begin again'), body: L('প্রতিটি দিন নতুন সূচনা। আজ থেকেই আবার শুরু হোক।', 'Every day is a fresh start. Pick it up again today.') },
];

const lv = (level: LevelConfig['level'], inhale: number, holdIn: number, exhale: number, holdOut: number, rounds: number, restSeconds: number, strokesPerRound?: number): LevelConfig =>
  strokesPerRound ? { level, inhale, holdIn, exhale, holdOut, rounds, restSeconds, strokesPerRound } : { level, inhale, holdIn, exhale, holdOut, rounds, restSeconds };

const DOCTOR = L('উচ্চ রক্তচাপ, হৃদরোগ, গর্ভাবস্থা, সাম্প্রতিক অস্ত্রোপচার বা মৃগী থাকলে অনুশীলনের আগে চিকিৎসকের পরামর্শ নিন।', 'If you have high blood pressure, heart disease, epilepsy, are pregnant or recently had surgery, consult a doctor first.');

export const PRANAYAM_TYPES = [
  {
    slug: 'anulom-vilom',
    name: L('অনুলোম-বিলোম', 'Anulom-Vilom', 'अनुलोम-विलोम'),
    summary: L('একান্তর নাসিকায় শ্বাস — মন শান্ত ও ভারসাম্যপূর্ণ করে।', 'Alternate-nostril breathing that calms and balances.'),
    instructions: L('সোজা হয়ে বসুন। ডান বুড়ো আঙুলে ডান নাক বন্ধ করে বাঁ নাকে শ্বাস নিন, তারপর বাঁ নাক বন্ধ করে ডান নাকে ছাড়ুন। এবার ডান নাকে নিয়ে বাঁ নাকে ছাড়ুন — এই এক রাউন্ড।', 'Sit upright. Close the right nostril with the thumb and inhale through the left; close the left and exhale through the right. Inhale right, exhale left: that is one round.'),
    benefits: L('মনোযোগ ও শান্তি বাড়ায়, শ্বাস নিয়মিত করে।', 'Improves focus and calm, steadies the breath.'),
    safetyNotes: L('কখনও জোর করবেন না; মাথা ঘুরলে থামুন।', 'Never strain; stop if you feel dizzy.'),
    contraindications: DOCTOR,
    warningLevel: 'normal' as const,
    technique: 'ratio' as const,
    levels: [lv('beginner', 4, 0, 4, 0, 10, 0), lv('intermediate', 4, 4, 8, 0, 15, 0), lv('advanced', 4, 16, 8, 0, 20, 0)],
  },
  {
    slug: 'kapalbhati',
    name: L('কপালভাতি', 'Kapalbhati', 'कपालभाति'),
    summary: L('দ্রুত সক্রিয় নিঃশ্বাস, নিষ্ক্রিয় শ্বাসগ্রহণ।', 'Rapid active exhalations with passive inhalation.'),
    instructions: L('পেট ভিতরে টেনে নাক দিয়ে ছোট জোরালো নিঃশ্বাস ছাড়ুন; শ্বাস নেওয়া আপনা থেকেই হবে। প্রতি রাউন্ডের পর স্বাভাবিক শ্বাস নিন।', 'Snap the belly in to push short, forceful exhalations through the nose; let inhalation happen on its own. Breathe normally between rounds.'),
    benefits: L('শরীরে উদ্যম ও সতেজতা আনে।', 'Energising and refreshing.'),
    safetyNotes: L('খালি পেটে করুন। ব্যথা, মাথা ঘোরা বা অস্বস্তি হলে সঙ্গে সঙ্গে থামুন।', 'Practise on an empty stomach. Stop at once on pain, dizziness or discomfort.'),
    contraindications: L('উচ্চ রক্তচাপ, হৃদরোগ, হার্নিয়া, গর্ভাবস্থা, মাসিক, মৃগী বা সাম্প্রতিক পেটের অস্ত্রোপচারে করবেন না। চিকিৎসকের পরামর্শ নিন।', 'Avoid with high blood pressure, heart disease, hernia, pregnancy, menstruation, epilepsy or recent abdominal surgery. Consult a doctor.'),
    warningLevel: 'strong' as const,
    technique: 'rapid' as const,
    levels: [lv('beginner', 0, 0, 0, 0, 3, 30, 20), lv('intermediate', 0, 0, 0, 0, 3, 30, 40), lv('advanced', 0, 0, 0, 0, 5, 30, 60)],
  },
  {
    slug: 'bhramari',
    name: L('ভ্রামরী', 'Bhramari', 'भ्रामरी'),
    summary: L('মৌমাছির গুঞ্জনের মতো নিঃশ্বাস।', 'Humming-bee breath.'),
    instructions: L('চোখ বন্ধ করে আঙুলে কান হালকা বন্ধ করুন। গভীর শ্বাস নিয়ে মুখ বন্ধ রেখে “ম্” ধ্বনিতে গুঞ্জন করে ধীরে শ্বাস ছাড়ুন।', 'Close the eyes and gently close the ears with the fingers. Inhale deeply, then exhale slowly while humming “mmm” with the lips closed.'),
    benefits: L('দুশ্চিন্তা কমায়, ঘুমে সহায়তা করে।', 'Eases anxiety and helps sleep.'),
    safetyNotes: L('কানে সংক্রমণ থাকলে করবেন না।', 'Skip it with an ear infection.'),
    contraindications: DOCTOR,
    warningLevel: 'normal' as const,
    technique: 'ratio' as const,
    levels: [lv('beginner', 4, 0, 8, 0, 5, 5), lv('intermediate', 4, 0, 10, 0, 7, 5), lv('advanced', 5, 0, 12, 0, 9, 5)],
  },
  {
    slug: 'ujjayi',
    name: L('উজ্জায়ী', 'Ujjayi', 'उज्जायी'),
    summary: L('কণ্ঠ সামান্য সংকুচিত রেখে সমুদ্র-ধ্বনির শ্বাস।', 'Ocean-sounding breath with a slightly narrowed throat.'),
    instructions: L('কণ্ঠ সামান্য সংকুচিত করে নাক দিয়ে ধীরে শ্বাস নিন ও ছাড়ুন, যেন মৃদু সমুদ্রের শব্দ হয়।', 'Narrow the throat slightly and breathe slowly through the nose, making a soft ocean-like sound.'),
    benefits: L('মন স্থির করে, মনোযোগ বাড়ায়।', 'Steadies the mind and sharpens attention.'),
    safetyNotes: L('গলায় চাপ দেবেন না।', 'Do not squeeze the throat.'),
    contraindications: DOCTOR,
    warningLevel: 'normal' as const,
    technique: 'ratio' as const,
    levels: [lv('beginner', 4, 0, 6, 0, 10, 0), lv('intermediate', 5, 2, 8, 0, 12, 0), lv('advanced', 6, 4, 10, 0, 15, 0)],
  },
  {
    slug: 'sheetali',
    name: L('শীতলী', 'Sheetali', 'शीतली'),
    summary: L('জিভ গোল করে শীতল শ্বাস।', 'Cooling breath through a rolled tongue.'),
    instructions: L('জিভ নলের মতো গোল করে মুখ দিয়ে শ্বাস নিন, মুখ বন্ধ করে নাক দিয়ে ছাড়ুন।', 'Roll the tongue into a tube and inhale through it; close the mouth and exhale through the nose.'),
    benefits: L('শরীর শীতল করে, মন শান্ত করে।', 'Cools the body and calms the mind.'),
    safetyNotes: L('শীতকালে, সর্দি-কাশি বা হাঁপানিতে এড়িয়ে চলুন।', 'Avoid in cold weather, with a cold, cough or asthma.'),
    contraindications: L('নিম্ন রক্তচাপ বা শ্বাসকষ্টে চিকিৎসকের পরামর্শ নিন।', 'Consult a doctor with low blood pressure or respiratory illness.'),
    warningLevel: 'caution' as const,
    technique: 'ratio' as const,
    levels: [lv('beginner', 4, 0, 6, 0, 8, 0), lv('intermediate', 5, 2, 8, 0, 10, 0), lv('advanced', 6, 4, 8, 0, 12, 0)],
  },
  {
    slug: 'bhastrika',
    name: L('ভস্ত্রিকা', 'Bhastrika', 'भस्त्रिका'),
    summary: L('হাপরের মতো জোরালো শ্বাস নেওয়া ও ছাড়া।', 'Bellows breath: forceful inhalation and exhalation.'),
    instructions: L('নাক দিয়ে সমান জোরে দ্রুত শ্বাস নিন ও ছাড়ুন। প্রতি রাউন্ডের পর স্বাভাবিক ধীর শ্বাস নিন।', 'Breathe in and out through the nose quickly and with equal force. Rest with slow natural breaths between rounds.'),
    benefits: L('শক্তি ও উষ্ণতা বাড়ায়।', 'Raises energy and warmth.'),
    safetyNotes: L('ধীরে শুরু করুন; মাথা ঘুরলে সঙ্গে সঙ্গে থামুন।', 'Start slowly; stop immediately if you feel light-headed.'),
    contraindications: L('উচ্চ রক্তচাপ, হৃদরোগ, গর্ভাবস্থা, মৃগী, হার্নিয়া বা চোখের সমস্যায় করবেন না। অবশ্যই চিকিৎসকের পরামর্শ নিন।', 'Avoid with high blood pressure, heart disease, pregnancy, epilepsy, hernia or eye conditions. Consult a doctor first.'),
    warningLevel: 'strong' as const,
    technique: 'rapid' as const,
    levels: [lv('beginner', 0, 0, 0, 0, 3, 30, 10), lv('intermediate', 0, 0, 0, 0, 3, 30, 20), lv('advanced', 0, 0, 0, 0, 5, 30, 30)],
  },
];

export const PRANAYAM_VOICE_CUES = {
  inhale: L('শ্বাস নিন', 'Breathe in', 'श्वास लें'),
  holdIn: L('ধরে রাখুন', 'Hold', 'रोकें'),
  exhale: L('শ্বাস ছাড়ুন', 'Breathe out', 'श्वास छोड़ें'),
  rest: L('বিশ্রাম', 'Rest', 'विश्राम'),
  finish: L('অনুশীলন সম্পূর্ণ', 'Session complete', 'अभ्यास पूर्ण'),
};

export const ASHTANGA_LIMBS = [
  { limb: 'yama' as const, sanskrit: 'यम', name: L('যম', 'Yama'), summary: L('অন্যের প্রতি সংযম', 'Restraints toward others'), description: L('অহিংসা, সত্য, অস্তেয়, ব্রহ্মচর্য ও অপরিগ্রহ — সমাজে আচরণের পাঁচ নীতি।', 'Non-violence, truthfulness, non-stealing, moderation and non-possessiveness: five principles of conduct.') },
  { limb: 'niyama' as const, sanskrit: 'नियम', name: L('নিয়ম', 'Niyama'), summary: L('নিজের প্রতি শৃঙ্খলা', 'Observances toward oneself'), description: L('শৌচ, সন্তোষ, তপঃ, স্বাধ্যায় ও ঈশ্বরপ্রণিধান — ব্যক্তিগত সাধনার পাঁচ অভ্যাস।', 'Cleanliness, contentment, discipline, self-study and surrender to the divine.') },
  { limb: 'asana' as const, sanskrit: 'आसन', name: L('আসন', 'Asana'), summary: L('স্থির ও সুখকর ভঙ্গি', 'Steady, comfortable posture'), description: L('স্থিরসুখমাসনম্ — যে ভঙ্গি স্থির ও আরামদায়ক।', 'Sthira-sukham asanam: posture that is steady and at ease (Yoga Sutra 2.46).') },
  { limb: 'pranayama' as const, sanskrit: 'प्राणायाम', name: L('প্রাণায়াম', 'Pranayama'), summary: L('শ্বাসের নিয়ন্ত্রণ', 'Regulation of breath'), description: L('শ্বাস-প্রশ্বাসের গতি নিয়ন্ত্রণ; প্রাণায়াম বিভাগের সেশন এখানে স্বয়ংক্রিয়ভাবে যোগ হয়।', 'Regulating the flow of breath. Sessions from the Pranayam section count here automatically.') },
  { limb: 'pratyahara' as const, sanskrit: 'प्रत्याहार', name: L('প্রত্যাহার', 'Pratyahara'), summary: L('ইন্দ্রিয় প্রত্যাহার', 'Withdrawal of the senses'), description: L('ইন্দ্রিয়কে বাইরের বিষয় থেকে ভিতরে ফিরিয়ে আনা।', 'Turning the senses inward, away from their objects.') },
  { limb: 'dharana' as const, sanskrit: 'धारणा', name: L('ধারণা', 'Dharana'), summary: L('একাগ্রতা', 'Concentration'), description: L('মনকে একটি বিষয়ে স্থির রাখা।', 'Holding the mind on a single point.') },
  { limb: 'dhyana' as const, sanskrit: 'ध्यान', name: L('ধ্যান', 'Dhyana'), summary: L('ধ্যান', 'Meditation'), description: L('একাগ্রতা যখন অবিচ্ছিন্ন প্রবাহে পরিণত হয়।', 'When concentration becomes an unbroken flow.') },
  { limb: 'samadhi' as const, sanskrit: 'समाधि', name: L('সমাধি', 'Samadhi'), summary: L('আত্মমগ্নতা', 'Absorption'), description: L('ধ্যেয় বিষয়ে সম্পূর্ণ লীন হওয়া। এখানে দিনের শেষে নীরব আত্মচিন্তন লিখুন।', 'Complete absorption. Use it for a quiet reflection at the end of the day.') },
];

export const ASHTANGA_ITEMS = [
  ['yama', 'ahimsa', L('অহিংসা', 'Ahimsa (non-violence)')],
  ['yama', 'satya', L('সত্য', 'Satya (truthfulness)')],
  ['yama', 'asteya', L('অস্তেয়', 'Asteya (non-stealing)')],
  ['yama', 'brahmacharya', L('ব্রহ্মচর্য', 'Brahmacharya (moderation)')],
  ['yama', 'aparigraha', L('অপরিগ্রহ', 'Aparigraha (non-possessiveness)')],
  ['niyama', 'shaucha', L('শৌচ', 'Shaucha (cleanliness)')],
  ['niyama', 'santosha', L('সন্তোষ', 'Santosha (contentment)')],
  ['niyama', 'tapas', L('তপঃ', 'Tapas (discipline)')],
  ['niyama', 'svadhyaya', L('স্বাধ্যায়', 'Svadhyaya (self-study)')],
  ['niyama', 'ishvara-pranidhana', L('ঈশ্বরপ্রণিধান', 'Ishvara pranidhana (surrender)')],
] as const;

export const ASHTANGA_PROMPTS = [
  L('আজ কোন মুহূর্তে মন সবচেয়ে শান্ত ছিল?', 'When was your mind most still today?'),
  L('আজ কার প্রতি কৃতজ্ঞ বোধ করছেন?', 'Who are you grateful for today?'),
  L('কোন ভাবনা বারবার ফিরে আসছিল? তাকে কীভাবে দেখলেন?', 'Which thought kept returning, and how did you meet it?'),
];

/** Verse counts of the Gita's 18 chapters (700 verses), for plan ranges. */
export const GITA_CHAPTER_VERSES = [47, 72, 43, 42, 29, 47, 30, 28, 34, 42, 55, 20, 35, 27, 20, 24, 28, 78];

export const GITA_VERSES = [
  {
    chapter: 2,
    number: 14,
    devanagari: 'मात्रास्पर्शास्तु कौन्तेय शीतोष्णसुखदुःखदाः ।\nआगमापायिनोऽनित्यास्तांस्तितिक्षस्व भारत ॥',
    transliteration: { bn: 'মাত্রাস্পর্শাস্তু কৌন্তেয় শীতোষ্ণসুখদুঃখদাঃ।\nআগমাপায়িনোঽনিত্যাস্তাংস্তিতিক্ষস্ব ভারত॥', en: 'mātrā-sparśās tu kaunteya śītoṣṇa-sukha-duḥkha-dāḥ\nāgamāpāyino ’nityās tāṁs titikṣasva bhārata', hi: 'मात्रास्पर्शास्तु कौन्तेय शीतोष्णसुखदुःखदाः।\nआगमापायिनोऽनित्यास्तांस्तितिक्षस्व भारत॥' },
    wordMeanings: [
      { word: 'mātrā-sparśāḥ', meaning: L('ইন্দ্রিয় ও বিষয়ের সংযোগ', 'contact of the senses with objects') },
      { word: 'āgama-apāyinaḥ', meaning: L('আসে ও যায়', 'coming and going') },
      { word: 'titikṣasva', meaning: L('সহ্য করো', 'endure') },
    ],
    translation: L('হে কৌন্তেয়, ইন্দ্রিয় ও বিষয়ের সংযোগে শীত-উষ্ণ, সুখ-দুঃখ জন্মায়। এগুলি আসে ও যায়, অনিত্য; হে ভারত, এগুলি সহ্য করো।', 'O son of Kunti, the contact of the senses with their objects gives cold and heat, pleasure and pain. They come and go and do not last; bear them patiently, O Bharata.', 'हे कौन्तेय, इन्द्रियों और विषयों के संयोग से सर्दी-गर्मी, सुख-दुःख होते हैं। ये आते-जाते हैं और अनित्य हैं; हे भारत, इन्हें सहन करो।'),
    commentary: L('বাইরের অবস্থা বদলায়; সাধনার লক্ষ্য হল ভিতরের স্থিরতা, যা পরিস্থিতির উপর নির্ভর করে না।', 'Outer conditions keep changing; practice aims at an inner steadiness that does not depend on them.'),
  },
  {
    chapter: 2,
    number: 47,
    devanagari: 'कर्मण्येवाधिकारस्ते मा फलेषु कदाचन ।\nमा कर्मफलहेतुर्भूर्मा ते सङ्गोऽस्त्वकर्मणि ॥',
    transliteration: { bn: 'কর্মণ্যেবাধিকারস্তে মা ফলেষু কদাচন।\nমা কর্মফলহেতুর্ভূর্মা তে সঙ্গোঽস্ত্বকর্মণি॥', en: 'karmaṇy evādhikāras te mā phaleṣu kadācana\nmā karma-phala-hetur bhūr mā te saṅgo ’stv akarmaṇi', hi: 'कर्मण्येवाधिकारस्ते मा फलेषु कदाचन।\nमा कर्मफलहेतुर्भूर्मा ते सङ्गोऽस्त्वकर्मणि॥' },
    wordMeanings: [
      { word: 'karmaṇi', meaning: L('কর্মে', 'in action') },
      { word: 'adhikāraḥ', meaning: L('অধিকার', 'right') },
      { word: 'phaleṣu', meaning: L('ফলে', 'in the fruits') },
      { word: 'akarmaṇi', meaning: L('কর্ম না করায়', 'in inaction') },
    ],
    translation: L('তোমার অধিকার কেবল কর্মে, কখনও কর্মফলে নয়। কর্মফলকে কর্মের উদ্দেশ্য কোরো না, আবার কর্ম না করার প্রতিও আসক্ত হয়ো না।', 'Your right is to action alone, never to its fruits. Do not let the fruit be your motive, nor be attached to inaction.', 'तुम्हारा अधिकार केवल कर्म में है, फल में कभी नहीं। कर्मफल को कर्म का हेतु मत बनाओ, और न ही अकर्म में आसक्ति रखो।'),
    commentary: L('ফলের চিন্তা ছেড়ে মন দিয়ে কাজ করলে উদ্বেগ কমে এবং কাজের মান বাড়ে।', 'Working wholeheartedly without fixing on the outcome lowers anxiety and improves the work itself.'),
  },
  {
    chapter: 2,
    number: 48,
    devanagari: 'योगस्थः कुरु कर्माणि सङ्गं त्यक्त्वा धनञ्जय ।\nसिद्ध्यसिद्ध्योः समो भूत्वा समत्वं योग उच्यते ॥',
    transliteration: { bn: 'যোগস্থঃ কুরু কর্মাণি সঙ্গং ত্যক্ত্বা ধনঞ্জয়।\nসিদ্ধ্যসিদ্ধ্যোঃ সমো ভূত্বা সমত্বং যোগ উচ্যতে॥', en: 'yoga-sthaḥ kuru karmāṇi saṅgaṁ tyaktvā dhanañjaya\nsiddhy-asiddhyoḥ samo bhūtvā samatvaṁ yoga ucyate', hi: 'योगस्थः कुरु कर्माणि सङ्गं त्यक्त्वा धनञ्जय।\nसिद्ध्यसिद्ध्योः समो भूत्वा समत्वं योग उच्यते॥' },
    wordMeanings: [
      { word: 'yoga-sthaḥ', meaning: L('যোগে স্থিত', 'established in yoga') },
      { word: 'samatvam', meaning: L('সমভাব', 'evenness of mind') },
    ],
    translation: L('হে ধনঞ্জয়, আসক্তি ত্যাগ করে, সিদ্ধি ও অসিদ্ধিতে সমভাব রেখে যোগস্থ হয়ে কর্ম করো; এই সমত্বকেই যোগ বলা হয়।', 'Established in yoga, act without attachment, O Dhananjaya, even-minded in success and failure. This evenness is called yoga.', 'हे धनंजय, आसक्ति त्यागकर, सिद्धि और असिद्धि में समान रहकर, योग में स्थित होकर कर्म करो; यह समत्व ही योग कहलाता है।'),
    commentary: L('সাফল্য ও ব্যর্থতায় সমান থাকার অভ্যাসই যোগের দৈনন্দিন রূপ।', 'Staying even through success and failure is yoga in everyday life.'),
  },
];

export const ISHA_VERSES = [
  {
    chapter: 1,
    number: 1,
    devanagari: 'ईशा वास्यमिदं सर्वं यत्किञ्च जगत्यां जगत् ।\nतेन त्यक्तेन भुञ्जीथा मा गृधः कस्यस्विद्धनम् ॥',
    transliteration: { bn: 'ঈশা বাস্যমিদং সর্বং যৎকিঞ্চ জগত্যাং জগৎ।\nতেন ত্যক্তেন ভুঞ্জীথা মা গৃধঃ কস্যস্বিদ্ধনম্॥', en: 'īśā vāsyam idaṁ sarvaṁ yat kiñca jagatyāṁ jagat\ntena tyaktena bhuñjīthā mā gṛdhaḥ kasya svid dhanam', hi: 'ईशा वास्यमिदं सर्वं यत्किञ्च जगत्यां जगत्।\nतेन त्यक्तेन भुञ्जीथा मा गृधः कस्यस्विद्धनम्॥' },
    wordMeanings: [
      { word: 'īśā vāsyam', meaning: L('ঈশ্বরে পরিব্যাপ্ত', 'pervaded by the Lord') },
      { word: 'tyaktena', meaning: L('ত্যাগের দ্বারা', 'through renunciation') },
    ],
    translation: L('এই জগতে যা কিছু চলমান, সবই ঈশ্বরে পরিব্যাপ্ত। ত্যাগের মাধ্যমে ভোগ করো; কারও ধনে লোভ কোরো না।', 'All this, whatever moves in this moving world, is pervaded by the Lord. Enjoy through renunciation; do not covet anyone’s wealth.', 'इस जगत में जो कुछ भी गतिशील है, वह सब ईश्वर से व्याप्त है। त्याग के साथ भोग करो; किसी के धन का लोभ मत करो।'),
    commentary: null,
  },
  {
    chapter: 1,
    number: 2,
    devanagari: 'कुर्वन्नेवेह कर्माणि जिजीविषेच्छतं समाः ।\nएवं त्वयि नान्यथेतोऽस्ति न कर्म लिप्यते नरे ॥',
    transliteration: { bn: 'কুর্বন্নেবেহ কর্মাণি জিজীবিষেচ্ছতং সমাঃ।\nএবং ত্বয়ি নান্যথেতোঽস্তি ন কর্ম লিপ্যতে নরে॥', en: 'kurvann eveha karmāṇi jijīviṣec chataṁ samāḥ\nevaṁ tvayi nānyatheto ’sti na karma lipyate nare', hi: 'कुर्वन्नेवेह कर्माणि जिजीविषेच्छतं समाः।\nएवं त्वयि नान्यथेतोऽस्ति न कर्म लिप्यते नरे॥' },
    wordMeanings: [{ word: 'jijīviṣet', meaning: L('বাঁচতে ইচ্ছা করো', 'may one wish to live') }],
    translation: L('এই জগতে কর্ম করেই শত বছর বাঁচার ইচ্ছা করো। এভাবেই, অন্যভাবে নয়, কর্ম মানুষকে আবদ্ধ করে না।', 'Doing one’s work here, one may wish to live a hundred years. So, and not otherwise, action does not bind a person.', 'यहाँ कर्म करते हुए ही सौ वर्ष जीने की इच्छा करो। इसी प्रकार, अन्यथा नहीं, कर्म मनुष्य को बाँधता नहीं।'),
    commentary: null,
  },
];

export const DAILY_MANTRAS = [
  { title: L('গায়ত্রী মন্ত্র', 'Gayatri Mantra', 'गायत्री मंत्र'), sanskrit: 'ॐ भूर्भुवः स्वः तत्सवितुर्वरेण्यं भर्गो देवस्य धीमहि धियो यो नः प्रचोदयात् ॥', transliteration: { bn: 'ওঁ ভূর্ভুবঃ স্বঃ তৎসবিতুর্বরেণ্যং ভর্গো দেবস্য ধীমহি ধিয়ো যো নঃ প্রচোদয়াৎ', en: 'om bhūr bhuvaḥ svaḥ tat savitur vareṇyaṁ bhargo devasya dhīmahi dhiyo yo naḥ pracodayāt' }, meaning: L('আমরা সেই বরণীয় দিব্য জ্যোতির ধ্যান করি; তিনি আমাদের বুদ্ধিকে প্রেরণা দিন। (ঋগ্বেদ ৩.৬২.১০)', 'We meditate on the adorable radiance of the divine; may it inspire our understanding. (Rigveda 3.62.10)') },
  { title: L('মহামৃত্যুঞ্জয় মন্ত্র', 'Mahamrityunjaya Mantra', 'महामृत्युंजय मंत्र'), sanskrit: 'ॐ त्र्यम्बकं यजामहे सुगन्धिं पुष्टिवर्धनम् । उर्वारुकमिव बन्धनान्मृत्योर्मुक्षीय मामृतात् ॥', transliteration: { bn: 'ওঁ ত্র্যম্বকং যজামহে সুগন্ধিং পুষ্টিবর্ধনম্। উর্বারুকমিব বন্ধনান্মৃত্যোর্মুক্ষীয় মামৃতাৎ॥', en: 'om tryambakaṁ yajāmahe sugandhiṁ puṣṭi-vardhanam, urvārukam iva bandhanān mṛtyor mukṣīya māmṛtāt' }, meaning: L('আমরা ত্রিনয়নকে উপাসনা করি, যিনি সুগন্ধময় ও পুষ্টিবর্ধক। পাকা ফল যেমন বোঁটা থেকে মুক্ত হয়, তেমনি মৃত্যু থেকে মুক্ত করো, অমৃত থেকে নয়। (ঋগ্বেদ ৭.৫৯.১২)', 'We worship the three-eyed one, fragrant and nourishing. As a ripe fruit is freed from its stem, free us from death, not from immortality. (Rigveda 7.59.12)') },
  { title: L('শান্তি মন্ত্র', 'Peace Mantra', 'शांति मंत्र'), sanskrit: 'सर्वे भवन्तु सुखिनः सर्वे सन्तु निरामयाः । सर्वे भद्राणि पश्यन्तु मा कश्चिद्दुःखभाग्भवेत् ॥', transliteration: { bn: 'সর্বে ভবন্তু সুখিনঃ সর্বে সন্তু নিরাময়াঃ। সর্বে ভদ্রাণি পশ্যন্তু মা কশ্চিদ্দুঃখভাগ্ভবেৎ॥', en: 'sarve bhavantu sukhinaḥ sarve santu nirāmayāḥ, sarve bhadrāṇi paśyantu mā kaścid duḥkha-bhāg bhavet' }, meaning: L('সকলে সুখী হোক, সকলে নীরোগ হোক, সকলে মঙ্গল দেখুক, কেউ যেন দুঃখ না পায়।', 'May all be happy, may all be free from illness, may all see what is good, may no one suffer.') },
  { title: L('পূর্ণমদঃ শান্তিপাঠ', 'Purnamadah Invocation', 'पूर्णमदः शान्तिपाठ'), sanskrit: 'ॐ पूर्णमदः पूर्णमिदं पूर्णात्पूर्णमुदच्यते । पूर्णस्य पूर्णमादाय पूर्णमेवावशिष्यते ॥', transliteration: { bn: 'ওঁ পূর্ণমদঃ পূর্ণমিদং পূর্ণাৎপূর্ণমুদচ্যতে। পূর্ণস্য পূর্ণমাদায় পূর্ণমেবাবশিষ্যতে॥', en: 'om pūrṇam adaḥ pūrṇam idaṁ pūrṇāt pūrṇam udacyate, pūrṇasya pūrṇam ādāya pūrṇam evāvaśiṣyate' }, meaning: L('ওটি পূর্ণ, এটি পূর্ণ; পূর্ণ থেকে পূর্ণ উদিত হয়। পূর্ণ থেকে পূর্ণ নিলেও পূর্ণই অবশিষ্ট থাকে। (ঈশোপনিষদ শান্তিপাঠ)', 'That is whole, this is whole; from the whole the whole arises. Taking the whole from the whole, the whole remains. (Isha Upanishad invocation)') },
];

/** Bedtime (shayan) mantras, pushed at night. */
export const NIGHT_MANTRAS = [
  {
    slot: 'night' as const,
    title: L('শয়ন মন্ত্র (শিবসংকল্প)', 'Bedtime Mantra (Shivasankalpa)', 'शयन मंत्र (शिवसंकल्प)'),
    sanskrit: 'सुषारथिरश्वानिव यन्मनुष्यान्नेनीयतेऽभीशुभिर्वाजिन इव । हृत्प्रतिष्ठं यदजिरं जविष्ठं तन्मे मनः शिवसङ्कल्पमस्तु ॥',
    transliteration: { bn: 'সুষারথিরশ্বানিব যন্মনুষ্যান্নেনীয়তেঽভীশুভির্বাজিন ইব। হৃৎপ্রতিষ্ঠং যদজিরং জবিষ্ঠং তন্মে মনঃ শিবসঙ্কল্পমস্তু॥', en: 'suṣārathir aśvān iva yan manuṣyān nenīyate ’bhīśubhir vājina iva, hṛt-pratiṣṭhaṁ yad ajiraṁ javiṣṭhaṁ tan me manaḥ śiva-saṅkalpam astu' },
    meaning: L('দক্ষ সারথি যেমন লাগাম দিয়ে ঘোড়াকে চালায়, তেমনি যে মন মানুষকে চালিত করে; যা হৃদয়ে প্রতিষ্ঠিত, অজর ও অতি দ্রুতগামী, আমার সেই মন শুভ সংকল্পময় হোক। (যজুর্বেদ ৩৪.৬)', 'As a good charioteer guides horses with the reins, the mind guides people; seated in the heart, ageless and swiftest: may that mind of mine be filled with good resolve. (Yajurveda 34.6)'),
  },
];

/**
 * Membership types: committee members and followers are added by admins with their own monthly
 * dues; general members (sodosso) all pay one fee, and everyone who signs up to the app joins as one.
 * Fees are demo values in paisa.
 */
export const MEMBERSHIP_TIERS = [
  { code: 'sangothonik', name: L('সাংগঠনিক', 'Organisational', 'संगठनात्मक'), description: L('সংগঠনের দায়িত্বপ্রাপ্ত সদস্য; চাঁদা সদস্যভেদে নির্ধারিত।', 'Office-bearing member; dues set per member.'), monthlyFee: 50000, uniformFee: false, openForApplication: false, sortOrder: 0 },
  { code: 'onushari', name: L('অনুসারী', 'Follower', 'अनुयायी'), description: L('নিয়মিত অনুসারী; চাঁদা সদস্যভেদে নির্ধারিত।', 'Regular follower; dues set per member.'), monthlyFee: 20000, uniformFee: false, openForApplication: false, sortOrder: 1 },
  { code: 'sodosso', name: L('সদস্য', 'Member', 'सदस्य'), description: L('সাধারণ সদস্য; সবার মাসিক চাঁদা একই। চাঁদা দিলে প্রিমিয়াম সুবিধা।', 'General member; everyone pays the same monthly dues, which unlock premium.'), monthlyFee: 10000, uniformFee: true, openForApplication: true, sortOrder: 2 },
];

/** The daily conduct tracker (dainik jibonachoron), column by column as on the printed sheet. */
export const CONDUCT_ITEMS: { key: string; name: LocalizedText; groupName?: LocalizedText; icon: string; timeOfDay: 'morning' | 'day' | 'evening' | 'any' }[] = [
  { key: 'morning_mantra', name: L('প্রাতঃকালীন মন্ত্র', 'Morning mantra', 'प्रातःकालीन मंत्र'), icon: 'wb_twilight', timeOfDay: 'morning' },
  { key: 'yoga', name: L('যোগাভ্যাস', 'Yoga practice', 'योगाभ्यास'), icon: 'self_improvement', timeOfDay: 'morning' },
  { key: 'sandhya_morning', name: L('সন্ধ্যোপাসনা · প্রাতঃকাল', 'Sandhya · morning', 'संध्योपासना · प्रातःकाल'), groupName: L('ব্রহ্মযজ্ঞ', 'Brahmayajna', 'ब्रह्मयज्ञ'), icon: 'light_mode', timeOfDay: 'morning' },
  { key: 'sandhya_evening', name: L('সন্ধ্যোপাসনা · সায়ংকাল', 'Sandhya · evening', 'संध्योपासना · सायंकाल'), groupName: L('ব্রহ্মযজ্ঞ', 'Brahmayajna', 'ब्रह्मयज्ञ'), icon: 'nights_stay', timeOfDay: 'evening' },
  { key: 'swadhyay', name: L('স্বাধ্যায়', 'Swadhyay (study)', 'स्वाध्याय'), groupName: L('ব্রহ্মযজ্ঞ', 'Brahmayajna', 'ब्रह्मयज्ञ'), icon: 'menu_book', timeOfDay: 'any' },
  { key: 'devayajna_morning', name: L('দেবযজ্ঞ · প্রাতঃকাল', 'Devayajna · morning', 'देवयज्ञ · प्रातःकाल'), groupName: L('দেবযজ্ঞ', 'Devayajna', 'देवयज्ञ'), icon: 'local_fire_department', timeOfDay: 'morning' },
  { key: 'devayajna_evening', name: L('দেবযজ্ঞ · সায়ংকাল', 'Devayajna · evening', 'देवयज्ञ · सायंकाल'), groupName: L('দেবযজ্ঞ', 'Devayajna', 'देवयज्ञ'), icon: 'local_fire_department', timeOfDay: 'evening' },
  { key: 'pitriyajna', name: L('পিতৃযজ্ঞ', 'Pitriyajna (serving parents)', 'पितृयज्ञ'), icon: 'family_restroom', timeOfDay: 'any' },
  { key: 'aryakriti', name: L('আর্যকৃতি (অতিথিযজ্ঞ · ভূতযজ্ঞ)', 'Aryakriti (guests · all beings)', 'आर्यकृति (अतिथियज्ञ · भूतयज्ञ)'), icon: 'volunteer_activism', timeOfDay: 'any' },
  { key: 'bath_mantra', name: L('স্নান মন্ত্র', 'Bath mantra', 'स्नान मंत्र'), icon: 'water_drop', timeOfDay: 'morning' },
  { key: 'meal_morning', name: L('আহারের মন্ত্র · সকাল', 'Meal mantra · morning', 'आहार मंत्र · सुबह'), groupName: L('আহারের মন্ত্র', 'Meal mantra', 'आहार मंत्र'), icon: 'restaurant', timeOfDay: 'morning' },
  { key: 'meal_noon', name: L('আহারের মন্ত্র · দুপুর', 'Meal mantra · noon', 'आहार मंत्र · दोपहर'), groupName: L('আহারের মন্ত্র', 'Meal mantra', 'आहार मंत्र'), icon: 'restaurant', timeOfDay: 'day' },
  { key: 'meal_night', name: L('আহারের মন্ত্র · রাত', 'Meal mantra · night', 'आहार मंत्र · रात'), groupName: L('আহারের মন্ত্র', 'Meal mantra', 'आहार मंत्र'), icon: 'restaurant', timeOfDay: 'evening' },
  { key: 'bedtime_mantra', name: L('শয়ন মন্ত্র', 'Bedtime mantra', 'शयन मंत्र'), icon: 'bedtime', timeOfDay: 'evening' },
];

export const MOTIVATION = [
  { kind: 'quote' as const, body: L('ওঠো, জাগো, লক্ষ্যে না পৌঁছানো পর্যন্ত থেমো না।', 'Arise, awake, and stop not till the goal is reached.'), author: 'Swami Vivekananda' },
  { kind: 'thought' as const, body: L('আজকের পাঁচ মিনিটের নীরবতা কালকের অভ্যাস হয়ে ওঠে।', 'Five quiet minutes today become tomorrow’s habit.'), author: null },
  { kind: 'teaching' as const, body: L('সমত্বং যোগ উচ্যতে — মনের সমতাই যোগ।', 'Samatvam yoga uchyate: evenness of mind is yoga.'), author: 'Bhagavad Gita 2.48' },
];

export const SANSKRIT_WORDS = [
  { devanagari: 'धर्म', transliteration: 'dharma', meaning: L('ধর্ম, কর্তব্য, যা ধারণ করে', 'duty, right conduct, that which upholds'), partOfSpeech: 'noun' },
  { devanagari: 'शान्ति', transliteration: 'śānti', meaning: L('শান্তি', 'peace'), partOfSpeech: 'noun' },
  { devanagari: 'विद्या', transliteration: 'vidyā', meaning: L('বিদ্যা, জ্ঞান', 'knowledge, learning'), partOfSpeech: 'noun' },
  { devanagari: 'सत्य', transliteration: 'satya', meaning: L('সত্য', 'truth'), partOfSpeech: 'noun' },
];

export const QUIZ_QUESTIONS = [
  { difficulty: 'easy' as const, type: 'mcq' as const, question: L('ভগবদ্গীতায় কতটি অধ্যায় আছে?', 'How many chapters does the Bhagavad Gita have?'), options: [L('১২', '12'), L('১৮', '18'), L('২৪', '24'), L('১০৮', '108')], correctIndex: 1, explanation: L('গীতায় ১৮টি অধ্যায় ও প্রায় ৭০০ শ্লোক।', 'The Gita has 18 chapters and about 700 verses.') },
  { difficulty: 'easy' as const, type: 'mcq' as const, question: L('গীতার উপদেশ কে কাকে দিয়েছিলেন?', 'Who teaches whom in the Gita?'), options: [L('কৃষ্ণ অর্জুনকে', 'Krishna to Arjuna'), L('অর্জুন কৃষ্ণকে', 'Arjuna to Krishna'), L('ব্যাস সঞ্জয়কে', 'Vyasa to Sanjaya'), L('ভীষ্ম যুধিষ্ঠিরকে', 'Bhishma to Yudhishthira')], correctIndex: 0, explanation: null },
  { difficulty: 'medium' as const, type: 'mcq' as const, question: L('"সমত্বং যোগ উচ্যতে" — কোন শ্লোক?', '"Samatvam yoga uchyate" is from which verse?'), options: [L('২.৪৭', '2.47'), L('২.৪৮', '2.48'), L('৬.৫', '6.5'), L('১৮.৬৬', '18.66')], correctIndex: 1, explanation: L('গীতা ২.৪৮: মনের সমতাকেই যোগ বলা হয়।', 'Gita 2.48: evenness of mind is called yoga.') },
  { difficulty: 'easy' as const, type: 'true_false' as const, question: L('ঈশোপনিষদ শুক্ল যজুর্বেদের অংশ।', 'The Isha Upanishad is part of the Shukla Yajurveda.'), options: [L('সত্য', 'True'), L('মিথ্যা', 'False')], correctIndex: 0, explanation: L('এটি বাজসনেয়ী সংহিতার ৪০তম অধ্যায়।', 'It is the 40th chapter of the Vajasaneyi Samhita.') },
  { difficulty: 'medium' as const, type: 'mcq' as const, question: L('পতঞ্জলির অষ্টাঙ্গ যোগে প্রথম অঙ্গ কোনটি?', 'What is the first limb of Patanjali’s eight-limbed yoga?'), options: [L('আসন', 'Asana'), L('যম', 'Yama'), L('ধ্যান', 'Dhyana'), L('নিয়ম', 'Niyama')], correctIndex: 1, explanation: null },
  { difficulty: 'hard' as const, type: 'mcq' as const, question: L('"অসতো মা সদ্গময়" কোন উপনিষদে আছে?', '"Asato ma sad gamaya" appears in which Upanishad?'), options: [L('কঠ', 'Katha'), L('মাণ্ডূক্য', 'Mandukya'), L('বৃহদারণ্যক', 'Brihadaranyaka'), L('কেন', 'Kena')], correctIndex: 2, explanation: L('বৃহদারণ্যক উপনিষদ ১.৩.২৮।', 'Brihadaranyaka Upanishad 1.3.28.') },
];

export const BADGES = [
  { slug: 'first-quiz', name: L('প্রথম কুইজ', 'First quiz'), description: L('প্রথম কুইজ সম্পূর্ণ করেছেন।', 'Completed your first quiz.'), rule: { metric: 'quizzes_completed' as const, source: 'quiz' as const, threshold: 1 } },
  { slug: 'perfect-score', name: L('নিখুঁত', 'Perfect score'), description: L('একটি কুইজে সব উত্তর সঠিক।', 'Every answer right in a quiz.'), rule: { metric: 'perfect_quizzes' as const, source: 'quiz' as const, threshold: 1 } },
  { slug: 'sanskrit-starter', name: L('সংস্কৃত শিক্ষার্থী', 'Sanskrit starter'), description: L('প্রথম সংস্কৃত পাঠ সম্পূর্ণ।', 'Finished your first Sanskrit lesson.'), rule: { metric: 'lessons_completed' as const, source: 'sanskrit' as const, threshold: 1 } },
  { slug: 'streak-7', name: L('সাত দিনের ধারা', 'Seven-day streak'), description: L('টানা সাত দিন শেখা।', 'Learned seven days in a row.'), rule: { metric: 'streak_days' as const, threshold: 7 } },
  { slug: 'xp-500', name: L('৫০০ এক্সপি', '500 XP'), description: L('মোট ৫০০ এক্সপি অর্জন।', 'Earned 500 XP in total.'), rule: { metric: 'xp_total' as const, threshold: 500 } },
];

/** Demo festival dates: verify against the regional panjika before publishing in production. */
export const FESTIVALS = [
  { slug: 'gita-jayanti', kind: 'observance' as const, tradition: 'general' as const, name: L('গীতা জয়ন্তী', 'Gita Jayanti', 'गीता जयंती'), description: L('ভগবদ্গীতার আবির্ভাব স্মরণ।', 'Commemorates the teaching of the Bhagavad Gita.'), date: '2026-12-20' },
  { slug: 'maha-shivaratri', kind: 'festival' as const, tradition: 'shaiva' as const, name: L('মহাশিবরাত্রি', 'Maha Shivaratri', 'महाशिवरात्रि'), description: L('শিবের মহারাত্রি।', 'The great night of Shiva.'), date: '2027-03-06' },
  { slug: 'holi', kind: 'festival' as const, tradition: 'vaishnava' as const, name: L('দোলযাত্রা / হোলি', 'Dol Jatra / Holi', 'होली'), description: L('রঙের উৎসব।', 'The festival of colours.'), date: '2027-03-22' },
  { slug: 'ram-navami', kind: 'jayanti' as const, tradition: 'vaishnava' as const, name: L('রামনবমী', 'Ram Navami', 'राम नवमी'), description: L('শ্রীরামের আবির্ভাব তিথি।', 'Birth anniversary of Sri Rama.'), date: '2027-04-15' },
  { slug: 'janmashtami', kind: 'jayanti' as const, tradition: 'vaishnava' as const, name: L('জন্মাষ্টমী', 'Janmashtami', 'जन्माष्टमी'), description: L('শ্রীকৃষ্ণের আবির্ভাব তিথি।', 'Birth anniversary of Sri Krishna.'), date: '2027-08-25' },
  { slug: 'durga-puja', kind: 'festival' as const, tradition: 'shakta' as const, name: L('দুর্গোৎসব', 'Durgotsav', 'दुर्गोत्सव'), description: L('শারদীয় দুর্গোৎসব।', 'The autumn festival of Durga.'), date: '2027-10-12', endDate: '2027-10-16' },
  { slug: 'diwali', kind: 'festival' as const, tradition: 'general' as const, name: L('দীপাবলি', 'Deepavali', 'दीपावली'), description: L('আলোর উৎসব।', 'The festival of lights.'), date: '2027-10-29' },
];

export const AUDIO_TRACKS = [
  { slug: 'gayatri-mantra', title: L('গায়ত্রী মন্ত্র', 'Gayatri mantra', 'गायत्री मंत्र'), lyrics: UPASONA_SESSIONS[0]!.lyrics, frequency: 220 },
  { slug: 'shanti-path', title: L('শান্তিপাঠ', 'Shanti path', 'शान्ति पाठ'), lyrics: UPASONA_SESSIONS[1]!.lyrics, frequency: 196 },
];

export const NAMES: { latin: string; bengali: string; devanagari: string; gender: 'boy' | 'girl' | 'unisex'; origin: 'sanskrit' | 'bengali'; meaning: LocalizedText }[] = [
  { latin: 'Aarav', bengali: 'আরভ', devanagari: 'आरव', gender: 'boy', origin: 'sanskrit', meaning: L('শান্ত', 'peaceful') },
  { latin: 'Aditi', bengali: 'অদিতি', devanagari: 'अदिति', gender: 'girl', origin: 'sanskrit', meaning: L('অসীম', 'boundless') },
  { latin: 'Aditya', bengali: 'আদিত্য', devanagari: 'आदित्य', gender: 'boy', origin: 'sanskrit', meaning: L('সূর্য', 'the sun') },
  { latin: 'Ananya', bengali: 'অনন্যা', devanagari: 'अनन्या', gender: 'girl', origin: 'sanskrit', meaning: L('অনন্য', 'unique') },
  { latin: 'Anirban', bengali: 'অনির্বাণ', devanagari: 'अनिर्बाण', gender: 'boy', origin: 'bengali', meaning: L('যা কখনও নেভে না', 'never extinguished') },
  { latin: 'Arjun', bengali: 'অর্জুন', devanagari: 'अर्जुन', gender: 'boy', origin: 'sanskrit', meaning: L('উজ্জ্বল, শুভ্র', 'bright, white') },
  { latin: 'Bhavya', bengali: 'ভব্য', devanagari: 'भव्य', gender: 'unisex', origin: 'sanskrit', meaning: L('মহিমান্বিত', 'magnificent') },
  { latin: 'Chaitanya', bengali: 'চৈতন্য', devanagari: 'चैतन्य', gender: 'boy', origin: 'sanskrit', meaning: L('চেতনা', 'consciousness') },
  { latin: 'Darshan', bengali: 'দর্শন', devanagari: 'दर्शन', gender: 'boy', origin: 'sanskrit', meaning: L('দর্শন, দৃষ্টি', 'vision') },
  { latin: 'Devika', bengali: 'দেবিকা', devanagari: 'देविका', gender: 'girl', origin: 'sanskrit', meaning: L('ছোট দেবী', 'little goddess') },
  { latin: 'Diya', bengali: 'দিয়া', devanagari: 'दिया', gender: 'girl', origin: 'sanskrit', meaning: L('প্রদীপ', 'lamp') },
  { latin: 'Gauri', bengali: 'গৌরী', devanagari: 'गौरी', gender: 'girl', origin: 'sanskrit', meaning: L('গৌরবর্ণা; পার্বতী', 'fair; a name of Parvati') },
  { latin: 'Harsh', bengali: 'হর্ষ', devanagari: 'हर्ष', gender: 'boy', origin: 'sanskrit', meaning: L('আনন্দ', 'joy') },
  { latin: 'Ishaan', bengali: 'ঈশান', devanagari: 'ईशान', gender: 'boy', origin: 'sanskrit', meaning: L('ঈশ্বর; উত্তর-পূর্ব', 'lord; north-east') },
  { latin: 'Ishita', bengali: 'ঈশিতা', devanagari: 'ईशिता', gender: 'girl', origin: 'sanskrit', meaning: L('কাঙ্ক্ষিত', 'desired') },
  { latin: 'Jaya', bengali: 'জয়া', devanagari: 'जया', gender: 'girl', origin: 'sanskrit', meaning: L('বিজয়', 'victory') },
  { latin: 'Kavya', bengali: 'কাব্য', devanagari: 'काव्य', gender: 'girl', origin: 'sanskrit', meaning: L('কবিতা', 'poetry') },
  { latin: 'Kiran', bengali: 'কিরণ', devanagari: 'किरण', gender: 'unisex', origin: 'sanskrit', meaning: L('আলোর রশ্মি', 'ray of light') },
  { latin: 'Madhav', bengali: 'মাধব', devanagari: 'माधव', gender: 'boy', origin: 'sanskrit', meaning: L('শ্রীকৃষ্ণ', 'a name of Krishna') },
  { latin: 'Meera', bengali: 'মীরা', devanagari: 'मीरा', gender: 'girl', origin: 'sanskrit', meaning: L('ভক্ত; সমুদ্র', 'devotee; ocean') },
  { latin: 'Nandini', bengali: 'নন্দিনী', devanagari: 'नन्दिनी', gender: 'girl', origin: 'sanskrit', meaning: L('আনন্দদায়িনী', 'one who delights') },
  { latin: 'Pranav', bengali: 'প্রণব', devanagari: 'प्रणव', gender: 'boy', origin: 'sanskrit', meaning: L('ওঁকার', 'the sacred syllable Om') },
  { latin: 'Ritwik', bengali: 'ঋত্বিক', devanagari: 'ऋत्विक', gender: 'boy', origin: 'sanskrit', meaning: L('যজ্ঞের পুরোহিত', 'one who performs sacrifice') },
  { latin: 'Rohan', bengali: 'রোহন', devanagari: 'रोहन', gender: 'boy', origin: 'sanskrit', meaning: L('ঊর্ধ্বগামী', 'ascending') },
  { latin: 'Sanjana', bengali: 'সঞ্জনা', devanagari: 'संजना', gender: 'girl', origin: 'sanskrit', meaning: L('কোমল', 'gentle') },
  { latin: 'Shanti', bengali: 'শান্তি', devanagari: 'शान्ति', gender: 'girl', origin: 'sanskrit', meaning: L('শান্তি', 'peace') },
  { latin: 'Sraboni', bengali: 'শ্রাবণী', devanagari: 'श्रावणी', gender: 'girl', origin: 'bengali', meaning: L('শ্রাবণে জন্ম', 'born in the month of Shravan') },
  { latin: 'Tanvi', bengali: 'তন্বী', devanagari: 'तन्वी', gender: 'girl', origin: 'sanskrit', meaning: L('কোমলাঙ্গী', 'delicate') },
  { latin: 'Uma', bengali: 'উমা', devanagari: 'उमा', gender: 'girl', origin: 'sanskrit', meaning: L('পার্বতী; শান্তি', 'Parvati; tranquillity') },
  { latin: 'Vedant', bengali: 'বেদান্ত', devanagari: 'वेदान्त', gender: 'boy', origin: 'sanskrit', meaning: L('বেদের সারতত্ত্ব', 'culmination of the Vedas') },
  { latin: 'Vivek', bengali: 'বিবেক', devanagari: 'विवेक', gender: 'boy', origin: 'sanskrit', meaning: L('বিচারবুদ্ধি', 'discernment') },
  { latin: 'Yash', bengali: 'যশ', devanagari: 'यश', gender: 'boy', origin: 'sanskrit', meaning: L('খ্যাতি', 'glory') },
];

export const KIDS_STORIES = [
  {
    slug: 'nachiketa-the-brave-question',
    title: L('নচিকেতার সাহসী প্রশ্ন', 'Nachiketa’s brave question'),
    summary: L('এক বালক যে সত্য জানতে ভয় পায়নি। (কঠ উপনিষদ অবলম্বনে)', 'A boy who was not afraid to ask for the truth. (Retold from the Katha Upanishad)'),
    pages: [
      { text: L('অনেক কাল আগে নচিকেতা নামে এক বালক ছিল। সে সবসময় সত্য কথা বলত আর মন দিয়ে প্রশ্ন করত।', 'Long ago there lived a boy named Nachiketa. He always told the truth and asked thoughtful questions.') },
      { text: L('একদিন সে যমরাজের দরজায় পৌঁছল। যমরাজ বাড়িতে ছিলেন না, তাই নচিকেতা ধৈর্য ধরে তিন দিন অপেক্ষা করল।', 'One day he reached the door of Yama. Yama was away, so Nachiketa waited patiently for three days.') },
      { text: L('যমরাজ ফিরে এসে খুশি হয়ে তাকে তিনটি বর দিতে চাইলেন। নচিকেতা খেলনা বা সোনা চাইল না — সে চাইল জীবনের গভীর সত্য জানতে।', 'Pleased, Yama offered him three wishes. Nachiketa did not ask for toys or gold. He asked to learn the deepest truth of life.') },
      { text: L('যমরাজ বললেন, যে মানুষ ভালো (শ্রেয়) বেছে নেয়, শুধু মিষ্টি (প্রেয়) নয়, সে-ই প্রকৃত জ্ঞানী।', 'Yama said: the wise choose what is good (shreya), not just what is pleasant (preya).') },
    ],
    moral: L('যা সহজ তা নয়, যা ভালো তা বেছে নাও; আর প্রশ্ন করতে ভয় পেয়ো না।', 'Choose what is good over what is easy, and never be afraid to ask.'),
    quiz: [
      { prompt: L('নচিকেতা কত দিন অপেক্ষা করেছিল?', 'How many days did Nachiketa wait?'), options: [L('এক', 'One'), L('তিন', 'Three'), L('সাত', 'Seven')], correctIndex: 1 },
      { prompt: L('নচিকেতা কী চেয়েছিল?', 'What did Nachiketa ask for?'), options: [L('সোনা', 'Gold'), L('খেলনা', 'Toys'), L('সত্যের জ্ঞান', 'Knowledge of the truth')], correctIndex: 2 },
    ],
    ageMin: 6,
    ageMax: 12,
    readingMinutes: 4,
    tags: ['upanishad', 'courage'],
  },
  {
    slug: 'satyakama-tells-the-truth',
    title: L('সত্যকামের সত্যবাদিতা', 'Satyakama tells the truth'),
    summary: L('সত্য বলার পুরস্কার। (ছান্দোগ্য উপনিষদ অবলম্বনে)', 'The reward of honesty. (Retold from the Chandogya Upanishad)'),
    pages: [
      { text: L('সত্যকাম নামে এক বালক গুরু গৌতমের কাছে পড়তে চাইল।', 'A boy named Satyakama wished to study with the teacher Gautama.') },
      { text: L('গুরু তার বংশপরিচয় জানতে চাইলেন। সত্যকাম কিছু না লুকিয়ে মায়ের বলা কথাই সত্যি সত্যি জানাল।', 'The teacher asked about his family. Satyakama hid nothing and honestly repeated what his mother had told him.') },
      { text: L('গুরু খুশি হয়ে বললেন, “এমন সত্য যে বলতে পারে, সে-ই প্রকৃত শিক্ষার্থী।” তিনি তাকে শিষ্য করে নিলেন।', 'Delighted, the teacher said, “One who speaks such truth is a true student,” and accepted him.') },
    ],
    moral: L('সত্য বলতে সাহস লাগে, আর সত্যই সম্মান আনে।', 'Telling the truth takes courage, and truth earns respect.'),
    quiz: [{ prompt: L('গুরু কেন সত্যকামকে শিষ্য করলেন?', 'Why did the teacher accept Satyakama?'), options: [L('সে ধনী ছিল', 'He was rich'), L('সে সত্য বলেছিল', 'He told the truth'), L('সে দ্রুত দৌড়াত', 'He ran fast')], correctIndex: 1 }],
    ageMin: 5,
    ageMax: 10,
    readingMinutes: 3,
    tags: ['upanishad', 'honesty'],
  },
];
