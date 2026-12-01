import { useEffect, useMemo, useRef, useState } from 'react'
import type { Bank, Letter, Question, Section, Test } from '../data/content'
import { availableSections, normPart, normTotal, passMinutes, sectionInfo, SECTIONS } from '../data/content'
import { AnswerButtons, QuestionBlock } from '../components/QuestionView'
import { Bar, TopBar } from '../components/Chrome'
import { Confetti } from '../components/Confetti'
import { recordAnswer, recordExam } from '../state/game'
import { getProgress, setProgress, useProgress, type ExamRecord, type ExamState } from '../state/store'
import { navigate, useRoute } from '../lib/router'
import { sfx } from '../lib/feedback'

const fmtScore = (n: number | null, d = 1) => (n == null ? '–' : n.toFixed(d).replace('.', ','))
const fmtTime = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

const questionsOf = (bank: Bank, testId: string, pass: number) =>
  bank.questions.filter((q) => q.testId === testId && q.pass === pass).sort((a, b) => a.q - b.q)

// ======================================================================= setup

export function ExamSetup({ bank }: { bank: Bank }) {
  const p = useProgress()
  const [testId, setTestId] = useState(() => {
    const done = new Set(p.exams.map((e) => e.testId))
    return (bank.tests.find((t) => !done.has(t.id)) ?? bank.tests[0]).id
  })
  const test = bank.tests.find((t) => t.id === testId)!
  const best = (id: string) =>
    p.exams.filter((e) => e.testId === id && e.passes.length === 4).reduce<number | null>((b, e) => (e.total != null && (b == null || e.total > b) ? e.total : b), null)

  const start = (passes: number[]) => {
    if (p.activeExam && !confirm('Du har ett pågående prov. Vill du avbryta det och starta ett nytt?')) return
    const st: ExamState = {
      id: `${Date.now()}`,
      testId,
      passes,
      passIndex: 0,
      answers: {},
      flags: [],
      current: 0,
      passStartedAt: Date.now(),
      passElapsedMs: 0,
      breakUntil: null,
      startedAt: Date.now(),
      paused: false,
    }
    setProgress((s) => ({ ...s, activeExam: st }))
    navigate('/exam/run')
  }

  const totalMin = test.passes.reduce((a, ps) => a + passMinutes(ps), 0)
  return (
    <div className="screen">
      <TopBar title="Provsimulering" onBack={false} />
      {p.activeExam && (
        <button className="card cta warn" onClick={() => navigate('/exam/run')}>
          <span className="cta-ic">⏸️</span>
          <span className="cta-text">
            <b>Fortsätt pågående prov</b>
            <small>{bank.tests.find((t) => t.id === p.activeExam!.testId)?.label}</small>
          </span>
          <span className="chev">›</span>
        </button>
      )}
      <div className="card info">
        <p>
          Gör ett riktigt prov under tidspress. Du får inte veta vad som är rätt förrän passet är inlämnat, precis som på riktigt.
          Resultatet räknas om till normerad poäng (0,0–2,0) med det provets egen normeringstabell.
        </p>
        <p className="muted small">
          {availableSections.includes('LÄS')
            ? 'ELF (engelska) publiceras inte, så verbala pass har 30 frågor och 33 minuter.'
            : 'ELF (engelska) publiceras inte och LÄS ingår inte i den här versionen, så verbala pass har bara ORD och MEK (20 frågor, 11 minuter).'}{' '}
          Den verbala poängen skalas upp och blir därför en uppskattning.
        </p>
      </div>
      <h2 className="h2">Välj prov</h2>
      <div className="test-scroll">
        {bank.tests.map((t) => {
          const b = best(t.id)
          const tried = p.exams.some((e) => e.testId === t.id)
          return (
            <button key={t.id} className={'test-chip' + (t.id === testId ? ' on' : '')} onClick={() => setTestId(t.id)}>
              <b>{t.label}</b>
              <small>{b != null ? `Bäst: ${fmtScore(b, 2)}` : tried ? 'Påbörjat' : 'Ej gjort'}</small>
            </button>
          )
        })}
      </div>
      <button className="card cta primary-cta" onClick={() => start(test.passes.map((x) => x.n))}>
        <span className="cta-ic">🎓</span>
        <span className="cta-text">
          <b>Hela provet</b>
          <small>
            4 pass · {Math.floor(totalMin / 60)} h {totalMin % 60} min · ger normerad totalpoäng
          </small>
        </span>
        <span className="chev">›</span>
      </button>
      <h2 className="h2">Eller ett enskilt pass</h2>
      <div className="card list">
        {test.passes.map((ps) => {
          const done = p.exams.filter((e) => e.testId === testId && e.passes.length === 1 && e.passes[0] === ps.n)
          const last = done[done.length - 1]
          return (
            <button key={ps.n} className="row" onClick={() => start([ps.n])}>
              <span className="row-ic">{ps.kind === 'verbal' ? '📖' : '📐'}</span>
              <span className="row-main">
                <b>
                  Provpass {ps.n} · {ps.kind === 'verbal' ? 'Verbal' : 'Kvantitativ'}
                </b>
                <small className="muted">
                  {ps.questions.length} frågor · {passMinutes(ps)} min
                  {last ? ` · senast ${ps.kind === 'verbal' ? last.verbalRaw : last.kvantRaw}/${ps.questions.length}` : ''}
                </small>
              </span>
              <span className="chev">›</span>
            </button>
          )
        })}
      </div>
      {p.exams.length > 0 && (
        <>
          <h2 className="h2">Tidigare resultat</h2>
          <div className="card list">
            {[...p.exams].reverse().slice(0, 10).map((e) => (
              <button key={e.id} className="row" onClick={() => navigate(`/exam/result?id=${e.id}`)}>
                <span className="row-main">
                  <b>{bank.tests.find((t) => t.id === e.testId)?.label ?? e.testId}</b>
                  <small className="muted">
                    {e.passes.length === 4 ? 'Hela provet' : `Pass ${e.passes.join(', ')}`} · {new Date(e.finishedAt).toLocaleDateString('sv-SE')}
                  </small>
                </span>
                <span className="score-pill">{fmtScore(e.total ?? e.verbalScore ?? e.kvantScore, e.total != null ? 2 : 1)}</span>
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  )
}

// ======================================================================= run

export function ExamRun({ bank }: { bank: Bank }) {
  const p = useProgress()
  const ex = p.activeExam
  const [sheet, setSheet] = useState(false)
  const [between, setBetween] = useState(false)
  const lastTick = useRef(Date.now())

  const test = ex ? bank.tests.find((t) => t.id === ex.testId) : undefined
  const passNo = ex ? ex.passes[ex.passIndex] : 0
  const pass = test?.passes.find((x) => x.n === passNo)
  const qs = useMemo(() => (ex ? questionsOf(bank, ex.testId, passNo) : []), [bank, ex, passNo])
  const limitMs = pass ? passMinutes(pass) * 60000 : 0
  const running = !!ex && !ex.paused && !between

  // tick: accumulate elapsed time into the persisted state (pauses automatically when you leave)
  useEffect(() => {
    if (!running) return
    lastTick.current = Date.now()
    const t = setInterval(() => {
      const now = Date.now()
      const d = Math.min(5000, now - lastTick.current)
      lastTick.current = now
      setProgress((s) => (s.activeExam ? { ...s, activeExam: { ...s.activeExam, passElapsedMs: s.activeExam.passElapsedMs + d } } : s))
    }, 1000)
    const onHide = () => document.hidden && setProgress((s) => (s.activeExam ? { ...s, activeExam: { ...s.activeExam, paused: true } } : s))
    document.addEventListener('visibilitychange', onHide)
    return () => {
      clearInterval(t)
      document.removeEventListener('visibilitychange', onHide)
    }
  }, [running])

  const left = ex ? limitMs - ex.passElapsedMs : 0
  const warned = useRef(false)
  useEffect(() => {
    if (!ex || !running) return
    if (left <= 5 * 60000 && !warned.current) {
      warned.current = true
      sfx.tick()
    }
    if (left <= 0) submitPass(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [left, running])

  if (!ex || !test || !pass) {
    return (
      <div className="screen">
        <TopBar title="Prov" />
        <div className="empty card">
          <p>Inget pågående prov.</p>
          <button className="btn primary" onClick={() => navigate('/exam', undefined, true)}>
            Välj prov
          </button>
        </div>
      </div>
    )
  }

  const update = (fn: (e: ExamState) => ExamState) => setProgress((s) => (s.activeExam ? { ...s, activeExam: fn(s.activeExam) } : s))
  const q = qs[Math.min(ex.current, qs.length - 1)]
  const answered = qs.filter((x) => ex.answers[x.id]).length
  const flagged = ex.flags.includes(q.id)

  function submitPass(timeUp = false) {
    const cur = getProgress().activeExam!
    if (!timeUp) {
      const missing = qs.filter((x) => !cur.answers[x.id]).length
      if (missing && !confirm(`${missing} frågor är obesvarade. Gissa hellre – fel svar ger inga minuspoäng. Lämna in ändå?`)) return
    }
    if (cur.passIndex + 1 < cur.passes.length) {
      update((e) => ({ ...e, passIndex: e.passIndex + 1, current: 0, passElapsedMs: 0, flags: [] }))
      warned.current = false
      setSheet(false)
      setBetween(true)
    } else {
      finishExam(bank, cur)
    }
  }

  if (between) {
    const nextPass = test.passes.find((x) => x.n === ex.passes[ex.passIndex])!
    return (
      <div className="screen">
        <TopBar title="Paus" onBack={() => navigate('/', undefined, true)} />
        <div className="card center-card">
          <div className="big-emoji">☕</div>
          <h2>Pass inlämnat!</h2>
          <p>
            Ta en paus, sträck på dig och drick lite vatten. Nästa: <b>provpass {nextPass.n}</b> ({nextPass.kind === 'verbal' ? 'verbal' : 'kvantitativ'}{' '}
            del, {passMinutes(nextPass)} min).
          </p>
          <p className="muted">
            Pass {ex.passIndex + 1} av {ex.passes.length}
          </p>
          <button className="btn primary big" onClick={() => setBetween(false)}>
            Starta nästa pass
          </button>
        </div>
      </div>
    )
  }

  if (ex.paused) {
    return (
      <div className="screen">
        <TopBar title="Pausat" onBack={() => navigate('/', undefined, true)} />
        <div className="card center-card">
          <div className="big-emoji">⏸️</div>
          <h2>Provet är pausat</h2>
          <p>
            Provpass {passNo} · {fmtTime(left)} kvar · {answered}/{qs.length} besvarade
          </p>
          <button className="btn primary big" onClick={() => update((e) => ({ ...e, paused: false }))}>
            Fortsätt
          </button>
          <button
            className="btn ghost"
            onClick={() => {
              if (confirm('Avbryta provet? Inget resultat sparas.')) {
                setProgress((s) => ({ ...s, activeExam: null }))
                navigate('/exam', undefined, true)
              }
            }}
          >
            Avbryt provet
          </button>
        </div>
      </div>
    )
  }

  const info = sectionInfo(q.section)
  return (
    <div className="screen session exam">
      <TopBar
        title={
          <span className={'exam-clock' + (left < 5 * 60000 ? ' low' : '')} aria-live="off">
            ⏱ {fmtTime(left)}
          </span>
        }
        onBack={() => update((e) => ({ ...e, paused: true }))}
        right={
          <button className="chip" onClick={() => setSheet(true)}>
            {answered}/{qs.length} ▦
          </button>
        }
      />
      <Bar value={answered / qs.length} className="progress exam-progress" />
      <Bar value={left / limitMs} className={'timer thin exam-timer' + (left < 5 * 60000 ? ' low' : '')} />
      <div className="qmeta">
        <span className="tag">
          {info.emoji} {info.id}
        </span>
        <span className="muted small">
          Pass {passNo} ({ex.passIndex + 1}/{ex.passes.length}) · uppgift {q.q}
        </span>
        <button className={'flag-btn' + (flagged ? ' on' : '')} onClick={() => update((e) => ({ ...e, flags: flagged ? e.flags.filter((f) => f !== q.id) : [...e.flags, q.id] }))}>
          {flagged ? '🚩 Markerad' : '🏳️ Markera'}
        </button>
      </div>
      <QuestionBlock
        bank={bank}
        q={q}
        selected={ex.answers[q.id] ?? null}
        onPick={(l) => {
          sfx.tap()
          update((e) => ({ ...e, answers: { ...e.answers, [q.id]: l } }))
        }}
      />
      <div className="answer-dock">
        <AnswerButtons
          options={q.options}
          selected={ex.answers[q.id] ?? null}
          onPick={(l) => {
            sfx.tap()
            update((e) => ({ ...e, answers: { ...e.answers, [q.id]: l } }))
          }}
        />
        <div className="exam-nav">
          <button className="btn" disabled={ex.current === 0} onClick={() => update((e) => ({ ...e, current: e.current - 1 }))}>
            ‹ Föreg.
          </button>
          {ex.current + 1 < qs.length ? (
            <button className="btn primary" onClick={() => update((e) => ({ ...e, current: e.current + 1 }))}>
              Nästa ›
            </button>
          ) : (
            <button className="btn primary" onClick={() => setSheet(true)}>
              Granska & lämna in
            </button>
          )}
        </div>
      </div>

      {sheet && (
        <div className="modal-bg" onClick={() => setSheet(false)}>
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-head">
              <b>Svarshäfte · pass {passNo}</b>
              <button className="icon-btn" onClick={() => setSheet(false)} aria-label="Stäng">
                ✕
              </button>
            </div>
            {SECTIONS.filter((s) => qs.some((x) => x.section === s.id)).map((s) => (
              <div key={s.id} className="sheet-sec">
                <small className="muted">
                  {s.id} · rek. {s.minutes} min
                </small>
                <div className="sheet-grid">
                  {qs
                    .filter((x) => x.section === s.id)
                    .map((x) => {
                      const idx = qs.indexOf(x)
                      return (
                        <button
                          key={x.id}
                          className={'cell' + (ex.answers[x.id] ? ' done' : '') + (ex.flags.includes(x.id) ? ' flag' : '') + (idx === ex.current ? ' cur' : '')}
                          onClick={() => {
                            update((e) => ({ ...e, current: idx }))
                            setSheet(false)
                          }}
                        >
                          <span>{x.q}</span>
                          <b>{ex.answers[x.id] ?? ''}</b>
                        </button>
                      )
                    })}
                </div>
              </div>
            ))}
            <div className="sheet-actions">
              <button className="btn" onClick={() => setSheet(false)}>
                Fortsätt provet
              </button>
              <button className="btn primary" onClick={() => submitPass()}>
                Lämna in pass
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function scoreExam(bank: Bank, test: Test, passes: number[], answers: Record<string, Letter>) {
  const bySection: Partial<Record<Section, { correct: number; total: number }>> = {}
  let verbalRaw = 0,
    verbalMax = 0,
    kvantRaw = 0,
    kvantMax = 0
  for (const n of passes) {
    for (const q of questionsOf(bank, test.id, n)) {
      const ok = answers[q.id] === q.answer
      const s = (bySection[q.section] ??= { correct: 0, total: 0 })
      s.total++
      if (ok) s.correct++
      if (q.kind === 'verbal') {
        verbalMax++
        if (ok) verbalRaw++
      } else {
        kvantMax++
        if (ok) kvantRaw++
      }
    }
  }
  // normering tables are for 80 questions per part; scale what we have
  const verbalScore = verbalMax ? normPart(test.norm.verbal, (verbalRaw * 80) / verbalMax) : null
  const kvantScore = kvantMax ? normPart(test.norm.kvant, (kvantRaw * 80) / kvantMax) : null
  const tot = verbalScore != null && kvantScore != null ? normTotal(test, verbalScore, kvantScore) : null
  return {
    bySection,
    verbalRaw: verbalMax ? verbalRaw : null,
    verbalMax,
    kvantRaw: kvantMax ? kvantRaw : null,
    kvantMax,
    verbalScore,
    kvantScore,
    total: tot?.total ?? null,
    betterThan: tot?.betterThan ?? null,
  }
}

function finishExam(bank: Bank, ex: ExamState) {
  const test = bank.tests.find((t) => t.id === ex.testId)!
  const s = scoreExam(bank, test, ex.passes, ex.answers)
  // record every answer for stats + mistake deck
  for (const n of ex.passes)
    for (const q of questionsOf(bank, test.id, n)) recordAnswer(q, ex.answers[q.id] === q.answer, 0, 0, 'exam')
  const rec: ExamRecord = {
    id: ex.id,
    testId: ex.testId,
    passes: ex.passes,
    finishedAt: Date.now(),
    durationMs: Date.now() - ex.startedAt,
    answers: ex.answers,
    ...s,
  }
  const correct = (s.verbalRaw ?? 0) + (s.kvantRaw ?? 0)
  recordExam(rec, correct * 5 + ex.passes.length * 50)
  navigate(`/exam/result?id=${rec.id}`, undefined, true)
}

// ======================================================================= result

export function ExamResult({ bank }: { bank: Bank }) {
  const p = useProgress()
  const { params } = useRoute()
  const rec = p.exams.find((e) => e.id === params.get('id'))
  const [open, setOpen] = useState<Question | null>(null)
  if (!rec) {
    return (
      <div className="screen">
        <TopBar title="Resultat" />
        <div className="empty card">Resultatet hittades inte.</div>
      </div>
    )
  }
  const test = bank.tests.find((t) => t.id === rec.testId)!
  const full = rec.total != null
  const headline = rec.total ?? rec.kvantScore ?? rec.verbalScore
  const mean = full ? test.norm.total.mean : rec.kvantScore != null ? test.norm.kvant.mean : test.norm.verbal.mean
  return (
    <div className="screen">
      <Confetti fire={headline != null && mean != null && headline >= mean ? 1 : 0} />
      <TopBar title="Provresultat" onBack={() => navigate('/exam', undefined, true)} />
      <div className="card summary">
        <small className="muted">
          {test.label} · {full ? 'hela provet' : `pass ${rec.passes.join(', ')}`}
        </small>
        <div className="score-big">{fmtScore(headline, full ? 2 : 1)}</div>
        <div className="muted">{full ? 'normerad totalpoäng' : rec.kvantScore != null ? 'normerad kvantitativ poäng' : 'normerad verbal poäng (uppskattad)'}</div>
        {mean != null && (
          <p>
            Snittet för alla provdeltagare var <b>{fmtScore(mean, 2)}</b>
            {rec.betterThan != null && (
              <>
                {' '}
                – du var bättre än <b>{rec.betterThan >= 99 ? rec.betterThan.toFixed(1).replace('.', ',') : Math.round(rec.betterThan)} %</b>
              </>
            )}
            .
          </p>
        )}
        <div className="stats3">
          {rec.verbalRaw != null && (
            <div>
              <b>{fmtScore(rec.verbalScore)}</b>
              <small>
                Verbal · {rec.verbalRaw}/{rec.verbalMax}
              </small>
            </div>
          )}
          {rec.kvantRaw != null && (
            <div>
              <b>{fmtScore(rec.kvantScore)}</b>
              <small>
                Kvant · {rec.kvantRaw}/{rec.kvantMax}
              </small>
            </div>
          )}
          <div>
            <b>{Math.round(rec.durationMs / 60000)} min</b>
            <small>total tid</small>
          </div>
        </div>
      </div>
      <h2 className="h2">Per delprov</h2>
      <div className="card list">
        {SECTIONS.filter((s) => rec.bySection[s.id]).map((s) => {
          const v = rec.bySection[s.id]!
          return (
            <div key={s.id} className="row">
              <span className="row-ic">{s.emoji}</span>
              <span className="row-main">
                <b>
                  {s.id}{' '}
                  <span className="muted">
                    {v.correct}/{v.total}
                  </span>
                </b>
                <Bar value={v.correct / v.total} className={v.correct / v.total >= 0.7 ? 'good' : v.correct / v.total < 0.4 ? 'weak' : ''} />
              </span>
            </div>
          )
        })}
      </div>
      <h2 className="h2">Gå igenom svaren</h2>
      {rec.passes.map((n) => (
        <div key={n} className="card">
          <small className="muted">Provpass {n}</small>
          <div className="sheet-grid">
            {questionsOf(bank, rec.testId, n).map((q) => {
              const a = rec.answers[q.id]
              return (
                <button key={q.id} className={'cell ' + (a === q.answer ? 'ok' : 'bad')} onClick={() => setOpen(q)}>
                  <span>{q.q}</span>
                  <b>{a ?? '–'}</b>
                </button>
              )
            })}
          </div>
        </div>
      ))}
      <p className="footnote">Felsvarade frågor har lagts i Felbanken så att du kan repetera dem.</p>
      {open && (
        <div className="modal-bg" onClick={() => setOpen(null)}>
          <div className="sheet tall" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-head">
              <b>
                {open.section} · uppgift {open.q}
              </b>
              <button className="icon-btn" onClick={() => setOpen(null)} aria-label="Stäng">
                ✕
              </button>
            </div>
            <QuestionBlock bank={bank} q={open} selected={rec.answers[open.id] ?? null} reveal={open.answer} />
            <p className="muted small">
              Ditt svar: <b>{rec.answers[open.id] ?? '–'}</b> · Rätt svar: <b>{open.answer}</b>
            </p>
            {!open.text && (
              <AnswerButtons options={open.options} selected={rec.answers[open.id] ?? null} correct={open.answer} onPick={() => {}} disabled />
            )}
          </div>
        </div>
      )}
    </div>
  )
}
