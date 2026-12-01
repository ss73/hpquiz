import { useRef, useState } from 'react'
import type { Bank } from '../data/content'
import { SECTIONS, availableSections, secondsPerQuestion } from '../data/content'
import { Bar, TopBar } from '../components/Chrome'
import { ACHIEVEMENTS, levelOf } from '../state/game'
import { dayKey, initialProgress, liveStreak, replaceProgress, setProgress, useProgress, type Progress } from '../state/store'
import { navigate } from '../lib/router'

export function Profile({ bank }: { bank: Bank }) {
  const p = useProgress()
  const lv = levelOf(p.xp)
  const answered = Object.values(p.sections).reduce((a, s) => a + (s?.answered ?? 0), 0)
  const correct = Object.values(p.sections).reduce((a, s) => a + (s?.correct ?? 0), 0)
  const seen = Object.keys(p.q).length
  const unlocked = ACHIEVEMENTS.filter((a) => p.achievements[a.id]).length

  return (
    <div className="screen">
      <TopBar title="Profil" onBack={false} />
      <div className="card profile-head">
        <div className="avatar">{lv.level}</div>
        <div>
          <h2>{p.settings.name || 'Du'}</h2>
          <div className="muted">
            {lv.title} · {p.xp.toLocaleString('sv-SE')} XP
          </div>
          <Bar value={lv.into / lv.span} className="xp" />
        </div>
      </div>
      <div className="grid4">
        <Stat v={liveStreak(p)} l="dagar i rad" ic="🔥" />
        <Stat v={p.streak.best} l="längsta streak" ic="📅" />
        <Stat v={answered} l="svar totalt" ic="✍️" />
        <Stat v={answered ? `${Math.round((correct / answered) * 100)} %` : '–'} l="träffsäkerhet" ic="🎯" />
      </div>
      <p className="muted small center">
        {seen} av {bank.questions.length} frågor sedda · {p.streak.freezes} streakfrys 🧊 sparade
      </p>

      <h2 className="h2">Aktivitet</h2>
      <div className="card">
        <Heatmap p={p} />
      </div>

      <h2 className="h2">Provresultat över tid</h2>
      <div className="card">
        <ScoreTrend p={p} bank={bank} />
      </div>

      <h2 className="h2">Delprov</h2>
      <div className="card list">
        {SECTIONS.filter((s) => availableSections.includes(s.id)).map((s) => {
          const st = p.sections[s.id]
          const acc = st?.answered ? st.correct / st.answered : 0
          const avg = st?.timed ? st.timeMs / st.timed / 1000 : 0
          const rec = secondsPerQuestion(s.id)
          return (
            <div key={s.id} className="row">
              <span className="row-ic">{s.emoji}</span>
              <span className="row-main">
                <b>
                  {s.id} <span className="muted">{st?.answered ? `${Math.round(acc * 100)} % rätt` : 'ej övat'}</span>
                </b>
                <Bar value={acc} className={!st?.answered ? '' : acc >= 0.7 ? 'good' : acc < 0.4 ? 'weak' : ''} />
                {st?.answered ? (
                  <small className="muted">
                    {st.answered} svar
                    {st.timed ? ` · ${Math.round(avg)} s/fråga ${avg > rec * 1.2 ? `⚠️ rek. ${rec} s` : `✓ rek. ${rec} s`}` : ''}
                  </small>
                ) : null}
              </span>
            </div>
          )
        })}
      </div>

      <h2 className="h2">
        Utmärkelser <span className="muted">
          {unlocked}/{ACHIEVEMENTS.length}
        </span>
      </h2>
      <div className="badges">
        {ACHIEVEMENTS.map((a) => {
          const at = p.achievements[a.id]
          return (
            <div key={a.id} className={'badge' + (at ? ' on' : '')} title={a.desc}>
              <span className="badge-ic">{at ? a.emoji : '🔒'}</span>
              <b>{a.name}</b>
              <small>{a.desc}</small>
            </div>
          )
        })}
      </div>

      <SettingsCard p={p} />
    </div>
  )
}

function Stat({ v, l, ic }: { v: number | string; l: string; ic: string }) {
  return (
    <div className="stat card">
      <span>{ic}</span>
      <b>{v}</b>
      <small>{l}</small>
    </div>
  )
}

/** Last 16 weeks of XP, one-hue sequential scale. */
function Heatmap({ p }: { p: Progress }) {
  const [tip, setTip] = useState<string | null>(null)
  const weeks = 16
  const today = new Date()
  const start = new Date(today)
  start.setDate(today.getDate() - ((today.getDay() + 6) % 7) - (weeks - 1) * 7) // monday, 16 weeks ago
  const cells: { key: string; xp: number; future: boolean }[] = []
  for (let i = 0; i < weeks * 7; i++) {
    const d = new Date(start)
    d.setDate(start.getDate() + i)
    const key = dayKey(d)
    cells.push({ key, xp: p.days[key]?.xp ?? 0, future: d > today })
  }
  const goal = p.settings.dailyGoal
  const level = (xp: number) => (xp <= 0 ? 0 : xp < goal * 0.34 ? 1 : xp < goal * 0.67 ? 2 : xp < goal ? 3 : 4)
  const active = cells.filter((c) => c.xp > 0).length
  return (
    <div>
      <div className="heatmap" role="img" aria-label={`Aktivitet senaste ${weeks} veckorna: ${active} aktiva dagar`}>
        {cells.map((c) => (
          <button
            key={c.key}
            className={`hm l${c.future ? 'x' : level(c.xp)}`}
            onClick={() => setTip(`${c.key}: ${c.xp} XP`)}
            onMouseEnter={() => setTip(`${c.key}: ${c.xp} XP`)}
            aria-label={`${c.key}: ${c.xp} XP`}
          />
        ))}
      </div>
      <div className="hm-foot">
        <small className="muted">{tip ?? `${active} aktiva dagar · mörkare = närmare dagsmålet (${goal} XP)`}</small>
        <span className="hm-scale" aria-hidden>
          {[0, 1, 2, 3, 4].map((l) => (
            <i key={l} className={`hm l${l}`} />
          ))}
        </span>
      </div>
    </div>
  )
}

/** Normed score per simulated exam (full tests use total; single passes their part score). */
function ScoreTrend({ p, bank }: { p: Progress; bank: Bank }) {
  const [hover, setHover] = useState<number | null>(null)
  const pts = p.exams
    .map((e) => ({ e, v: e.total ?? e.kvantScore ?? e.verbalScore }))
    .filter((x): x is { e: (typeof p.exams)[number]; v: number } => x.v != null)
  if (pts.length < 1) return <p className="muted small">Gör ett simulerat prov eller pass så visas dina normerade poäng här.</p>
  const W = 320,
    H = 150,
    L = 28,
    R = 10,
    T = 10,
    B = 22
  const x = (i: number) => (pts.length === 1 ? (L + W - R) / 2 : L + (i * (W - L - R)) / (pts.length - 1))
  const y = (v: number) => T + (1 - v / 2) * (H - T - B)
  const path = pts.map((pt, i) => `${i ? 'L' : 'M'}${x(i)},${y(pt.v)}`).join(' ')
  const h = hover != null ? pts[hover] : null
  return (
    <div className="trend">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Normerad poäng per simulerat prov" onMouseLeave={() => setHover(null)}>
        {[0, 0.5, 1, 1.5, 2].map((g) => (
          <g key={g}>
            <line x1={L} x2={W - R} y1={y(g)} y2={y(g)} className="grid" />
            <text x={L - 6} y={y(g) + 3} className="axis" textAnchor="end">
              {g.toFixed(1).replace('.', ',')}
            </text>
          </g>
        ))}
        <path d={path} className="line" fill="none" />
        {pts.map((pt, i) => (
          <g key={pt.e.id}>
            <circle cx={x(i)} cy={y(pt.v)} r={hover === i ? 6 : 4.5} className="dotm" />
            <rect
              x={x(i) - 14}
              y={T}
              width={28}
              height={H - T - B}
              fill="transparent"
              onMouseEnter={() => setHover(i)}
              onClick={() => setHover(i)}
            />
          </g>
        ))}
        {h && hover != null && <line x1={x(hover)} x2={x(hover)} y1={T} y2={H - B} className="cross" />}
      </svg>
      <div className="trend-tip">
        {h ? (
          <button className="linkish" onClick={() => navigate(`/exam/result?id=${h.e.id}`)}>
            <b>{h.v.toFixed(2).replace('.', ',')}</b> · {bank.tests.find((t) => t.id === h.e.testId)?.label} ·{' '}
            {h.e.passes.length === 4 ? 'hela provet' : `pass ${h.e.passes.join(',')}`} ›
          </button>
        ) : (
          <small className="muted">Tryck på en punkt för detaljer</small>
        )}
      </div>
    </div>
  )
}

function SettingsCard({ p }: { p: Progress }) {
  const file = useRef<HTMLInputElement>(null)
  const set = (patch: Partial<Progress['settings']>) => setProgress((s) => ({ ...s, settings: { ...s.settings, ...patch } }))
  const exportData = () => {
    const blob = new Blob([JSON.stringify(p)], { type: 'application/json' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `hpquiz-backup-${dayKey()}.json`
    a.click()
    URL.revokeObjectURL(a.href)
  }
  const importData = async (f: File) => {
    try {
      const data = JSON.parse(await f.text())
      if (data?.version !== 1) throw new Error('fel format')
      if (confirm('Ersätta all nuvarande progress med säkerhetskopian?')) replaceProgress(data)
    } catch {
      alert('Kunde inte läsa filen.')
    }
  }
  return (
    <>
      <h2 className="h2">Inställningar</h2>
      <div className="card list">
        <label className="row">
          <span className="row-main">
            <b>Namn</b>
          </span>
          <input className="input" value={p.settings.name} placeholder="Valfritt" onChange={(e) => set({ name: e.target.value })} />
        </label>
        <label className="row">
          <span className="row-main">
            <b>Dagsmål</b>
            <small className="muted">XP per dag</small>
          </span>
          <select value={p.settings.dailyGoal} onChange={(e) => set({ dailyGoal: Number(e.target.value) })}>
            {[50, 100, 200, 300, 500].map((n) => (
              <option key={n} value={n}>
                {n} XP {n === 50 ? '(lugnt)' : n === 100 ? '(normalt)' : n === 200 ? '(seriöst)' : n === 300 ? '(intensivt)' : '(galet)'}
              </option>
            ))}
          </select>
        </label>
        <label className="row">
          <span className="row-main">
            <b>Tema</b>
          </span>
          <select value={p.settings.theme} onChange={(e) => set({ theme: e.target.value as Progress['settings']['theme'] })}>
            <option value="auto">Följ systemet</option>
            <option value="light">Ljust</option>
            <option value="dark">Mörkt</option>
          </select>
        </label>
        <label className="row switch-row">
          <span className="row-main">
            <b>Ljud</b>
          </span>
          <input type="checkbox" className="switch" checked={p.settings.sound} onChange={(e) => set({ sound: e.target.checked })} />
        </label>
        <label className="row switch-row">
          <span className="row-main">
            <b>Vibration</b>
          </span>
          <input type="checkbox" className="switch" checked={p.settings.haptics} onChange={(e) => set({ haptics: e.target.checked })} />
        </label>
      </div>
      <h2 className="h2">Data</h2>
      <div className="card list">
        <p className="muted small pad">All progress sparas bara i den här webbläsaren. Exportera en säkerhetskopia för att flytta den till en annan enhet.</p>
        <div className="btn-row">
          <button className="btn" onClick={exportData}>
            ⬇️ Exportera
          </button>
          <button className="btn" onClick={() => file.current?.click()}>
            ⬆️ Importera
          </button>
          <input ref={file} type="file" accept="application/json" hidden onChange={(e) => e.target.files?.[0] && importData(e.target.files[0])} />
        </div>
        <button
          className="btn ghost danger-text"
          onClick={() => confirm('Radera ALL progress? Det går inte att ångra.') && replaceProgress(initialProgress())}
        >
          Nollställ allt
        </button>
      </div>
    </>
  )
}
