// Gamification rules: XP, levels, combos, streaks, spaced repetition, achievements.
import type { Question, Section } from '../data/content'
import { secondsPerQuestion } from '../data/content'
import { dayKey, daysBetween, getProgress, setProgress, type ExamRecord, type Progress } from './store'

// ---------------------------------------------------------------- notifications

export type GameEvent =
  | { type: 'xp'; amount: number; label?: string }
  | { type: 'level'; level: number; title: string }
  | { type: 'achievement'; id: string }
  | { type: 'goal' }
  | { type: 'streak'; days: number }

const eventListeners = new Set<(e: GameEvent) => void>()
export const onGameEvent = (fn: (e: GameEvent) => void) => {
  eventListeners.add(fn)
  return () => {
    eventListeners.delete(fn)
  }
}
const emit = (e: GameEvent) => eventListeners.forEach((l) => l(e))

// ---------------------------------------------------------------- levels

/** Cumulative XP needed to reach `level` (level 1 = 0 XP). */
export const xpForLevel = (level: number) => 50 * (level - 1) * level

export function levelOf(xp: number) {
  let level = 1
  while (xp >= xpForLevel(level + 1)) level++
  const base = xpForLevel(level)
  const next = xpForLevel(level + 1)
  return { level, into: xp - base, span: next - base, title: titleFor(level) }
}

const TITLES: [number, string][] = [
  [1, 'Nybörjare'],
  [3, 'Plugghäst'],
  [6, 'Ordvrängare'],
  [10, 'Diagramdetektiv'],
  [15, 'Provräv'],
  [20, 'Normeringsninja'],
  [26, 'Tvåpoängare'],
  [33, 'Högskolelegend'],
]
export const titleFor = (level: number) => [...TITLES].reverse().find(([l]) => level >= l)![1]

// ---------------------------------------------------------------- combos

export const comboMultiplier = (combo: number) => (combo >= 10 ? 3 : combo >= 5 ? 2 : combo >= 3 ? 1.5 : 1)

// ---------------------------------------------------------------- spaced repetition (Leitner)

const BOX_DAYS = [0, 1, 3, 7, 14, 30]
const DAY = 86400000

export function isDue(p: Progress, qid: string, now = Date.now()) {
  const s = p.q[qid]
  return !!s && s.box >= 0 && s.box < BOX_DAYS.length && s.due <= now
}

export const dueReviews = (p: Progress, now = Date.now()) => Object.keys(p.q).filter((id) => isDue(p, id, now))

// ---------------------------------------------------------------- core: record XP / activity

function addXp(p: Progress, amount: number): Progress {
  const today = dayKey()
  const before = levelOf(p.xp).level
  const day = p.days[today] ?? { xp: 0, answered: 0, correct: 0 }
  const goalBefore = day.xp >= p.settings.dailyGoal
  const next: Progress = { ...p, xp: p.xp + amount, days: { ...p.days, [today]: { ...day, xp: day.xp + amount } } }
  const after = levelOf(next.xp)
  if (after.level > before) queueMicrotask(() => emit({ type: 'level', level: after.level, title: after.title }))
  if (!goalBefore && day.xp + amount >= p.settings.dailyGoal) {
    next.goalDays = p.goalDays + 1
    queueMicrotask(() => emit({ type: 'goal' }))
  }
  return touchStreak(next)
}

function touchStreak(p: Progress): Progress {
  const today = dayKey()
  const s = p.streak
  if (s.lastDay === today) return p
  let current = 1
  let freezes = s.freezes
  if (s.lastDay) {
    const gap = daysBetween(s.lastDay, today)
    if (gap === 1) current = s.current + 1
    else if (gap > 1 && gap - 1 <= freezes) {
      freezes -= gap - 1
      current = s.current + 1
    }
  }
  // earn a streak freeze every 7 days (max 3)
  if (current % 7 === 0) freezes = Math.min(3, freezes + 1)
  if (current > 1) queueMicrotask(() => emit({ type: 'streak', days: current }))
  return { ...p, streak: { current, best: Math.max(s.best, current), lastDay: today, freezes } }
}

export interface AnswerResult {
  correct: boolean
  xp: number
  combo: number
  fast: boolean
}

/**
 * Record one practice answer. `combo` is the running combo before this answer.
 * mode 'exam' records stats but XP is granted separately on completion.
 */
export function recordAnswer(
  q: Question,
  correct: boolean,
  ms: number,
  combo: number,
  mode: 'practice' | 'review' | 'exam' | 'daily',
): AnswerResult {
  const newCombo = correct ? combo + 1 : 0
  const fast = correct && ms <= secondsPerQuestion(q.section) * 1000
  let xp = 0
  if (mode !== 'exam') {
    xp = correct ? Math.round(10 * comboMultiplier(newCombo)) + (fast ? 3 : 0) : 1
    if (mode === 'review' && correct) xp += 5
  }
  setProgress((p) => {
    const now = Date.now()
    const prev = p.q[q.id] ?? { seen: 0, correct: 0, last: 0, lastCorrect: false, box: -1, due: 0 }
    let box = prev.box
    if (!correct) box = 0
    else if (box >= 0) box = box + 1
    const st = {
      seen: prev.seen + 1,
      correct: prev.correct + (correct ? 1 : 0),
      last: now,
      lastCorrect: correct,
      box,
      due: box >= 0 && box < BOX_DAYS.length ? now + BOX_DAYS[box] * DAY : 0,
    }
    const sec = p.sections[q.section] ?? { answered: 0, correct: 0, timeMs: 0 }
    const today = dayKey()
    const day = p.days[today] ?? { xp: 0, answered: 0, correct: 0 }
    let next: Progress = {
      ...p,
      q: { ...p.q, [q.id]: st },
      sections: {
        ...p.sections,
        [q.section]: {
          answered: sec.answered + 1,
          correct: sec.correct + (correct ? 1 : 0),
          timeMs: sec.timeMs + (mode === 'exam' ? 0 : Math.min(ms, 15 * 60000)),
          timed: (sec.timed ?? 0) + (mode === 'exam' ? 0 : 1),
        },
      },
      days: { ...p.days, [today]: { ...day, answered: day.answered + 1, correct: day.correct + (correct ? 1 : 0) } },
      bestCombo: Math.max(p.bestCombo, newCombo),
      reviews: p.reviews + (mode === 'review' ? 1 : 0),
    }
    if (xp) next = addXp(next, xp)
    else next = touchStreak(next)
    return next
  })
  checkAchievements({ fast, combo: newCombo })
  return { correct, xp, combo: newCombo, fast }
}

export function grantXp(amount: number, label?: string) {
  setProgress((p) => addXp(p, amount))
  emit({ type: 'xp', amount, label })
  checkAchievements({})
}

export function recordWordGame(results: { id: string; correct: boolean }[], score: number) {
  setProgress((p) => {
    const words = { ...p.words }
    for (const r of results) {
      const w = words[r.id] ?? { seen: 0, correct: 0 }
      words[r.id] = { seen: w.seen + 1, correct: w.correct + (r.correct ? 1 : 0) }
    }
    return { ...p, words, wordBest: Math.max(p.wordBest, score) }
  })
  const xp = results.filter((r) => r.correct).length * 4
  if (xp) grantXp(xp, 'Ordkamp')
  checkAchievements({ wordScore: score })
}

export function recordExam(rec: ExamRecord, practiceXp: number) {
  setProgress((p) => ({ ...p, exams: [...p.exams, rec], activeExam: null }))
  grantXp(practiceXp, 'Provsimulering')
  checkAchievements({ exam: rec })
}

export function recordSession(correct: number, total: number, kind: 'practice' | 'daily' | 'review') {
  if (kind === 'daily') {
    setProgress((p) => ({ ...p, daily: { ...p.daily, [dayKey()]: { correct, total } } }))
    grantXp(30, 'Dagens utmaning')
  } else if (total >= 10 && correct === total) {
    grantXp(25, 'Felfri runda!')
  }
  checkAchievements({ session: { correct, total, kind } })
}

// ---------------------------------------------------------------- achievements

export interface Achievement {
  id: string
  emoji: string
  name: string
  desc: string
  check: (p: Progress, ctx: AchievementCtx) => boolean
}

interface AchievementCtx {
  fast?: boolean
  combo?: number
  wordScore?: number
  exam?: ExamRecord
  session?: { correct: number; total: number; kind: string }
}

const totalAnswered = (p: Progress) => Object.values(p.sections).reduce((a, s) => a + (s?.answered ?? 0), 0)
const secCorrect = (p: Progress, s: Section) => p.sections[s]?.correct ?? 0
const fullExams = (p: Progress) => p.exams.filter((e) => e.passes.length === 4)

export const ACHIEVEMENTS: Achievement[] = [
  { id: 'first', emoji: '👣', name: 'Första steget', desc: 'Svara på din första fråga', check: (p) => totalAnswered(p) >= 1 },
  { id: 'a100', emoji: '💯', name: 'Hundralappen', desc: 'Svara på 100 frågor', check: (p) => totalAnswered(p) >= 100 },
  { id: 'a500', emoji: '🏋️', name: 'Uthållig', desc: 'Svara på 500 frågor', check: (p) => totalAnswered(p) >= 500 },
  { id: 'a1000', emoji: '🗻', name: 'Bergsbestigare', desc: 'Svara på 1 000 frågor', check: (p) => totalAnswered(p) >= 1000 },
  { id: 'streak3', emoji: '🔥', name: 'Varm i kläderna', desc: '3 dagar i rad', check: (p) => p.streak.best >= 3 },
  { id: 'streak7', emoji: '📅', name: 'En hel vecka', desc: '7 dagar i rad', check: (p) => p.streak.best >= 7 },
  { id: 'streak30', emoji: '🌋', name: 'Vulkan', desc: '30 dagar i rad', check: (p) => p.streak.best >= 30 },
  { id: 'combo10', emoji: '⚡', name: 'Kombokung', desc: '10 rätt i rad', check: (p) => p.bestCombo >= 10 },
  { id: 'combo25', emoji: '🌪️', name: 'Ostoppbar', desc: '25 rätt i rad', check: (p) => p.bestCombo >= 25 },
  {
    id: 'perfect',
    emoji: '✨',
    name: 'Felfri',
    desc: 'Alla rätt på en runda med minst 10 frågor',
    check: (_p, c) => !!c.session && c.session.total >= 10 && c.session.correct === c.session.total,
  },
  { id: 'goal7', emoji: '🎯', name: 'Målmedveten', desc: 'Nå dagsmålet 7 gånger', check: (p) => p.goalDays >= 7 },
  { id: 'exam1', emoji: '📝', name: 'Generalrepetition', desc: 'Gör ett simulerat provpass', check: (p) => p.exams.length >= 1 },
  { id: 'full1', emoji: '🎓', name: 'Hela köret', desc: 'Gör ett helt simulerat prov (4 pass)', check: (p) => fullExams(p).length >= 1 },
  { id: 'score10', emoji: '🥉', name: 'Godkänt och mer', desc: 'Minst 1,0 på ett helt prov', check: (p) => fullExams(p).some((e) => (e.total ?? 0) >= 1.0) },
  { id: 'score15', emoji: '🥈', name: 'Läkarlinjen nästa?', desc: 'Minst 1,5 på ett helt prov', check: (p) => fullExams(p).some((e) => (e.total ?? 0) >= 1.5) },
  { id: 'score20', emoji: '🥇', name: 'Full pott', desc: '2,0 på ett helt prov', check: (p) => fullExams(p).some((e) => (e.total ?? 0) >= 2.0) },
  {
    id: 'allround',
    emoji: '🧭',
    name: 'Allsidig',
    desc: '20 rätt i varje delprov',
    check: (p) => (['ORD', 'LÄS', 'MEK', 'XYZ', 'KVA', 'NOG', 'DTK'] as Section[]).every((s) => secCorrect(p, s) >= 20),
  },
  { id: 'dtk50', emoji: '🔍', name: 'Diagramdetektiv', desc: '50 rätt på DTK', check: (p) => secCorrect(p, 'DTK') >= 50 },
  { id: 'nog50', emoji: '🧠', name: 'Logiker', desc: '50 rätt på NOG', check: (p) => secCorrect(p, 'NOG') >= 50 },
  { id: 'ord100', emoji: '📚', name: 'Ordbajsare', desc: '100 rätt på ORD', check: (p) => secCorrect(p, 'ORD') + Object.values(p.words).reduce((a, w) => a + w.correct, 0) >= 100 },
  { id: 'word20', emoji: '🗯️', name: 'Snabbtänkt', desc: 'Minst 20 poäng i Ordkamp', check: (p) => p.wordBest >= 20 },
  { id: 'review50', emoji: '♻️', name: 'Lär av misstagen', desc: 'Repetera 50 felbanksfrågor', check: (p) => p.reviews >= 50 },
  { id: 'daily5', emoji: '☀️', name: 'Daglig dos', desc: 'Klara dagens utmaning 5 gånger', check: (p) => Object.keys(p.daily).length >= 5 },
  { id: 'night', emoji: '🦉', name: 'Nattuggla', desc: 'Plugga efter klockan 23', check: () => new Date().getHours() >= 23 },
  { id: 'early', emoji: '🐓', name: 'Morgonpigg', desc: 'Plugga före klockan 7', check: () => new Date().getHours() < 7 },
  { id: 'level10', emoji: '⭐', name: 'Nivå 10', desc: 'Nå nivå 10', check: (p) => levelOf(p.xp).level >= 10 },
]

function checkAchievements(ctx: AchievementCtx) {
  const p = getProgress()
  const unlocked = ACHIEVEMENTS.filter((a) => !p.achievements[a.id] && a.check(p, ctx))
  if (!unlocked.length) return
  const now = Date.now()
  setProgress((s) => ({ ...s, achievements: { ...s.achievements, ...Object.fromEntries(unlocked.map((a) => [a.id, now])) } }))
  unlocked.forEach((a, i) => setTimeout(() => emit({ type: 'achievement', id: a.id }), 400 + i * 1800))
  // achievements give a little XP too
  setProgress((s) => addXp(s, 20 * unlocked.length))
}
