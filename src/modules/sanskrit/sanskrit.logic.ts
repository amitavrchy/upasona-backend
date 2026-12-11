import { addDays } from '../../common/time/dates.js';
import type { ExerciseData, ExerciseType } from './sanskrit.schema.js';

const norm = (s: string) => s.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();

/** Deterministic shuffle so a learner sees the same order on reload. */
function shuffle<T>(items: T[], seed: string): T[] {
  let h = 2166136261;
  for (const c of seed) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    h = Math.imul(h ^ (h >>> 15), 2246822507) >>> 0;
    const j = h % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** What a learner may see: answers stripped, matching sides shuffled. */
export function publicData(type: ExerciseType, data: ExerciseData, seed: string): Record<string, unknown> {
  switch (type) {
    case 'matching': {
      const d = data as { pairs: { left: string; right: string }[] };
      return { left: d.pairs.map((p) => p.left), right: shuffle(d.pairs.map((p) => p.right), seed) };
    }
    case 'fill_blank': {
      const d = data as { text: string; answers: string[][] };
      return { text: d.text, blanks: d.answers.length };
    }
    case 'mcq':
      return { options: (data as { options: unknown[] }).options };
    case 'pronunciation': {
      const d = data as { text: string; transliteration?: string; audioKey?: string; passScore?: number };
      return { text: d.text, transliteration: d.transliteration, audioKey: d.audioKey ?? null, passScore: d.passScore ?? 70 };
    }
    case 'flashcard':
      return data as Record<string, unknown>;
  }
}

export interface CheckResult {
  correct: boolean;
  /** 0–100 */
  score: number;
  expected: unknown;
}

/**
 * Grade an answer. matching: {pairs:[{left,right}]}; fill_blank: {answers:[...]};
 * mcq: {choice}; pronunciation: {score} from the app's on-device comparison; flashcard: {grade 0–5}.
 */
export function checkAnswer(type: ExerciseType, data: ExerciseData, answer: unknown): CheckResult {
  const a = (answer ?? {}) as Record<string, unknown>;
  switch (type) {
    case 'matching': {
      const d = data as { pairs: { left: string; right: string }[] };
      const given = new Map(((a.pairs as { left: string; right: string }[]) ?? []).map((p) => [norm(String(p.left)), norm(String(p.right))]));
      const right = d.pairs.filter((p) => given.get(norm(p.left)) === norm(p.right)).length;
      const score = Math.round((right / d.pairs.length) * 100);
      return { correct: right === d.pairs.length, score, expected: d.pairs };
    }
    case 'fill_blank': {
      const d = data as { text: string; answers: string[][] };
      const given = (a.answers as string[]) ?? [];
      const right = d.answers.filter((accepted, i) => accepted.some((x) => norm(x) === norm(String(given[i] ?? '')))).length;
      const score = Math.round((right / d.answers.length) * 100);
      return { correct: right === d.answers.length, score, expected: d.answers.map((x) => x[0]) };
    }
    case 'mcq': {
      const d = data as { correct: number };
      const ok = Number(a.choice) === d.correct;
      return { correct: ok, score: ok ? 100 : 0, expected: d.correct };
    }
    case 'pronunciation': {
      const d = data as { passScore?: number };
      const score = Math.max(0, Math.min(100, Math.round(Number(a.score) || 0)));
      return { correct: score >= (d.passScore ?? 70), score, expected: null };
    }
    case 'flashcard': {
      const grade = Math.max(0, Math.min(5, Math.round(Number(a.grade) || 0)));
      return { correct: grade >= 3, score: grade * 20, expected: null };
    }
  }
}

export interface SrsState {
  ease: number;
  intervalDays: number;
  reps: number;
}

/** SM-2: grade 0–5 → next ease, interval and due date. */
export function sm2(state: SrsState, grade: number, today: string): SrsState & { dueOn: string } {
  let { ease, intervalDays, reps } = state;
  if (grade < 3) {
    reps = 0;
    intervalDays = 1;
  } else {
    reps += 1;
    intervalDays = reps === 1 ? 1 : reps === 2 ? 6 : Math.round(intervalDays * ease);
  }
  ease = Math.max(1.3, ease + (0.1 - (5 - grade) * (0.08 + (5 - grade) * 0.02)));
  return { ease: Number(ease.toFixed(3)), intervalDays, reps, dueOn: addDays(today, intervalDays) };
}
