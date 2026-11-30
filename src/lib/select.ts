import type { Bank, Question, Section } from '../data/content'
import type { Progress } from '../state/store'
import { dueReviews } from '../state/game'

/** Deterministic PRNG (mulberry32) so the daily challenge is the same all day. */
export function rng(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export const hash = (s: string) => {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619)
  return h >>> 0
}

export function shuffle<T>(arr: T[], rand = Math.random): T[] {
  const a = [...arr]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

/**
 * Pick practice questions: unseen first, then questions answered wrong last time,
 * then the rest (least recently seen first). Reading/diagram questions that share a
 * text are kept together so you don't read the same passage for one question.
 */
export function pickPractice(bank: Bank, p: Progress, sections: Section[], count: number, testIds?: string[]): Question[] {
  const pool = bank.questions.filter((q) => sections.includes(q.section) && (!testIds || testIds.includes(q.testId)))
  const score = (q: Question) => {
    const s = p.q[q.id]
    if (!s) return 0 + Math.random()
    if (!s.lastCorrect) return 1 + Math.random()
    return 2 + Math.min(1, s.correct / Math.max(1, s.seen)) + (1 - Math.min(1, (Date.now() - s.last) / (30 * 86400000)))
  }
  // group by shared context
  const groups = new Map<string, Question[]>()
  for (const q of pool) {
    const key = q.ctx ? `${q.testId}/${q.pass}/ctx${q.ctx.join(',')}` : q.id
    const g = groups.get(key) ?? []
    g.push(q)
    groups.set(key, g)
  }
  const ranked = [...groups.values()]
    .map((g) => ({ g: g.sort((a, b) => a.q - b.q), s: Math.min(...g.map(score)) }))
    .sort((a, b) => a.s - b.s)
  const out: Question[] = []
  for (const { g } of ranked) {
    if (out.length >= count) break
    out.push(...g.slice(0, count - out.length))
  }
  // keep context groups together but shuffle the order of groups/single questions
  const chunks: Question[][] = []
  for (const q of out) {
    const last = chunks[chunks.length - 1]
    if (last && q.ctx && last[0].ctx && last[0].testId === q.testId && last[0].pass === q.pass && last[0].ctx.join() === q.ctx.join()) last.push(q)
    else chunks.push([q])
  }
  return shuffle(chunks).flat()
}

/** Same 10 questions for everyone on a given day: one per section + a few extra, no LÄS/DTK groups. */
export function pickDaily(bank: Bank, day: string): Question[] {
  const rand = rng(hash('daily:' + day))
  const plan: Section[] = ['ORD', 'ORD', 'MEK', 'MEK', 'XYZ', 'XYZ', 'KVA', 'KVA', 'NOG', 'DTK']
  const used = new Set<string>()
  const out: Question[] = []
  for (const s of plan) {
    const pool = bank.questions.filter((q) => q.section === s && !used.has(q.id))
    const q = pool[Math.floor(rand() * pool.length)]
    used.add(q.id)
    out.push(q)
  }
  return shuffle(out, rand)
}

export function pickReview(bank: Bank, p: Progress, max = 20): Question[] {
  const due = dueReviews(p)
    .map((id) => bank.byId.get(id))
    .filter((q): q is Question => !!q)
    .sort((a, b) => (p.q[a.id]?.box ?? 0) - (p.q[b.id]?.box ?? 0))
  return shuffle(due.slice(0, max))
}
