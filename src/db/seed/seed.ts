// `pnpm db:seed`: idempotent demo data for local development and staging. Each row is looked up by
// its natural key (slug, code, text) first and only inserted when missing, so running it again
// changes nothing. Run `pnpm db:migrate` first. Not for production content: festival dates, temples,
// pandits and campaigns here are samples.
import { and, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import { PRODUCT_NAME } from '../../config/env.js';
import type { AnyPgColumn, PgInsertValue, PgTable } from 'drizzle-orm/pg-core';
import { S3Disk } from '@nestjs/storage';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { outOfScopeTerm } from '../../common/scope/out-of-scope.js';
import { regions, sources, users } from '../core.schema.js';
import { createDatabase } from '../database.js';
import { upasonaBenefitCards, upasonaNudgeTemplates, upasonaSchedules, upasonaSessions } from '../../modules/upasona/upasona.schema.js';
import { pranayamTypes } from '../../modules/pranayam/pranayam.schema.js';
import { ashtangaItems, ashtangaLimbs, ashtangaPrompts } from '../../modules/ashtanga/ashtanga.schema.js';
import { readingPlanDays, readingPlans, scriptureChapters, scriptureCommentaries, scriptureTexts, scriptureVerses } from '../../modules/scripture/scripture.schema.js';
import { dailyMantras, motivationalItems } from '../../modules/daily/daily.schema.js';
import { conductItems } from '../../modules/conduct/conduct.schema.js';
import { membershipTiers } from '../../modules/membership/membership.schema.js';
import { libraryBooks, libraryCategories } from '../../modules/library/library.schema.js';
import { sanskritCourses, sanskritExercises, sanskritLessons, sanskritTests, sanskritUnits, sanskritWords } from '../../modules/sanskrit/sanskrit.schema.js';
import { quizCategories, quizQuestions, quizzes } from '../../modules/quiz/quiz.schema.js';
import { badges } from '../../modules/gamification/gamification.schema.js';
import { festivalDates, festivals } from '../../modules/panjika/panjika.schema.js';
import { audioAlbums, audioTracks } from '../../modules/audio/audio.schema.js';
import { babyNames } from '../../modules/names/names.schema.js';
import { videos } from '../../modules/videos/videos.schema.js';
import { suggestFromName } from '../../modules/names/names.logic.js';
import { kidsStories } from '../../modules/kids/kids.schema.js';
import { temples } from '../../modules/temples/temples.schema.js';
import { pandits } from '../../modules/pandits/pandits.schema.js';
import { communityEvents } from '../../modules/events/events.schema.js';
import { forumCategories } from '../../modules/forum/forum.schema.js';
import { donationCampaigns } from '../../modules/donations/donations.schema.js';
import { chatBlocklist } from '../../modules/chatbot/chatbot.schema.js';
import { moderationTerms } from '../../common/moderation/moderation.schema.js';
import * as D from './data.js';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is required');
const { db, pool } = createDatabase(url, 2);
const APP_NAME = process.env.APP_NAME || PRODUCT_NAME;
const counts: Record<string, number> = {};

type WithId = PgTable & { id: AnyPgColumn };

/** Returns the id of the first row matching `where`, inserting `values` when there is none. */
async function ensure<T extends WithId>(label: string, table: T, where: SQL | undefined, values: PgInsertValue<T>): Promise<string> {
  const scopeHit = label === 'chat_blocklist' ? null : outOfScopeTerm(JSON.stringify(values));
  if (scopeHit) throw new Error(`Seed ${label} names an out-of-scope topic: "${scopeHit}"`);
  const [found] = await db.select({ id: table.id }).from(table as PgTable).where(where).limit(1);
  if (found) return String(found.id);
  const [row] = await db.insert(table).values(values).returning({ id: table.id });
  counts[label] = (counts[label] ?? 0) + 1;
  return String(row!.id);
}

const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const today = new Date().toISOString().slice(0, 10);
const now = new Date();

// ---------- Files: a small PDF and two short audio clips, uploaded once to the media bucket.
const disk = process.env.S3_BUCKET
  ? new S3Disk({
      bucket: process.env.S3_BUCKET,
      region: process.env.S3_REGION ?? 'us-east-1',
      endpoint: process.env.S3_ENDPOINT,
      forcePathStyle: process.env.S3_FORCE_PATH_STYLE !== 'false',
      credentials: { accessKeyId: process.env.S3_ACCESS_KEY ?? '', secretAccessKey: process.env.S3_SECRET_KEY ?? '' },
    })
  : null;

async function upload(key: string, make: () => Promise<Uint8Array> | Uint8Array, contentType: string) {
  if (!disk) return;
  try {
    if (await disk.exists(key)) return;
    await disk.put(key, Buffer.from(await make()), { contentType });
    counts.files = (counts.files ?? 0) + 1;
  } catch (err) {
    console.warn(`Skipped upload of ${key}: ${(err as Error).message}`);
  }
}

async function samplePdf(): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const pages = [
    ['Isha Upanishad', 'Reading edition (sample)', '', 'Sanskrit text: public domain.', `Translation: ${APP_NAME} editorial, CC BY-SA 4.0.`],
    ['Verse 1', '', 'isha vasyam idam sarvam yat kincha jagatyam jagat', 'tena tyaktena bhunjitha ma gridhah kasya svid dhanam', '', 'All this, whatever moves in this moving world, is pervaded', 'by the Lord. Enjoy through renunciation; do not covet', 'anyone’s wealth.'],
    ['Verse 2', '', 'kurvann eveha karmani jijivishech chatam samah', 'evam tvayi nanyatheto ’sti na karma lipyate nare', '', 'Doing one’s work here, one may wish to live a hundred years.', 'So, and not otherwise, action does not bind a person.'],
  ];
  for (const lines of pages) {
    const page = pdf.addPage([420, 595]);
    lines.forEach((line, i) => page.drawText(line, { x: 40, y: 540 - i * 22, size: i === 0 ? 20 : 12, font: i === 0 ? bold : font, color: rgb(0.2, 0.15, 0.1) }));
  }
  pdf.setTitle('Isha Upanishad (sample)');
  return pdf.save();
}

/** A soft four-second tone as 16-bit mono WAV: a stand-in until real recordings are uploaded. */
function toneWav(frequency: number): Uint8Array {
  const rate = 8000;
  const samples = rate * 4;
  const buf = Buffer.alloc(44 + samples * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + samples * 2, 4);
  buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) {
    const envelope = Math.min(1, i / 2000, (samples - i) / 2000);
    buf.writeInt16LE(Math.round(Math.sin((2 * Math.PI * frequency * i) / rate) * 6000 * envelope), 44 + i * 2);
  }
  return buf;
}

// ---------- Core: regions, sources, the first super admin.
const regionIds: Record<string, string> = {};
for (const r of D.REGIONS) regionIds[r.code] = await ensure('regions', regions, eq(regions.code, r.code), r);

const adminEmail = (process.env.SEED_ADMIN_EMAIL ?? 'admin@upasona.local').toLowerCase();
const adminId = await ensure('users', users, eq(users.email, adminEmail), { email: adminEmail, emailVerified: true, name: 'Super Admin', role: 'super_admin', regionId: regionIds.bd });

// Databases seeded before the rename keep their source under the old name: reuse it.
const EDITORIAL = `${APP_NAME} Editorial`;
const editorialSource = await ensure('sources', sources, inArray(sources.name, [EDITORIAL, 'Upasona Editorial']), { name: EDITORIAL, license: 'CC-BY-SA-4.0', attribution: `${APP_NAME} editorial team`, notes: 'Original text written for the app.' });
const sanskritSource = await ensure('sources', sources, eq(sources.name, 'Sanskrit source texts (public domain)'), { name: 'Sanskrit source texts (public domain)', license: 'Public domain', attribution: 'Traditional Sanskrit text', notes: 'Original Sanskrit verses; translations are editorial.' });
const demoSource = await ensure('sources', sources, eq(sources.name, 'Demo data'), { name: 'Demo data', license: 'CC0-1.0', attribution: 'Sample data for development', notes: 'Replace or verify before production.' });

const published = (sourceId: string, license: string, attribution: string) => ({ status: 'published' as const, publishedAt: now, sourceId, license, attribution, createdBy: adminId, updatedBy: adminId });
const editorial = published(editorialSource, 'CC-BY-SA-4.0', `${APP_NAME} editorial team`);
const scripture = published(sanskritSource, 'CC-BY-SA-4.0', `Sanskrit text: public domain; translation: ${APP_NAME} editorial (CC BY-SA 4.0)`);
const demo = published(demoSource, 'CC0-1.0', 'Demo data: verify before production');

// ---------- 3.1 Upasona: sessions, a 30-day schedule per region, benefit cards, nudges.
const sessionIds: Record<string, string> = {};
for (const s of D.UPASONA_SESSIONS) sessionIds[s.slot] = await ensure('upasona_sessions', upasonaSessions, eq(upasonaSessions.slug, s.slug), { ...s, ...scripture });
for (const [code, times] of Object.entries(D.SCHEDULE_TIMES)) {
  const rows = Array.from({ length: 30 }, (_, i) => addDays(today, i)).flatMap((date) =>
    (['morning', 'evening'] as const).map((slot) => ({ regionId: regionIds[code]!, date, slot, time: times[slot], sessionId: sessionIds[slot], windowMinutes: 60, createdBy: adminId, updatedBy: adminId })),
  );
  const inserted = await db.insert(upasonaSchedules).values(rows).onConflictDoNothing().returning({ id: upasonaSchedules.id });
  if (inserted.length) counts.upasona_schedules = (counts.upasona_schedules ?? 0) + inserted.length;
}
for (const c of D.BENEFIT_CARDS) await ensure('upasona_benefit_cards', upasonaBenefitCards, eq(upasonaBenefitCards.reference, c.reference), { ...c, ...editorial });
for (const n of D.NUDGE_TEMPLATES) await ensure('upasona_nudge_templates', upasonaNudgeTemplates, and(eq(upasonaNudgeTemplates.kind, n.kind), isNull(upasonaNudgeTemplates.slot)), { ...n, ...editorial });

// ---------- 3.2 Pranayam and 3.3 Ashtanga.
for (const [i, p] of D.PRANAYAM_TYPES.entries()) await ensure('pranayam_types', pranayamTypes, eq(pranayamTypes.slug, p.slug), { ...p, voiceCues: D.PRANAYAM_VOICE_CUES, sortOrder: i, ...editorial });
for (const [i, l] of D.ASHTANGA_LIMBS.entries()) await ensure('ashtanga_limbs', ashtangaLimbs, eq(ashtangaLimbs.limb, l.limb), { ...l, sortOrder: i, ...editorial });
for (const [i, [limb, key, name]] of D.ASHTANGA_ITEMS.entries()) await ensure('ashtanga_items', ashtangaItems, and(eq(ashtangaItems.limb, limb), eq(ashtangaItems.key, key)), { limb, key, name, sortOrder: i, ...editorial });
for (const text of D.ASHTANGA_PROMPTS) await ensure('ashtanga_prompts', ashtangaPrompts, sql`${ashtangaPrompts.text}->>'en' = ${text.en}`, { limb: 'samadhi', text, ...editorial });

// ---------- 3.4 Gita and Upanishads: texts, chapters, verses, commentary, reading plans.
const gitaId = await ensure('scripture_texts', scriptureTexts, eq(scriptureTexts.slug, 'bhagavad-gita'), { slug: 'bhagavad-gita', kind: 'gita', title: D.L('শ্রীমদ্ভগবদ্গীতা', 'Bhagavad Gita', 'श्रीमद्भगवद्गीता'), description: D.L('১৮ অধ্যায়ে কর্ম, জ্ঞান ও ভক্তির শিক্ষা।', 'Teachings on action, knowledge and devotion in 18 chapters.'), sortOrder: 0, ...scripture });
const ishaId = await ensure('scripture_texts', scriptureTexts, eq(scriptureTexts.slug, 'isha-upanishad'), { slug: 'isha-upanishad', kind: 'upanishad', title: D.L('ঈশোপনিষদ', 'Isha Upanishad', 'ईशोपनिषद्'), description: D.L('শুক্ল যজুর্বেদের ১৮টি মন্ত্রের উপনিষদ।', 'Eighteen verses from the Shukla Yajurveda.'), sortOrder: 1, ...scripture });

async function seedVerses(textId: string, chapterTitle: (n: number) => ReturnType<typeof D.L>, verses: typeof D.GITA_VERSES | typeof D.ISHA_VERSES) {
  for (const v of verses) {
    const chapterId = await ensure('scripture_chapters', scriptureChapters, and(eq(scriptureChapters.textId, textId), eq(scriptureChapters.number, v.chapter)), { textId, number: v.chapter, title: chapterTitle(v.chapter) });
    const { commentary, ...verse } = v;
    const verseId = await ensure('scripture_verses', scriptureVerses, and(eq(scriptureVerses.textId, textId), eq(scriptureVerses.chapter, v.chapter), eq(scriptureVerses.number, v.number)), { ...verse, textId, chapterId, sortKey: v.chapter * 1000 + v.number, ...scripture });
    if (commentary) await ensure('scripture_commentaries', scriptureCommentaries, eq(scriptureCommentaries.verseId, verseId), { verseId, author: `${APP_NAME} editorial note`, body: commentary, ...editorial });
  }
}
await seedVerses(gitaId, () => D.L('সাংখ্যযোগ', 'Sankhya Yoga', 'सांख्ययोग'), D.GITA_VERSES);
await seedVerses(ishaId, () => D.L('ঈশোপনিষদ', 'Isha Upanishad', 'ईशोपनिषद्'), D.ISHA_VERSES);

/** Splits `total` verses (chapter, number) of a text evenly over `days` days as sort-key ranges. */
function planRanges(chapterVerses: number[], days: number) {
  const refs = chapterVerses.flatMap((count, c) => Array.from({ length: count }, (_, v) => (c + 1) * 1000 + v + 1));
  return Array.from({ length: days }, (_, d) => {
    const from = Math.floor((d * refs.length) / days);
    const to = Math.max(from, Math.floor(((d + 1) * refs.length) / days) - 1);
    return { day: d + 1, fromSortKey: refs[from]!, toSortKey: refs[to]! };
  });
}
const plans = [
  { slug: 'gita-30-days', days: 30, textId: gitaId, verses: D.GITA_CHAPTER_VERSES, title: D.L('৩০ দিনে গীতা', 'Gita in 30 days') },
  { slug: 'gita-90-days', days: 90, textId: gitaId, verses: D.GITA_CHAPTER_VERSES, title: D.L('৯০ দিনে গীতা', 'Gita in 90 days') },
  { slug: 'gita-365-days', days: 365, textId: gitaId, verses: D.GITA_CHAPTER_VERSES, title: D.L('এক বছরে গীতা', 'Gita in a year') },
  { slug: 'isha-7-days', days: 7, textId: ishaId, verses: [18], title: D.L('৭ দিনে ঈশোপনিষদ', 'Isha Upanishad in 7 days') },
];
for (const p of plans) {
  const planId = await ensure('reading_plans', readingPlans, eq(readingPlans.slug, p.slug), { slug: p.slug, title: p.title, days: p.days, ...editorial });
  const [existing] = await db.select({ n: sql<number>`count(*)::int` }).from(readingPlanDays).where(eq(readingPlanDays.planId, planId));
  if (!existing?.n) {
    await db.insert(readingPlanDays).values(planRanges(p.verses, p.days).map((r) => ({ ...r, planId, textId: p.textId })));
    counts.reading_plan_days = (counts.reading_plan_days ?? 0) + p.days;
  }
}

// ---------- 3.6 Daily mantra pool and motivational items (auto-fill assigns them to dates).
for (const m of [...D.DAILY_MANTRAS, ...D.NIGHT_MANTRAS]) await ensure('daily_mantras', dailyMantras, eq(dailyMantras.sanskrit, m.sanskrit), { ...m, ...scripture });
// Give titles to mantras seeded before they had one.
for (const m of D.DAILY_MANTRAS) await db.update(dailyMantras).set({ title: m.title }).where(and(eq(dailyMantras.sanskrit, m.sanskrit), isNull(dailyMantras.title)));

// ---------- 3.6b The daily conduct tracker and the membership types.
for (const [i, c] of D.CONDUCT_ITEMS.entries()) await ensure('conduct_items', conductItems, eq(conductItems.key, c.key), { ...c, sortOrder: i * 10 });
for (const t of D.MEMBERSHIP_TIERS) await ensure('membership_tiers', membershipTiers, eq(membershipTiers.code, t.code), { ...t, currency: 'BDT' });
for (const m of D.MOTIVATION) await ensure('motivational_items', motivationalItems, sql`${motivationalItems.body}->>'en' = ${m.body.en}`, { ...m, ...editorial });

// ---------- 3.7 Library: categories (no Puran) and one sample book.
const categoryIds: Record<string, string> = {};
for (const [i, c] of [
  { slug: 'gita-studies', name: D.L('গীতা অধ্যয়ন', 'Gita studies') },
  { slug: 'upanishads', name: D.L('উপনিষদ', 'Upanishads') },
  { slug: 'stotra', name: D.L('স্তোত্র ও প্রার্থনা', 'Stotras and prayers') },
  { slug: 'sanskrit-learning', name: D.L('সংস্কৃত শিক্ষা', 'Learning Sanskrit') },
].entries())
  categoryIds[c.slug] = await ensure('library_categories', libraryCategories, eq(libraryCategories.slug, c.slug), { ...c, sortOrder: i });
await upload('seed/library/isha-upanishad.pdf', samplePdf, 'application/pdf');
await ensure('library_books', libraryBooks, eq(libraryBooks.slug, 'isha-upanishad-reading-edition'), { slug: 'isha-upanishad-reading-edition', title: D.L('ঈশোপনিষদ — পাঠ সংস্করণ', 'Isha Upanishad: reading edition'), author: `${APP_NAME} editorial`, description: D.L('নমুনা পিডিএফ।', 'Sample PDF.'), categoryId: categoryIds.upanishads, tags: ['upanishad', 'sample'], language: 'en', pdfKey: 'seed/library/isha-upanishad.pdf', pageCount: 3, ...scripture });

// ---------- 3.5 Sanskrit: a level-1 course with every exercise type, a certificate test, words.
const courseId = await ensure('sanskrit_courses', sanskritCourses, eq(sanskritCourses.slug, 'sanskrit-level-1'), { slug: 'sanskrit-level-1', title: D.L('সংস্কৃত ১ম স্তর — দেবনাগরী', 'Sanskrit level 1: Devanagari'), description: D.L('অক্ষর থেকে প্রথম শ্লোক পর্যন্ত।', 'From the first letters to a first verse.'), level: 1, ...editorial });
const unitId = await ensure('sanskrit_units', sanskritUnits, and(eq(sanskritUnits.courseId, courseId), eq(sanskritUnits.position, 0)), { courseId, title: D.L('স্বরবর্ণ ও শুভেচ্ছা', 'Vowels and greetings'), position: 0 });
const lesson1 = await ensure('sanskrit_lessons', sanskritLessons, and(eq(sanskritLessons.unitId, unitId), eq(sanskritLessons.position, 0)), {
  courseId,
  unitId,
  position: 0,
  title: D.L('স্বরবর্ণ', 'Vowels'),
  blocks: [
    { type: 'text', body: D.L('দেবনাগরীতে স্বরবর্ণ হ্রস্ব ও দীর্ঘ দুই রকম।', 'Devanagari vowels come in short and long pairs.') },
    { type: 'example', devanagari: 'अ आ इ ई उ ऊ', transliteration: 'a ā i ī u ū', meaning: D.L('হ্রস্ব ও দীর্ঘ স্বর', 'short and long vowels') },
  ],
  ...editorial,
});
const lesson2 = await ensure('sanskrit_lessons', sanskritLessons, and(eq(sanskritLessons.unitId, unitId), eq(sanskritLessons.position, 1)), {
  courseId,
  unitId,
  position: 1,
  title: D.L('নমস্তে', 'Namaste'),
  blocks: [{ type: 'example', devanagari: 'नमस्ते', transliteration: 'namaste', meaning: D.L('আপনাকে প্রণাম', 'I bow to you') }],
  ...editorial,
});
const [exerciseCount] = await db.select({ n: sql<number>`count(*)::int` }).from(sanskritExercises).where(eq(sanskritExercises.lessonId, lesson1));
if (!exerciseCount?.n) {
  await db.insert(sanskritExercises).values([
    { lessonId: lesson1, position: 0, type: 'mcq', prompt: D.L('"आ" কোন ধ্বনি?', 'Which sound is "आ"?'), data: { options: [D.L('a', 'a'), D.L('ā', 'ā'), D.L('i', 'i')], correct: 1 } },
    { lessonId: lesson1, position: 1, type: 'matching', prompt: D.L('মিলিয়ে দিন', 'Match the pairs'), data: { pairs: [{ left: 'इ', right: 'i' }, { left: 'ई', right: 'ī' }, { left: 'उ', right: 'u' }] } },
    { lessonId: lesson1, position: 2, type: 'fill_blank', prompt: D.L('শূন্যস্থান পূরণ করুন', 'Fill in the blank'), data: { text: 'अ, ___, इ, ई', answers: [['आ', 'ā', 'aa']] } },
    { lessonId: lesson1, position: 3, type: 'flashcard', prompt: D.L('অর্থ মনে করুন', 'Recall the meaning'), data: { front: 'धर्म', back: D.L('ধর্ম, কর্তব্য', 'duty, right conduct') } },
    { lessonId: lesson2, position: 0, type: 'pronunciation', prompt: D.L('উচ্চারণ করুন', 'Say it aloud'), data: { text: 'नमस्ते', transliteration: 'namaste', passScore: 70 } },
  ]);
  counts.sanskrit_exercises = 5;
}
const testId = await ensure('sanskrit_tests', sanskritTests, and(eq(sanskritTests.courseId, courseId), eq(sanskritTests.level, 1)), { courseId, level: 1, title: D.L('১ম স্তরের পরীক্ষা', 'Level 1 test'), passingScore: 70, certificate: true, ...editorial });
const [testExercises] = await db.select({ n: sql<number>`count(*)::int` }).from(sanskritExercises).where(eq(sanskritExercises.testId, testId));
if (!testExercises?.n) {
  await db.insert(sanskritExercises).values([
    { testId, position: 0, type: 'mcq', prompt: D.L('"नमस्ते" অর্থ কী?', 'What does "नमस्ते" mean?'), data: { options: [D.L('বিদায়', 'goodbye'), D.L('আপনাকে প্রণাম', 'I bow to you'), D.L('ধন্যবাদ', 'thank you')], correct: 1 } },
    { testId, position: 1, type: 'mcq', prompt: D.L('দীর্ঘ "ঈ" কোনটি?', 'Which is the long "ī"?'), data: { options: [D.L('इ', 'इ'), D.L('ई', 'ई'), D.L('उ', 'उ')], correct: 1 } },
  ]);
  counts.sanskrit_exercises = (counts.sanskrit_exercises ?? 0) + 2;
}
for (const w of D.SANSKRIT_WORDS) await ensure('sanskrit_words', sanskritWords, eq(sanskritWords.devanagari, w.devanagari), { ...w, ...editorial });

// ---------- 3.12 Quiz: category, questions, a topic quiz, badge rules.
const quizCategory = await ensure('quiz_categories', quizCategories, eq(quizCategories.slug, 'scripture-basics'), { slug: 'scripture-basics', name: D.L('শাস্ত্র পরিচিতি', 'Scripture basics') });
const questionIds: string[] = [];
for (const q of D.QUIZ_QUESTIONS) questionIds.push(await ensure('quiz_questions', quizQuestions, sql`${quizQuestions.question}->>'en' = ${q.question.en}`, { ...q, categoryId: quizCategory, ...editorial }));
await ensure('quizzes', quizzes, eq(quizzes.slug, 'scripture-basics-1'), { slug: 'scripture-basics-1', kind: 'topic', title: D.L('শাস্ত্র পরিচিতি — ১', 'Scripture basics 1'), categoryId: quizCategory, questionIds, questionCount: 5, ...editorial });
for (const b of D.BADGES) await ensure('badges', badges, eq(badges.slug, b.slug), { ...b, ...editorial });

// ---------- 3.8 Panjika festivals (dates only; tithi data is computed on demand per region).
for (const f of D.FESTIVALS) {
  const { date, endDate, ...festival } = f as typeof f & { endDate?: string };
  const festivalId = await ensure('festivals', festivals, eq(festivals.slug, f.slug), { ...festival, ...demo });
  await ensure('festival_dates', festivalDates, and(eq(festivalDates.festivalId, festivalId), isNull(festivalDates.regionId), eq(festivalDates.date, date)), { festivalId, date, endDate, note: D.L('নমুনা তারিখ — আঞ্চলিক পঞ্জিকার সাথে মিলিয়ে নিন।', 'Sample date: verify against the regional panjika.') });
}

// ---------- 3.9 Audio: an album with two tracks.
const albumId = await ensure('audio_albums', audioAlbums, eq(audioAlbums.slug, 'daily-mantras'), { slug: 'daily-mantras', title: D.L('দৈনিক মন্ত্র', 'Daily mantras'), artist: APP_NAME, tags: ['mantra'], ...scripture });
for (const [i, t] of D.AUDIO_TRACKS.entries()) {
  const audioKey = `seed/audio/${t.slug}.wav`;
  await upload(audioKey, () => toneWav(t.frequency), 'audio/wav');
  await ensure('audio_tracks', audioTracks, eq(audioTracks.slug, t.slug), { slug: t.slug, albumId, title: t.title, artist: APP_NAME, audioKey, durationSeconds: 4, lyrics: t.lyrics, trackNumber: i + 1, tags: ['mantra'], ...scripture });
}

// ---------- Video library: two demo videos (a CC0 nature clip from MDN's examples) until real talks are added.
const demoClip = 'https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower';
const videoDemo = published(demoSource, 'CC0-1.0', 'Demo clip: MDN interactive examples (CC0)');
await ensure('videos', videos, eq(videos.slug, 'demo-quiet-morning'), { slug: 'demo-quiet-morning', title: D.L('শান্ত সকাল (ডেমো)', 'A quiet morning (demo)', 'शांत सुबह (डेमो)'), description: D.L('ধ্যানের আগে কয়েক মুহূর্ত স্থির হয়ে বসুন।', 'Sit still for a few moments before meditation.', 'ध्यान से पहले कुछ क्षण स्थिर बैठें।'), category: 'guided_practice', provider: 'url', externalUrl: `${demoClip}.mp4`, durationSeconds: 5, tags: ['demo', 'meditation'], sortOrder: 0, ...videoDemo });
await ensure('videos', videos, eq(videos.slug, 'demo-nature-pause'), { slug: 'demo-nature-pause', title: D.L('প্রকৃতির বিরতি (ডেমো)', 'A pause with nature (demo)', 'प्रकृति के साथ विराम (डेमो)'), description: D.L('শ্বাসের অনুশীলনের সঙ্গে দেখার জন্য একটি ছোট ক্লিপ।', 'A short clip to watch with a breathing practice.', 'श्वास अभ्यास के साथ देखने के लिए एक छोटी क्लिप।'), category: 'pranayam', provider: 'url', externalUrl: `${demoClip}.webm`, durationSeconds: 5, tags: ['demo'], sortOrder: 1, ...videoDemo });

// ---------- 3.11 Names (nakshatra/rashi filled from the first syllable) and 3.13 kids stories.
for (const [i, n] of D.NAMES.entries())
  await ensure('baby_names', babyNames, and(eq(babyNames.latin, n.latin), eq(babyNames.gender, n.gender)), { ...n, ...suggestFromName(n.latin), popularity: D.NAMES.length - i, ...editorial });
for (const [i, s] of D.KIDS_STORIES.entries()) await ensure('kids_stories', kidsStories, eq(kidsStories.slug, s.slug), { ...s, sortOrder: i, ...editorial });

// ---------- 3.14 Community: temples, a pandit, an event, forum, moderation, a donation campaign.
const aratiTimes = [
  { label: D.L('মঙ্গল আরতি', 'Mangala arati'), time: '05:30' },
  { label: D.L('সন্ধ্যা আরতি', 'Sandhya arati'), time: '18:30' },
];
const templeId = await ensure('temples', temples, eq(temples.slug, 'demo-radha-govinda-mandir-dhaka'), { slug: 'demo-radha-govinda-mandir-dhaka', name: D.L('ডেমো রাধা-গোবিন্দ মন্দির', 'Demo Radha-Govinda Mandir'), description: D.L('নমুনা মন্দির — বাস্তব নয়।', 'Sample temple, not a real listing.'), tradition: 'vaishnava', address: '1 Sample Road', city: 'Dhaka', country: 'BD', regionId: regionIds.bd, latitude: 23.7271, longitude: 90.3988, aratiTimes, openingHours: D.L('প্রতিদিন ভোর ৫টা – রাত ৯টা', 'Daily 5 am to 9 pm'), ...demo });
await ensure('temples', temples, eq(temples.slug, 'demo-shiva-mandir-dhaka'), { slug: 'demo-shiva-mandir-dhaka', name: D.L('ডেমো শিব মন্দির', 'Demo Shiva Mandir'), tradition: 'shaiva', address: '22 Example Lane', city: 'Dhaka', country: 'BD', regionId: regionIds.bd, latitude: 23.7806, longitude: 90.4193, aratiTimes, ...demo });
await ensure('temples', temples, eq(temples.slug, 'demo-kali-mandir-kolkata'), { slug: 'demo-kali-mandir-kolkata', name: D.L('ডেমো কালী মন্দির', 'Demo Kali Mandir'), tradition: 'shakta', address: '5 Sample Street', city: 'Kolkata', country: 'IN', regionId: regionIds['in-kol'], latitude: 22.5203, longitude: 88.3426, aratiTimes, ...demo });

await ensure('pandits', pandits, eq(pandits.slug, 'demo-pandit-dhaka'), {
  slug: 'demo-pandit-dhaka',
  name: D.L('ডেমো পণ্ডিত', 'Demo Pandit'),
  bio: D.L('নমুনা প্রোফাইল — গীতা পাঠ ও সংস্কৃত শিক্ষা।', 'Sample profile: Gita recitation and Sanskrit tutoring.'),
  tradition: 'general',
  languages: ['bn', 'sa', 'en'],
  services: [
    { key: 'gita-path', name: D.L('গীতা পাঠ', 'Gita recitation'), durationMinutes: 90, fee: 150_000, currency: 'BDT', online: false },
    { key: 'sanskrit-tutoring', name: D.L('সংস্কৃত পাঠদান', 'Sanskrit tutoring'), durationMinutes: 60, fee: 80_000, currency: 'BDT', online: true },
    { key: 'kirtan', name: D.L('কীর্তন', 'Kirtan'), durationMinutes: 120, fee: null, currency: null, online: false },
  ],
  city: 'Dhaka',
  country: 'BD',
  regionId: regionIds.bd,
  latitude: 23.75,
  longitude: 90.39,
  serviceRadiusKm: 20,
  timezone: 'Asia/Dhaka',
  weeklyHours: [0, 1, 2, 3, 4, 6].map((day) => ({ day, start: '09:00', end: '18:00' })),
  ...demo,
});

const eventStart = new Date(`${addDays(today, 14)}T12:00:00Z`); // 18:00 in Dhaka
await ensure('community_events', communityEvents, eq(communityEvents.slug, 'demo-gita-satsang'), { slug: 'demo-gita-satsang', title: D.L('গীতা সৎসঙ্গ (ডেমো)', 'Gita satsang (demo)'), description: D.L('গীতা ২য় অধ্যায় পাঠ ও আলোচনা।', 'Reading and discussion of Gita chapter 2.'), kind: 'satsang', templeId, regionId: regionIds.bd, organizer: 'Demo organiser', startsAt: eventStart, endsAt: new Date(eventStart.getTime() + 2 * 3_600_000), timezone: 'Asia/Dhaka', venue: 'Demo Radha-Govinda Mandir', address: '1 Sample Road, Dhaka', latitude: 23.7271, longitude: 90.3988, capacity: 100, ...demo });

// A division's weekly sadhay (Fridays from the next one, 17:00 Dhaka) and a programme with a timeline and contribution.
const friday = addDays(today, ((5 - new Date(`${today}T00:00:00Z`).getUTCDay() + 7) % 7) || 7);
const sadhayStart = new Date(`${friday}T11:00:00Z`);
await ensure('community_events', communityEvents, eq(communityEvents.slug, 'demo-weekly-sadhay-dhaka'), { slug: 'demo-weekly-sadhay-dhaka', title: D.L('সাপ্তাহিক সাধ্যায় · ঢাকা (ডেমো)', 'Weekly sadhay · Dhaka (demo)'), description: D.L('সন্ধ্যোপাসনা, যজ্ঞ ও বেদপাঠ।', 'Sandhya, yajna and Veda reading.'), kind: 'sadhay', regionId: regionIds.bd, recurrence: 'weekly', startsAt: sadhayStart, endsAt: new Date(sadhayStart.getTime() + 90 * 60_000), timezone: 'Asia/Dhaka', venue: 'Demo Arya Samaj Mandir', address: 'Sample Road, Dhaka', ...demo });
const onusthanStart = new Date(`${addDays(today, 21)}T03:00:00Z`); // 09:00 in Dhaka
await ensure('community_events', communityEvents, eq(communityEvents.slug, 'demo-annual-yajna'), {
  slug: 'demo-annual-yajna',
  title: D.L('বার্ষিক মহাযজ্ঞ (ডেমো)', 'Annual maha-yajna (demo)'),
  description: D.L('সারাদিনের যজ্ঞ, প্রবচন ও প্রীতিভোজ।', 'A day of yajna, discourse and a shared meal.'),
  kind: 'onusthan',
  regionId: regionIds.bd,
  startsAt: onusthanStart,
  endsAt: new Date(onusthanStart.getTime() + 8 * 3_600_000),
  timezone: 'Asia/Dhaka',
  venue: 'Demo community hall',
  address: 'Sample Road, Dhaka',
  timeline: [
    { time: '09:00', title: D.L('যজ্ঞ আরম্ভ', 'Yajna begins') },
    { time: '11:00', title: D.L('বেদপাঠ ও ভজন', 'Veda reading and bhajans') },
    { time: '13:00', title: D.L('প্রীতিভোজ', 'Shared meal') },
    { time: '15:00', title: D.L('প্রবচন', 'Discourse') },
  ],
  contributionAmount: 50000,
  currency: 'BDT',
  contributionNote: D.L('প্রীতিভোজ ও যজ্ঞসামগ্রীর জন্য।', 'Toward the meal and yajna materials.'),
  ...demo,
});

for (const [i, c] of [
  { slug: 'general', name: D.L('সাধারণ আলোচনা', 'General discussion') },
  { slug: 'gita-upanishads', name: D.L('গীতা ও উপনিষদ', 'Gita and Upanishads') },
  { slug: 'sanskrit', name: D.L('সংস্কৃত', 'Sanskrit') },
  { slug: 'daily-practice', name: D.L('দৈনিক সাধনা', 'Daily practice') },
].entries())
  await ensure('forum_categories', forumCategories, eq(forumCategories.slug, c.slug), { ...c, sortOrder: i, createdBy: adminId, updatedBy: adminId });
for (const t of [
  { pattern: 'casino', category: 'spam' as const, action: 'block' as const },
  { pattern: 'betting tips', category: 'spam' as const, action: 'block' as const },
  { pattern: 'free followers', category: 'spam' as const, action: 'review' as const },
  { pattern: 'loan offer', category: 'spam' as const, action: 'review' as const },
])
  await ensure('moderation_terms', moderationTerms, eq(moderationTerms.pattern, t.pattern), { ...t, kind: 'keyword', createdBy: adminId, updatedBy: adminId });

await ensure('donation_campaigns', donationCampaigns, eq(donationCampaigns.slug, 'demo-temple-roof-repair'), { slug: 'demo-temple-roof-repair', title: D.L('মন্দিরের ছাদ সংস্কার (ডেমো)', 'Temple roof repair (demo)'), description: D.L('নমুনা প্রচারাভিযান — অর্থ গ্রহণ করা হয় না।', 'Sample campaign; no real funds are collected.'), templeId, beneficiary: 'Demo Temple Trust', registrationInfo: 'Sample registration, not real', currency: 'BDT', acceptedCurrencies: ['BDT', 'USD'], goalAmount: 50_000_000, presetAmounts: [50_000, 100_000, 500_000], ...demo });

// ---------- 3.10 Chatbot: topic blocklist examples (sites are added by admins, none enabled here).
for (const b of [
  { pattern: 'rashifal', reason: 'Out of scope: horoscope' },
  { pattern: 'kundali', reason: 'Out of scope: birth chart' },
  { pattern: 'lottery number', reason: 'Gambling' },
])
  await ensure('chat_blocklist', chatBlocklist, eq(chatBlocklist.pattern, b.pattern), { ...b, kind: 'keyword', createdBy: adminId, updatedBy: adminId });

await pool.end();
const summary = Object.entries(counts).map(([k, v]) => `${k}: ${v}`);
console.log(summary.length ? `Seeded ${summary.join(', ')}` : 'Seed data already present; nothing to do');
console.log(`Super admin: ${adminEmail} (sign in with an email OTP)`);
