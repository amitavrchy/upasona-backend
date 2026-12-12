import { sql } from 'drizzle-orm';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { localDate } from '../src/common/time/dates.js';
import { LibraryService } from '../src/modules/library/library.service.js';
import { MediaService } from '../src/modules/media/media.service.js';
import { createTestApp, publish, signUp, type TestContext } from './helpers.js';

describe('Scripture, daily content, library, Sanskrit, quiz (e2e)', () => {
  let ctx: TestContext;
  let admin: Awaited<ReturnType<typeof signUp>>;
  let user: Awaited<ReturnType<typeof signUp>>;
  let sourceId: string;
  const meta = () => ({ sourceId, license: 'Public domain' });
  const today = localDate('Asia/Dhaka');

  beforeAll(async () => {
    ctx = await createTestApp();
    admin = await signUp(ctx, { role: 'super_admin' });
    user = await signUp(ctx);
    await ctx.http().post('/admin/regions').set(admin.auth).send({ code: 'bd', name: { bn: 'বাংলাদেশ' }, country: 'BD', timezone: 'Asia/Dhaka', latitude: 23.8, longitude: 90.4, isDefault: true }).expect(201);
    sourceId = (await ctx.http().post('/admin/sources').set(admin.auth).send({ name: 'Gita Press', license: 'Public domain' }).expect(201)).body.id;
  });
  afterAll(async () => {
    await ctx.app.close();
  });

  describe('scripture', () => {
    let textId: string;
    let planId: string;
    let enrollmentId: string;

    it('imports verses with a validation report, then publishes them', async () => {
      textId = await publish(ctx, admin, '/admin/scripture/texts', { slug: 'gita', kind: 'gita', title: { bn: 'শ্রীমদ্ভগবদ্গীতা', en: 'Bhagavad Gita' }, ...meta() });
      const header = 'chapter,verse,devanagari,translation.bn,translation.en,transliteration.en,commentary.author,commentary.body.bn,commentary.source';
      const bad = `${header}\n2,47,कर्मण्येवाधिकारस्ते,,,karmaṇy evādhikāras te,Shankara,ভাষ্য,Unknown Press\n`;
      const report = await ctx.http().post('/admin/scripture/import').set(admin.auth).send({ textId, format: 'csv', data: bad, license: 'Public domain' }).expect(200);
      expect(report.body.created).toBe(0);
      expect(report.body.errors.map((e: { field: string }) => e.field).sort()).toEqual(['translation']);

      const good = [
        header,
        '2,47,कर्मण्येवाधिकारस्ते मा फलेषु कदाचन,কর্মেই তোমার অধিকার,Your right is to action alone,karmaṇy evādhikāras te,Shankara,কর্মফলে আসক্তি ত্যাগ করো,Gita Press',
        '2,48,योगस्थः कुरु कर्माणि,যোগস্থ হয়ে কর্ম করো,Established in yoga perform actions,yoga-sthaḥ kuru karmāṇi,,,',
        '3,1,ज्यायसी चेत्कर्मणस्ते,অর্জুন বললেন,Arjuna said,jyāyasī cet,,,',
      ].join('\n');
      const done = await ctx.http().post('/admin/scripture/import').set(admin.auth).send({ textId, format: 'csv', data: good, license: 'Public domain', sourceId, publish: true }).expect(200);
      expect(done.body).toMatchObject({ created: 3, commentaries: 1 });
    });

    it('serves chapters with transliteration, translations and sourced commentary', async () => {
      const text = await ctx.http().get('/scripture/texts/gita').expect(200);
      expect(text.body.chapters.map((c: { number: number }) => c.number)).toEqual([2, 3]);
      expect(text.body.chapters.map((c: { verseCount: number }) => c.verseCount)).toEqual([2, 1]);
      const texts = await ctx.http().get('/scripture/texts').expect(200);
      expect(texts.body[0]).toMatchObject({ verseCount: 3, chapterCount: 2 });
      const ch = await ctx.http().get('/scripture/texts/gita/chapters/2').expect(200);
      expect(ch.body.verses).toHaveLength(2);
      expect(ch.body.verses[0]).toMatchObject({ ref: '2.47', transliteration: { en: 'karmaṇy evādhikāras te' } });
      expect(ch.body.verses[0].commentaries[0]).toMatchObject({ author: 'Shankara', sourceName: 'Gita Press' });
      const found = await ctx.http().get('/scripture/search?q=yoga').expect(200);
      expect(found.body[0].number).toBe(48);
    });

    it('serves a whole text for offline reading', async () => {
      const off = await ctx.http().get('/scripture/texts/gita/offline').expect(200);
      expect(off.body.verseCount).toBe(3);
      expect(off.body.chapters.map((c: { number: number; verses: unknown[] }) => [c.number, c.verses.length])).toEqual([
        [2, 2],
        [3, 1],
      ]);
      expect(off.body.chapters[0].verses[0].commentaries[0]).toMatchObject({ author: 'Shankara' });
      expect(Date.parse(off.body.updatedAt)).toBeGreaterThan(0);
      await ctx.http().get('/scripture/texts/nope/offline').expect(404);
    });

    it('builds a plan and follows it with pause, resume and catch-up', async () => {
      planId = (await ctx.http().post('/admin/scripture/plans').set(admin.auth).send({ slug: 'gita-30', textId, title: { bn: '৩০ দিনে গীতা' }, days: 30, ...meta() }).expect(201)).body.id;
      const gen = await ctx.http().post(`/admin/scripture/plans/${planId}/generate`).set(admin.auth).send({}).expect(200);
      expect(gen.body).toMatchObject({ days: 3, verses: 3 });
      for (const to of ['review', 'approved', 'published']) await ctx.http().post(`/admin/scripture/plans/${planId}/transition`).set(admin.auth).send({ to }).expect(200);

      const enr = await ctx.http().post('/scripture/enrollments').set(user.auth).send({ planId, reminderTime: '07:00' }).expect(201);
      enrollmentId = enr.body.id;
      expect(enr.body.currentDay).toBe(1);
      const reading = await ctx.http().get(`/scripture/enrollments/${enrollmentId}/reading`).set(user.auth).expect(200);
      expect(reading.body.parts[0].verses[0].ref).toBe('2.47');
      const completed = await ctx.http().post(`/scripture/enrollments/${enrollmentId}/days/1/complete`).set(user.auth).expect(200);
      expect(completed.body.todayDone).toBe(true);
      await ctx.http().post(`/scripture/enrollments/${enrollmentId}/days/2/complete`).set(user.auth).expect(400);

      // Simulate starting 5 days ago with only day 1 read: the 3-day plan is on its last day, day 2 missed.
      await ctx.db.execute(sql`update plan_enrollments set started_on = (${today}::date - 5) where id = ${enrollmentId}`);
      let list = await ctx.http().get('/scripture/enrollments').set(user.auth).expect(200);
      expect(list.body[0]).toMatchObject({ currentDay: 3, missedDays: [2] });
      const shifted = await ctx.http().post(`/scripture/enrollments/${enrollmentId}/catch-up`).set(user.auth).send({ strategy: 'shift' }).expect(200);
      expect(shifted.body.enrollment.currentDay).toBe(2);
      expect(shifted.body.enrollment.missedDays).toEqual([]);

      await ctx.http().post(`/scripture/enrollments/${enrollmentId}/pause`).set(user.auth).expect(200);
      await ctx.http().post(`/scripture/enrollments/${enrollmentId}/resume`).set(user.auth).expect(200);
      list = await ctx.http().get('/scripture/enrollments').set(user.auth).expect(200);
      expect(list.body[0]).toMatchObject({ status: 'active', currentDay: 2 });
    });

    it('keeps bookmarks, encrypted notes and reading progress', async () => {
      const ch = await ctx.http().get('/scripture/texts/gita/chapters/2').expect(200);
      const verseId = ch.body.verses[0].id;
      await ctx.http().put(`/scripture/verses/${verseId}/bookmark`).set(user.auth).expect(200);
      expect((await ctx.http().get('/scripture/bookmarks').set(user.auth).expect(200)).body).toHaveLength(1);
      await ctx.http().put(`/scripture/verses/${verseId}/note`).set(user.auth).send({ body: 'Act without attachment' }).expect(200);
      const raw = (await ctx.db.execute<{ body_encrypted: string }>(sql`select body_encrypted from verse_notes limit 1`)).rows[0];
      expect(raw.body_encrypted).not.toContain('attachment');
      expect((await ctx.http().get(`/scripture/notes?verseId=${verseId}`).set(user.auth).expect(200)).body[0].body).toBe('Act without attachment');
      await ctx.http().post('/scripture/reads').set(user.auth).send({ verseIds: [verseId] }).expect(200);
      const progress = await ctx.http().get('/scripture/progress').set(user.auth).expect(200);
      expect(progress.body.texts[0]).toMatchObject({ read: 1, total: 3 });
    });
  });

  describe('daily mantra and motivation', () => {
    it('auto-fills from the pool, lets admins pin a date, and feeds widgets', async () => {
      const m1 = await publish(ctx, admin, '/admin/daily/mantras', { sanskrit: 'ॐ नमः शिवाय', meaning: { bn: 'শিবকে প্রণাম' }, ...meta() });
      const m2 = await publish(ctx, admin, '/admin/daily/mantras', { sanskrit: 'ॐ शान्तिः', meaning: { bn: 'শান্তি' }, ...meta() });
      await publish(ctx, admin, '/admin/daily/motivation', { body: { bn: 'প্রতিদিন একটু এগোও' }, author: 'Upasona', ...meta() });
      const day = await ctx.http().get(`/daily/today?date=${today}`).expect(200);
      expect([m1, m2]).toContain(day.body.mantra.id);
      expect(day.body.motivation.body.bn).toBe('প্রতিদিন একটু এগোও');

      const other = day.body.mantra.id === m1 ? m2 : m1;
      await ctx.http().put(`/admin/daily/assignments/${today}/mantra`).set(admin.auth).send({ itemId: other }).expect(200);
      expect((await ctx.http().get(`/daily/today?date=${today}`).expect(200)).body.mantra.id).toBe(other);

      const queue = await ctx.http().get(`/admin/daily/queue?from=${today}&days=3`).set(admin.auth).expect(200);
      expect(queue.body.days[0].mantra.state).toBe('assigned');
      expect(queue.body.days[1].mantra.state).toBe('gap');
      await ctx.http().post('/admin/daily/autofill').set(admin.auth).send({ from: today, days: 3 }).expect(200);
      const widget = await ctx.http().get(`/daily/widget?from=${today}&days=3`).expect(200);
      expect(widget.body.days.every((d: { mantra: unknown }) => d.mantra)).toBe(true);
    });
  });

  describe('PDF library', () => {
    it('refuses out-of-scope categories and PDFs without a license', async () => {
      await ctx.http().post('/admin/library/categories').set(admin.auth).send({ slug: 'puran', name: { bn: 'পুরাণ' } }).expect(400);
      await ctx.http().post('/admin/library/books').set(admin.auth).send({ slug: 'x', title: { bn: 'X' }, pdfKey: 'library/x.pdf', license: 'unspecified' }).expect(400);
    });

    it('indexes PDF text for in-book search and remembers the reading position', async () => {
      const doc = await PDFDocument.create();
      const font = await doc.embedFont(StandardFonts.Helvetica);
      doc.addPage().drawText('Introduction to the Upanishads', { x: 50, y: 700, font });
      doc.addPage().drawText('Atman is Brahman, says the sage.', { x: 50, y: 700, font });
      await ctx.app.get(MediaService).putBuffer('library/upanishad-intro.pdf', Buffer.from(await doc.save()), 'application/pdf');

      const categoryId = (await ctx.http().post('/admin/library/categories').set(admin.auth).send({ slug: 'upanishad', name: { bn: 'উপনিষদ' } }).expect(201)).body.id;
      const bookId = await publish(ctx, admin, '/admin/library/books', {
        slug: 'upanishad-intro',
        title: { bn: 'উপনিষদ পরিচিতি', en: 'Introduction to the Upanishads' },
        categoryId,
        pdfKey: 'library/upanishad-intro.pdf',
        license: 'CC BY 4.0',
        sourceId,
      });
      await ctx.app.get(LibraryService).index(bookId);
      const detail = await ctx.http().get(`/library/books/${bookId}`).expect(200);
      expect(detail.body).toMatchObject({ pageCount: 2, license: 'CC BY 4.0' });
      expect(detail.body.downloadUrl).toBeTruthy();
      const manifest = await ctx.http().post('/library/offline-manifest').send({ bookIds: [bookId, '00000000-0000-4000-8000-000000000000'] }).expect(200);
      expect(manifest.body).toEqual([expect.objectContaining({ id: bookId, slug: 'upanishad-intro', version: expect.any(Number), downloadUrl: expect.any(String) })]);
      expect(manifest.body[0]).not.toHaveProperty('pdfKey');
      await ctx.http().post('/library/offline-manifest').send({ bookIds: ['bad'] }).expect(400);
      const found = await ctx.http().get(`/library/books/${bookId}/search?q=brahman`).expect(200);
      expect(found.body.results).toEqual([expect.objectContaining({ page: 2 })]);

      await ctx.http().put(`/library/books/${bookId}/position`).set(user.auth).send({ page: 2, zoom: 1.5 }).expect(200);
      const stale = await ctx.http().put(`/library/books/${bookId}/position`).set(user.auth).send({ page: 1, clientUpdatedAt: '2020-01-01T00:00:00Z' }).expect(200);
      expect(stale.body.page).toBe(2);
      expect((await ctx.http().get('/library/recent').set(user.auth).expect(200)).body[0].page).toBe(2);
      const cats = await ctx.http().get('/library/categories').expect(200);
      expect(cats.body.find((c: { slug: string }) => c.slug === 'upanishad').books).toBe(1);
    });
  });

  describe('Sanskrit LMS', () => {
    let courseId: string;
    let lessonId: string;
    let mcqId: string;

    it('builds a course, hides answers and grades exercises with XP once', async () => {
      courseId = await publish(ctx, admin, '/admin/sanskrit/courses', { slug: 'level-1', title: { bn: 'সংস্কৃত ১' }, ...meta() });
      const unitId = (await ctx.http().post('/admin/sanskrit/units').set(admin.auth).send({ courseId, title: { bn: 'বর্ণমালা' } }).expect(201)).body.id;
      lessonId = (
        await ctx
          .http()
          .post('/admin/sanskrit/lessons')
          .set(admin.auth)
          .send({ courseId, unitId, title: { bn: 'স্বরবর্ণ' }, blocks: [{ type: 'text', body: { bn: 'অ আ ই' } }, { type: 'example', devanagari: 'अ', meaning: { bn: 'অ' } }], ...meta() })
          .expect(201)
      ).body.id;
      mcqId = (
        await ctx.http().post('/admin/sanskrit/exercises').set(admin.auth).send({ lessonId, type: 'mcq', prompt: { bn: '"অ" কোনটি?' }, data: { options: [{ bn: 'इ' }, { bn: 'अ' }], correct: 1 } }).expect(201)
      ).body.id;
      await ctx.http().post('/admin/sanskrit/exercises').set(admin.auth).send({ lessonId, type: 'fill_blank', prompt: { bn: 'পূরণ করো' }, data: { text: '___ ___', answers: [['x']] } }).expect(400);
      await ctx.http().post('/admin/sanskrit/exercises').set(admin.auth).send({ lessonId, type: 'flashcard', prompt: { bn: 'কার্ড' }, data: { front: 'अग्निः', back: { bn: 'আগুন' } } }).expect(201);
      for (const to of ['review', 'approved', 'published']) await ctx.http().post(`/admin/sanskrit/lessons/${lessonId}/transition`).set(admin.auth).send({ to }).expect(200);

      const lesson = await ctx.http().get(`/sanskrit/lessons/${lessonId}`).set(user.auth).expect(200);
      const mcq = lesson.body.exercises.find((e: { id: string }) => e.id === mcqId);
      expect(mcq.data).not.toHaveProperty('correct');

      await ctx.http().post(`/sanskrit/exercises/${mcqId}/answer`).set(user.auth).send({ answer: { choice: 0 } }).expect(200).expect((r) => expect(r.body.correct).toBe(false));
      const right = await ctx.http().post(`/sanskrit/exercises/${mcqId}/answer`).set(user.auth).send({ answer: { choice: 1 } }).expect(200);
      expect(right.body).toMatchObject({ correct: true, xp: 5 });
      const again = await ctx.http().post(`/sanskrit/exercises/${mcqId}/answer`).set(user.auth).send({ answer: { choice: 1 } }).expect(200);
      expect(again.body.xp).toBe(0);

      const done = await ctx.http().post(`/sanskrit/lessons/${lessonId}/complete`).set(user.auth).expect(200);
      expect(done.body).toMatchObject({ score: 50, xp: 10, next: null });
    });

    it('reorders the course in the builder and snapshots a version', async () => {
      const tree = await ctx.http().get(`/admin/sanskrit/courses/${courseId}/tree`).set(admin.auth).expect(200);
      const unit = tree.body.units[0];
      await ctx.http().put(`/admin/sanskrit/courses/${courseId}/structure`).set(admin.auth).send({ units: [{ id: unit.id, lessons: [lessonId] }] }).expect(200);
      await ctx.http().put(`/admin/sanskrit/courses/${courseId}/structure`).set(admin.auth).send({ units: [{ id: unit.id, lessons: [lessonId, lessonId] }] }).expect(400);
      const snap = await ctx.http().post(`/admin/sanskrit/courses/${courseId}/snapshots`).set(admin.auth).send({ note: 'v1' }).expect(201);
      expect(snap.body.version).toBe(1);
    });

    it('issues a verifiable PDF certificate for a passed level test', async () => {
      const testId = (await ctx.http().post('/admin/sanskrit/tests').set(admin.auth).send({ courseId, title: { bn: 'স্তর ১ পরীক্ষা', en: 'Level 1 test' }, certificate: true, ...meta() }).expect(201)).body.id;
      const q = (await ctx.http().post('/admin/sanskrit/exercises').set(admin.auth).send({ testId, type: 'mcq', prompt: { bn: '?' }, data: { options: [{ bn: 'a' }, { bn: 'b' }], correct: 0 } }).expect(201)).body.id;
      for (const to of ['review', 'approved', 'published']) await ctx.http().post(`/admin/sanskrit/tests/${testId}/transition`).set(admin.auth).send({ to }).expect(200);
      const res = await ctx.http().post(`/sanskrit/tests/${testId}/submit`).set(user.auth).send({ answers: [{ exerciseId: q, answer: { choice: 0 } }] }).expect(200);
      expect(res.body).toMatchObject({ score: 100, passed: true, xp: 50 });
      expect(res.body.certificate.downloadUrl).toBeTruthy();
      const verify = await ctx.http().get(`/sanskrit/certificates/${res.body.certificate.code}/verify`).expect(200);
      expect(verify.body).toMatchObject({ valid: true, title: 'Level 1 test', score: 100 });
    });

    it('serves the word of the day and SRS cards', async () => {
      await publish(ctx, admin, '/admin/sanskrit/words', { devanagari: 'धर्मः', transliteration: 'dharmaḥ', meaning: { bn: 'ধর্ম' }, ...meta() });
      const word = await ctx.http().get(`/sanskrit/word-of-the-day?date=${today}`).expect(200);
      expect(word.body.devanagari).toBe('धर्मः');
      const due = await ctx.http().get('/sanskrit/srs/due').set(user.auth).expect(200);
      const ids = due.body.cards.map((c: { cardId: string }) => c.cardId.split(':')[0]).sort();
      expect(ids).toEqual(['ex', 'word']);
      const review = await ctx.http().post('/sanskrit/srs/review').set(user.auth).send({ cardId: due.body.cards[0].cardId, grade: 5 }).expect(200);
      expect(review.body.card).toMatchObject({ reps: 1, intervalDays: 1 });
    });
  });

  describe('quiz and gamification', () => {
    it('runs the daily quiz once, grants XP, ranks only quiz/Sanskrit and awards badges', async () => {
      await publish(ctx, admin, '/admin/badges', { slug: 'first-steps', name: { bn: 'প্রথম পদক্ষেপ' }, rule: { metric: 'quizzes_completed', threshold: 1 }, license: 'Upasona original' });
      for (let i = 0; i < 3; i++) {
        await publish(ctx, admin, '/admin/quiz/questions', { question: { bn: `প্রশ্ন ${i}` }, options: [{ bn: 'হ্যাঁ' }, { bn: 'না' }], correctIndex: 0, ...meta() });
      }
      await ctx.http().post('/admin/quiz/questions').set(admin.auth).send({ question: { bn: '?' }, options: [{ bn: 'a' }, { bn: 'b' }], correctIndex: 5, ...meta() }).expect(400);

      const daily = await ctx.http().get(`/quiz/daily?date=${today}`).expect(200);
      const started = await ctx.http().post(`/quiz/${daily.body.id}/start`).set(user.auth).expect(201);
      expect(started.body.questions[0]).not.toHaveProperty('correctIndex');
      const answers = started.body.questions.map((q: { id: string }) => ({ questionId: q.id, choice: 0 }));
      const result = await ctx.http().post(`/quiz/attempts/${started.body.attemptId}/submit`).set(user.auth).send({ answers }).expect(200);
      expect(result.body).toMatchObject({ correct: 3, total: 3, xp: 6 });
      expect(result.body.newBadges.map((b: { slug: string }) => b.slug)).toEqual(['first-steps']);
      await ctx.http().post(`/quiz/${daily.body.id}/start`).set(user.auth).expect(409);

      const board = await ctx.http().get('/leaderboards/quiz?period=week').set(user.auth).expect(200);
      expect(board.body.me).toEqual({ rank: 1, xp: 6 });
      const sanskritBoard = await ctx.http().get('/leaderboards/sanskrit?period=all').set(user.auth).expect(200);
      expect(sanskritBoard.body.me.xp).toBeGreaterThanOrEqual(65);
      await ctx.http().get('/leaderboards/upasona').set(user.auth).expect(400);
      await ctx.http().get('/leaderboards/yoga').set(user.auth).expect(400);

      const profile = await ctx.http().get('/me/gamification').set(user.auth).expect(200);
      expect(profile.body.xp.quiz).toBe(6);
      expect(profile.body.streaks.quiz.current).toBe(1);
    });
  });
});
