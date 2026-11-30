// Persistent progress store (localStorage). Small hand-rolled store so there is no backend
// and no state library: components subscribe via useProgress().
import { useSyncExternalStore } from 'react'
import type { Letter, Section } from '../data/content'

export interface QStat {
  seen: number
  correct: number
  last: number
  lastCorrect: boolean
  /** Leitner box 0..5 for the mistake deck; -1 = never missed */
  box: number
  due: number
}

export interface DayStat {
  xp: number
  answered: number
  correct: number
}

export interface ExamRecord {
  id: string
  testId: string
  passes: number[]
  finishedAt: number
  durationMs: number
  bySection: Partial<Record<Section, { correct: number; total: number }>>
  verbalRaw: number | null // correct out of published verbal questions
  verbalMax: number
  kvantRaw: number | null
  kvantMax: number
  verbalScore: number | null
  kvantScore: number | null
  total: number | null
  betterThan: number | null
  answers: Record<string, Letter>
}

export interface ExamState {
  id: string
  testId: string
  passes: number[] // in order to be taken
  passIndex: number
  answers: Record<string, Letter> // qid -> letter
  flags: string[]
  current: number // question index within the current pass
  passStartedAt: number
  passElapsedMs: number // time used before the current resume
  breakUntil: number | null
  startedAt: number
  paused: boolean
}

export interface Settings {
  dailyGoal: number
  sound: boolean
  haptics: boolean
  theme: 'auto' | 'light' | 'dark'
  name: string
}

export interface Progress {
  version: 1
  xp: number
  q: Record<string, QStat>
  /** timeMs/timed only count practice answers (exam answers aren't individually timed) */
  sections: Partial<Record<Section, { answered: number; correct: number; timeMs: number; timed?: number }>>
  days: Record<string, DayStat>
  streak: { current: number; best: number; lastDay: string | null; freezes: number }
  achievements: Record<string, number>
  exams: ExamRecord[]
  activeExam: ExamState | null
  words: Record<string, { seen: number; correct: number }>
  wordBest: number
  bestCombo: number
  reviews: number
  daily: Record<string, { correct: number; total: number }>
  goalDays: number
  settings: Settings
}

const KEY = 'hpquiz.progress.v1'

export const initialProgress = (): Progress => ({
  version: 1,
  xp: 0,
  q: {},
  sections: {},
  days: {},
  streak: { current: 0, best: 0, lastDay: null, freezes: 1 },
  achievements: {},
  exams: [],
  activeExam: null,
  words: {},
  wordBest: 0,
  bestCombo: 0,
  reviews: 0,
  daily: {},
  goalDays: 0,
  settings: { dailyGoal: 100, sound: true, haptics: true, theme: 'auto', name: '' },
})

function load(): Progress {
  try {
    const raw = localStorage.getItem(KEY)
    if (raw) {
      const p = JSON.parse(raw)
      if (p && p.version === 1) {
        const base = initialProgress()
        return { ...base, ...p, settings: { ...base.settings, ...p.settings }, streak: { ...base.streak, ...p.streak } }
      }
    }
  } catch {
    /* corrupted or blocked storage: start fresh */
  }
  return initialProgress()
}

let state: Progress = load()
const listeners = new Set<() => void>()
let saveTimer: number | undefined

function persist() {
  window.clearTimeout(saveTimer)
  saveTimer = window.setTimeout(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify(state))
    } catch {
      /* storage full or blocked */
    }
  }, 150)
}
window.addEventListener('pagehide', () => {
  try {
    localStorage.setItem(KEY, JSON.stringify(state))
  } catch {
    /* ignore */
  }
})

export function getProgress() {
  return state
}

export function setProgress(fn: (p: Progress) => Progress) {
  state = fn(state)
  persist()
  listeners.forEach((l) => l())
}

export function replaceProgress(p: Progress) {
  setProgress(() => ({ ...initialProgress(), ...p }))
}

export function useProgress(): Progress {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    () => state,
  )
}

// ---------------------------------------------------------------- dates

export const dayKey = (d = new Date()) => {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

export const daysBetween = (a: string, b: string) =>
  Math.round((new Date(b + 'T12:00:00').getTime() - new Date(a + 'T12:00:00').getTime()) / 86400000)

/** Streak as displayed: 0 if the user missed more days than freezes can cover. */
export function liveStreak(p: Progress) {
  if (!p.streak.lastDay) return 0
  const gap = daysBetween(p.streak.lastDay, dayKey())
  if (gap <= 1) return p.streak.current
  if (gap - 1 <= p.streak.freezes) return p.streak.current
  return 0
}
