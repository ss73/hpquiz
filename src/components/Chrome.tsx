import { useEffect, useState, type ReactNode } from 'react'
import { ACHIEVEMENTS, levelOf, onGameEvent, titleFor, type GameEvent } from '../state/game'
import { liveStreak, useProgress } from '../state/store'
import { back, navigate, useRoute } from '../lib/router'
import { sfx } from '../lib/feedback'
import { Confetti } from './Confetti'

export function TopBar({ title, onBack, right }: { title?: ReactNode; onBack?: (() => void) | false; right?: ReactNode }) {
  const p = useProgress()
  const lv = levelOf(p.xp)
  return (
    <header className="topbar">
      {onBack !== false ? (
        <button className="icon-btn" onClick={onBack ?? back} aria-label="Tillbaka">
          ‹
        </button>
      ) : (
        <span className="brand">HP·kul</span>
      )}
      <div className="topbar-title">{title}</div>
      {right ?? (
        <div className="chips">
          <span className="chip streak" title="Dagar i rad">
            🔥 {liveStreak(p)}
          </span>
          <span className="chip lvl" title={`Nivå ${lv.level}: ${lv.title}`}>
            ⭐ {lv.level}
          </span>
        </div>
      )}
    </header>
  )
}

export function Ring({ value, size = 56, stroke = 6, children }: { value: number; size?: number; stroke?: number; children?: ReactNode }) {
  const r = (size - stroke) / 2
  const c = 2 * Math.PI * r
  const v = Math.max(0, Math.min(1, value))
  return (
    <div className="ring" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden>
        <circle cx={size / 2} cy={size / 2} r={r} className="ring-bg" strokeWidth={stroke} fill="none" />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          className="ring-fg"
          strokeWidth={stroke}
          fill="none"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - v)}
          strokeLinecap="round"
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
      </svg>
      <div className="ring-inner">{children}</div>
    </div>
  )
}

export function Bar({ value, className = '' }: { value: number; className?: string }) {
  return (
    <div className={'bar ' + className}>
      <div style={{ width: `${Math.max(0, Math.min(1, value)) * 100}%` }} />
    </div>
  )
}

const NAV = [
  { path: '/', icon: '🏠', label: 'Hem' },
  { path: '/practice', icon: '🎯', label: 'Öva' },
  { path: '/exam', icon: '⏱️', label: 'Prov' },
  { path: '/profile', icon: '🏆', label: 'Profil' },
]

export function BottomNav() {
  const { path } = useRoute()
  return (
    <nav className="bottomnav">
      {NAV.map((n) => (
        <button key={n.path} className={path === n.path ? 'on' : ''} onClick={() => navigate(n.path, undefined, true)}>
          <span className="nav-ic" aria-hidden>
            {n.icon}
          </span>
          <span>{n.label}</span>
        </button>
      ))}
    </nav>
  )
}

/** Listens to game events and shows toasts / level-up celebration. */
export function Celebrations() {
  const [toasts, setToasts] = useState<{ id: number; ev: GameEvent }[]>([])
  const [levelUp, setLevelUp] = useState<{ level: number; title: string } | null>(null)
  const [confetti, setConfetti] = useState(0)
  useEffect(
    () =>
      onGameEvent((ev) => {
        if (ev.type === 'level') {
          setLevelUp({ level: ev.level, title: ev.title })
          setConfetti(Date.now())
          sfx.levelUp()
          return
        }
        if (ev.type === 'achievement') {
          sfx.achievement()
          setConfetti(Date.now())
        }
        if (ev.type === 'streak' && ev.days < 2) return
        const id = Math.random()
        setToasts((t) => [...t, { id, ev }])
        setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 3200)
      }),
    [],
  )
  return (
    <>
      <Confetti fire={confetti} />
      <div className="toasts" aria-live="polite">
        {toasts.map(({ id, ev }) => (
          <div key={id} className={'toast ' + ev.type}>
            {ev.type === 'achievement' && (() => {
              const a = ACHIEVEMENTS.find((x) => x.id === ev.id)!
              return (
                <>
                  <span className="toast-ic">{a.emoji}</span>
                  <span>
                    <b>Utmärkelse upplåst!</b>
                    <br />
                    {a.name}
                  </span>
                </>
              )
            })()}
            {ev.type === 'xp' && (
              <>
                <span className="toast-ic">✨</span>
                <span>
                  <b>+{ev.amount} XP</b> {ev.label}
                </span>
              </>
            )}
            {ev.type === 'goal' && (
              <>
                <span className="toast-ic">🎯</span>
                <span>
                  <b>Dagsmålet klart!</b>
                  <br />
                  Snyggt jobbat idag.
                </span>
              </>
            )}
            {ev.type === 'streak' && (
              <>
                <span className="toast-ic">🔥</span>
                <span>
                  <b>{ev.days} dagar i rad!</b>
                </span>
              </>
            )}
          </div>
        ))}
      </div>
      {levelUp && (
        <div className="modal-bg" onClick={() => setLevelUp(null)}>
          <div className="modal levelup" onClick={(e) => e.stopPropagation()}>
            <div className="big-emoji">⭐</div>
            <h2>Nivå {levelUp.level}!</h2>
            {titleFor(levelUp.level - 1) !== levelUp.title ? (
              <p>
                Ny titel: <b>{levelUp.title}</b> 🎉
              </p>
            ) : (
              <p className="muted">Fortsätt så – nästa titel väntar!</p>
            )}
            <button className="btn primary" onClick={() => setLevelUp(null)}>
              Grymt!
            </button>
          </div>
        </div>
      )}
    </>
  )
}
