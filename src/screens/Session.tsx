import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Bank, Letter, Question } from '../data/content'
import { secondsPerQuestion, sectionInfo } from '../data/content'
import { AnswerButtons, QuestionBlock } from '../components/QuestionView'
import { Bar, Ring, TopBar } from '../components/Chrome'
import { Confetti } from '../components/Confetti'
import { comboMultiplier, recordAnswer, recordSession } from '../state/game'
import { navigate, routeData } from '../lib/router'
import { sfx } from '../lib/feedback'

export interface SessionSpec {
  kind: 'practice' | 'daily' | 'review'
  title: string
  ids: string[]
  timed?: boolean
}

interface Result {
  id: string
  picked: Letter | null
  correct: boolean
  ms: number
  xp: number
}

export function Session({ bank }: { bank: Bank }) {
  const spec = useMemo(() => routeData<SessionSpec>(), [])
  const questions = useMemo(
    () => (spec?.ids ?? []).map((id) => bank.byId.get(id)).filter((q): q is Question => !!q),
    [bank, spec],
  )
  const [i, setI] = useState(0)
  const [picked, setPicked] = useState<Letter | null>(null)
  const [revealed, setRevealed] = useState(false)
  const [combo, setCombo] = useState(0)
  const [bestCombo, setBestCombo] = useState(0)
  const [results, setResults] = useState<Result[]>([])
  const [floatXp, setFloatXp] = useState<{ n: number; key: number } | null>(null)
  const [shake, setShake] = useState(0)
  const startRef = useRef(Date.now())
  const [now, setNow] = useState(Date.now())

  const q = questions[i]
  const limit = q ? secondsPerQuestion(q.section) * 1000 : 0

  useEffect(() => {
    startRef.current = Date.now()
  }, [i])

  const answer = useCallback(
    (l: Letter | null) => {
      if (!q || revealed) return
      const ms = Date.now() - startRef.current
      const correct = l === q.answer
      const r = recordAnswer(q, correct, ms, combo, spec!.kind)
      setPicked(l)
      setRevealed(true)
      setCombo(r.combo)
      setBestCombo((b) => Math.max(b, r.combo))
      setResults((rs) => [...rs, { id: q.id, picked: l, correct, ms, xp: r.xp }])
      if (correct) {
        sfx.correct(r.combo)
        setFloatXp({ n: r.xp, key: Date.now() })
      } else {
        sfx.wrong()
        setShake(Date.now())
      }
    },
    [q, revealed, combo, spec],
  )

  // timer for tidspress mode
  useEffect(() => {
    if (!spec?.timed || revealed || !q) return
    const t = setInterval(() => setNow(Date.now()), 200)
    return () => clearInterval(t)
  }, [spec, revealed, q])
  const elapsed = now - startRef.current
  useEffect(() => {
    if (spec?.timed && !revealed && q && elapsed > limit) answer(null)
  }, [elapsed, limit, spec, revealed, q, answer])

  const next = useCallback(() => {
    setPicked(null)
    setRevealed(false)
    setI((x) => x + 1)
    setNow(Date.now())
  }, [])

  // keyboard: 1-5 / a-e to answer, enter/space to continue
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!q) return
      if (revealed && (e.key === 'Enter' || e.key === ' ')) {
        e.preventDefault()
        next()
        return
      }
      const k = e.key.toUpperCase()
      const idx = '12345'.indexOf(k) >= 0 ? '12345'.indexOf(k) : 'ABCDE'.indexOf(k)
      if (idx >= 0 && idx < q.options.length) answer(q.options[idx])
    }
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  }, [q, revealed, answer, next])

  const finished = !!spec && i >= questions.length && questions.length > 0
  useEffect(() => {
    if (finished) recordSession(results.filter((r) => r.correct).length, results.length, spec!.kind)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [finished])

  if (!spec || !questions.length) {
    return (
      <div className="screen">
        <TopBar title="Övning" />
        <div className="empty card">
          <p>Den här rundan är inte längre aktiv.</p>
          <button className="btn primary" onClick={() => navigate('/', undefined, true)}>
            Till startsidan
          </button>
        </div>
      </div>
    )
  }

  if (finished) return <Summary bank={bank} spec={spec} results={results} bestCombo={bestCombo} />

  const info = sectionInfo(q.section)
  const mult = comboMultiplier(combo)
  return (
    <div className="screen session">
      <TopBar
        title={spec.title}
        onBack={() => {
          if (results.length === 0 || confirm('Avsluta rundan? Svaren hittills sparas.')) navigate('/', undefined, true)
        }}
        right={
          <span className={'chip combo' + (combo >= 3 ? ' hot' : '')} title="Kombo">
            {combo >= 3 ? `🔥 ×${mult}` : `${i + 1}/${questions.length}`}
          </span>
        }
      />
      <Bar value={(i + (revealed ? 1 : 0)) / questions.length} className="progress" />
      <div className="qmeta">
        <span className="tag">
          {info.emoji} {info.id}
        </span>
        <span className="muted small">
          {bank.tests.find((t) => t.id === q.testId)!.label} · pass {q.pass} · uppg. {q.q}
        </span>
      </div>
      {spec.timed && !revealed && (
        <Bar value={1 - elapsed / limit} className={'timer' + (elapsed > limit * 0.75 ? ' low' : '')} />
      )}
      <div key={shake} className={shake ? 'shake' : ''}>
        <QuestionBlock bank={bank} q={q} selected={picked} reveal={revealed ? q.answer : null} onPick={answer} />
      </div>
      <div className="answer-dock">
        {revealed && (
          <div className={'feedback ' + (picked === q.answer ? 'ok' : 'bad')}>
            {picked === q.answer ? (
              <>
                <b>Rätt!</b> {combo >= 3 && <span>Kombo {combo} 🔥</span>}
              </>
            ) : (
              <>
                <b>{picked ? 'Fel' : 'Tiden tog slut'}</b> – rätt svar är <b>{q.answer}</b>
              </>
            )}
            <span className="muted small"> · {Math.round((results[results.length - 1]?.ms ?? 0) / 1000)} s (rek. {secondsPerQuestion(q.section)} s)</span>
          </div>
        )}
        {floatXp && revealed && (
          <span key={floatXp.key} className="float-xp">
            +{floatXp.n} XP
          </span>
        )}
        <AnswerButtons options={q.options} selected={picked} correct={revealed ? q.answer : null} onPick={answer} disabled={revealed} />
        {revealed && (
          <button className="btn primary big" onClick={next} autoFocus>
            {i + 1 < questions.length ? 'Nästa' : 'Se resultat'}
          </button>
        )}
      </div>
    </div>
  )
}

function Summary({ bank, spec, results, bestCombo }: { bank: Bank; spec: SessionSpec; results: Result[]; bestCombo: number }) {
  const correct = results.filter((r) => r.correct).length
  const xp = results.reduce((a, r) => a + r.xp, 0) + (spec.kind === 'daily' ? 30 : 0) + (results.length >= 10 && correct === results.length ? 25 : 0)
  const acc = correct / results.length
  const wrongIds = results.filter((r) => !r.correct).map((r) => r.id)
  const avg = results.reduce((a, r) => a + r.ms, 0) / results.length / 1000
  const verdict =
    acc === 1 ? 'Felfritt! 🤩' : acc >= 0.8 ? 'Riktigt starkt! 💪' : acc >= 0.6 ? 'Bra jobbat! 👍' : acc >= 0.4 ? 'Det lossnar! 🌱' : 'Varje fel är en lärdom 📚'
  return (
    <div className="screen">
      <Confetti fire={acc >= 0.8 ? 1 : 0} />
      <TopBar title="Resultat" onBack={() => navigate('/', undefined, true)} />
      <div className="card summary">
        <Ring value={acc} size={120} stroke={12}>
          <span className="ring-num big">
            {correct}/{results.length}
          </span>
          <span className="ring-sub">rätt</span>
        </Ring>
        <h2>{verdict}</h2>
        <div className="stats3">
          <div>
            <b>+{xp}</b>
            <small>XP</small>
          </div>
          <div>
            <b>{bestCombo}</b>
            <small>bästa kombo</small>
          </div>
          <div>
            <b>{avg.toFixed(0)} s</b>
            <small>snitt/fråga</small>
          </div>
        </div>
      </div>
      <h2 className="h2">Dina svar</h2>
      <div className="card list">
        {results.map((r, idx) => {
          const q = bank.byId.get(r.id)!
          return (
            <div key={idx} className="row">
              <span className={'dot ' + (r.correct ? 'ok' : 'bad')}>{r.correct ? '✓' : '✗'}</span>
              <span className="row-main">
                <b>
                  {q.section} · uppg. {q.q}
                </b>
                <small className="muted">
                  Ditt svar: {r.picked ?? '–'} · Rätt: {q.answer} · {Math.round(r.ms / 1000)} s
                </small>
              </span>
            </div>
          )
        })}
      </div>
      <div className="sticky-cta col">
        {wrongIds.length > 0 && (
          <button className="btn" onClick={() => navigate('/session', { kind: 'review', title: 'Felen igen', ids: wrongIds } satisfies SessionSpec, true)}>
            Öva på felen igen ({wrongIds.length})
          </button>
        )}
        <button className="btn primary big" onClick={() => navigate('/', undefined, true)}>
          Klar
        </button>
      </div>
    </div>
  )
}
