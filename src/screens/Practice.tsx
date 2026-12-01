import { useState } from 'react'
import type { Bank, Section } from '../data/content'
import { SECTIONS, availableSections } from '../data/content'
import { TopBar } from '../components/Chrome'
import { useProgress } from '../state/store'
import { navigate } from '../lib/router'
import { pickPractice } from '../lib/select'
import type { SessionSpec } from './Session'

export function Practice({ bank }: { bank: Bank }) {
  const p = useProgress()
  const [sections, setSections] = useState<Section[]>(['XYZ', 'KVA'])
  const [count, setCount] = useState(10)
  const [timed, setTimed] = useState(false)
  const [testId, setTestId] = useState<string>('')

  const toggle = (s: Section) => setSections((cur) => (cur.includes(s) ? cur.filter((x) => x !== s) : [...cur, s]))
  const available = bank.questions.filter((q) => sections.includes(q.section) && (!testId || q.testId === testId)).length

  const start = () => {
    const ids = pickPractice(bank, p, sections, count, testId ? [testId] : undefined).map((q) => q.id)
    if (!ids.length) return
    const spec: SessionSpec = {
      kind: 'practice',
      title: sections.length === 1 ? SECTIONS.find((s) => s.id === sections[0])!.name : 'Övning',
      ids,
      timed,
    }
    navigate('/session', spec)
  }

  return (
    <div className="screen">
      <TopBar title="Öva" onBack={false} />
      <h2 className="h2">Välj delprov</h2>
      <div className="presets">
        <button className="pill" onClick={() => setSections((['ORD', 'LÄS', 'MEK'] as Section[]).filter((s) => availableSections.includes(s)))}>
          Hela verbala
        </button>
        <button className="pill" onClick={() => setSections(['XYZ', 'KVA', 'NOG', 'DTK'])}>
          Hela kvantitativa
        </button>
        <button className="pill" onClick={() => setSections([...availableSections])}>
          Allt
        </button>
      </div>
      <div className="seclist">
        {SECTIONS.filter((s) => availableSections.includes(s.id)).map((s) => {
          const on = sections.includes(s.id)
          const st = p.sections[s.id]
          return (
            <button key={s.id} className={'secbtn' + (on ? ' on' : '')} onClick={() => toggle(s.id)} aria-pressed={on}>
              <span className="row-ic">{s.emoji}</span>
              <span className="row-main">
                <b>{s.id}</b>
                <small>{s.name}</small>
              </span>
              <small className="muted">{st?.answered ? `${Math.round((st.correct / st.answered) * 100)} %` : 'ny'}</small>
              <span className="check" aria-hidden>
                {on ? '✓' : ''}
              </span>
            </button>
          )
        })}
      </div>

      <h2 className="h2">Antal frågor</h2>
      <div className="seg wide">
        {[5, 10, 20, 40].map((n) => (
          <button key={n} className={count === n ? 'on' : ''} onClick={() => setCount(n)}>
            {n}
          </button>
        ))}
      </div>

      <h2 className="h2">Inställningar</h2>
      <div className="card list">
        <label className="row switch-row">
          <span className="row-main">
            <b>Tidspress ⏱️</b>
            <small className="muted">Nedräkning per fråga enligt rekommenderad provtid</small>
          </span>
          <input type="checkbox" className="switch" checked={timed} onChange={(e) => setTimed(e.target.checked)} />
        </label>
        <label className="row">
          <span className="row-main">
            <b>Prov</b>
            <small className="muted">Begränsa till ett visst provtillfälle</small>
          </span>
          <select value={testId} onChange={(e) => setTestId(e.target.value)}>
            <option value="">Alla prov</option>
            {bank.tests.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="sticky-cta">
        <button className="btn primary big" disabled={!sections.length || !available} onClick={start}>
          Kör! {sections.length ? `(${Math.min(count, available)} frågor)` : ''}
        </button>
      </div>
    </div>
  )
}
