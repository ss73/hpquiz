import { useEffect, useMemo, useRef, useState } from 'react'
import type { Bank, WordItem } from '../data/content'
import { TopBar } from '../components/Chrome'
import { Confetti } from '../components/Confetti'
import { recordWordGame } from '../state/game'
import { useProgress } from '../state/store'
import { navigate } from '../lib/router'
import { shuffle } from '../lib/select'
import { sfx } from '../lib/feedback'

const DURATION = 60
const PENALTY = 3

export function WordGame({ bank }: { bank: Bank }) {
  const p = useProgress()
  const [phase, setPhase] = useState<'intro' | 'play' | 'done'>('intro')
  const [deck, setDeck] = useState<WordItem[]>([])
  const [i, setI] = useState(0)
  const [score, setScore] = useState(0)
  const [combo, setCombo] = useState(0)
  const [endAt, setEndAt] = useState(0)
  const [now, setNow] = useState(Date.now())
  const [flash, setFlash] = useState<{ idx: number; ok: boolean } | null>(null)
  const [log, setLog] = useState<{ item: WordItem; picked: number; correct: boolean }[]>([])
  const prevBest = useRef(p.wordBest)

  // words you got wrong before come first, then unseen, then the rest
  const ordered = useMemo(() => {
    const w = p.words
    const rank = (x: WordItem) => {
      const s = w[x.id]
      if (!s) return 1
      if (s.correct < s.seen) return 0
      return 2
    }
    return () => shuffle(bank.words).sort((a, b) => rank(a) - rank(b))
  }, [bank, p.words])

  const start = () => {
    prevBest.current = p.wordBest
    setDeck(ordered())
    setI(0)
    setScore(0)
    setCombo(0)
    setLog([])
    setEndAt(Date.now() + DURATION * 1000)
    setPhase('play')
  }

  useEffect(() => {
    if (phase !== 'play') return
    const t = setInterval(() => setNow(Date.now()), 100)
    return () => clearInterval(t)
  }, [phase])

  const left = Math.max(0, endAt - now)
  useEffect(() => {
    if (phase === 'play' && left <= 0) {
      setPhase('done')
      recordWordGame(
        log.map((l) => ({ id: l.item.id, correct: l.correct })),
        score,
      )
    }
  }, [left, phase, log, score])

  const item = deck[i % Math.max(1, deck.length)]
  const pick = (idx: number) => {
    if (!item || flash) return
    const ok = idx === item.answer
    setFlash({ idx, ok })
    setLog((l) => [...l, { item, picked: idx, correct: ok }])
    if (ok) {
      const c = combo + 1
      setCombo(c)
      setScore((s) => s + (c >= 5 ? 2 : 1))
      sfx.correct(c)
    } else {
      setCombo(0)
      setEndAt((e) => e - PENALTY * 1000)
      sfx.wrong()
    }
    setTimeout(
      () => {
        setFlash(null)
        setI((x) => x + 1)
      },
      ok ? 250 : 900,
    )
  }

  if (phase === 'intro') {
    return (
      <div className="screen">
        <TopBar title="Ordkamp" />
        <div className="card center-card">
          <div className="big-emoji">🗯️</div>
          <h2>Ordkamp</h2>
          <p>
            Välj rätt synonym så snabbt du kan. <b>{DURATION} sekunder</b>. Fel svar kostar {PENALTY} sekunder. Fem rätt i rad ger
            dubbla poäng!
          </p>
          <p className="muted">
            {bank.words.length} ord från tidigare ORD-delprov. Ord du missat kommer tillbaka oftare.
          </p>
          <p>
            Ditt rekord: <b>{p.wordBest}</b>
          </p>
          <button className="btn primary big" onClick={start}>
            Starta
          </button>
        </div>
      </div>
    )
  }

  if (phase === 'done') {
    const missed = log.filter((l) => !l.correct)
    const record = score > prevBest.current
    return (
      <div className="screen">
        <Confetti fire={record ? 1 : 0} />
        <TopBar title="Ordkamp" onBack={() => navigate('/', undefined, true)} />
        <div className="card center-card">
          <div className="big-emoji">{record ? '🏆' : '⏰'}</div>
          <h2>{record ? 'Nytt rekord!' : 'Tiden är ute!'}</h2>
          <div className="score-big">{score}</div>
          <p className="muted">
            {log.filter((l) => l.correct).length} rätt av {log.length} · rekord {Math.max(score, prevBest.current)}
          </p>
          <button className="btn primary big" onClick={start}>
            Kör igen
          </button>
        </div>
        {missed.length > 0 && (
          <>
            <h2 className="h2">Lär dig de här</h2>
            <div className="card list">
              {missed.map((m, k) => (
                <div key={k} className="row">
                  <span className="row-main">
                    <b>{m.item.word}</b>
                    <small>
                      = <b className="ok-text">{m.item.options[m.item.answer]}</b>
                      {m.picked >= 0 && <span className="muted"> (inte {m.item.options[m.picked]})</span>}
                    </small>
                  </span>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    )
  }

  return (
    <div className="screen words">
      <TopBar
        title={<span className="score-chip">{score} p</span>}
        onBack={() => {
          setPhase('intro')
        }}
        right={<span className={'chip' + (left < 10000 ? ' danger' : '')}>⏱ {Math.ceil(left / 1000)}</span>}
      />
      <div className="timer-bar">
        <div style={{ width: `${(left / (DURATION * 1000)) * 100}%` }} />
      </div>
      {combo >= 3 && <div className="combo-banner">🔥 {combo} i rad{combo >= 5 ? ' · dubbla poäng!' : ''}</div>}
      {item && (
        <>
          <div className="word-card" key={i}>
            {item.word}
          </div>
          <div className="word-opts">
            {item.options.map((o, idx) => {
              let cls = 'word-opt'
              if (flash) {
                if (idx === item.answer) cls += ' right'
                else if (idx === flash.idx) cls += ' wrong'
              }
              return (
                <button key={idx} className={cls} onClick={() => pick(idx)}>
                  {o}
                </button>
              )
            })}
          </div>
        </>
      )}
    </div>
  )
}
