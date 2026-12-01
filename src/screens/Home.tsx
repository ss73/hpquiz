import type { Bank } from '../data/content'
import { SECTIONS, availableSections } from '../data/content'
import { Bar, Ring, TopBar } from '../components/Chrome'
import { dueReviews, levelOf } from '../state/game'
import { dayKey, liveStreak, useProgress } from '../state/store'
import { navigate } from '../lib/router'
import { pickDaily, pickPractice, pickReview } from '../lib/select'
import type { SessionSpec } from './Session'

const greeting = () => {
  const h = new Date().getHours()
  return h < 5 ? 'God natt' : h < 10 ? 'God morgon' : h < 17 ? 'Hej' : 'God kväll'
}

export function Home({ bank }: { bank: Bank }) {
  const p = useProgress()
  const lv = levelOf(p.xp)
  const today = p.days[dayKey()] ?? { xp: 0, answered: 0, correct: 0 }
  const goal = p.settings.dailyGoal
  const due = dueReviews(p).length
  const dailyDone = p.daily[dayKey()]
  const streak = liveStreak(p)

  const start = (spec: SessionSpec) => navigate('/session', spec)

  return (
    <div className="screen">
      <TopBar onBack={false} />
      <section className="hero card">
        <div className="hero-top">
          <div>
            <div className="muted">{greeting()}{p.settings.name ? `, ${p.settings.name}` : ''}!</div>
            <h1 className="hero-title">
              Nivå {lv.level} · {lv.title}
            </h1>
          </div>
          <Ring value={today.xp / goal} size={64} stroke={7}>
            <span className="ring-num">{Math.min(999, today.xp)}</span>
            <span className="ring-sub">/{goal}</span>
          </Ring>
        </div>
        <Bar value={lv.into / lv.span} className="xp" />
        <div className="hero-meta">
          <span>
            {lv.into} / {lv.span} XP till nivå {lv.level + 1}
          </span>
          <span>{streak > 0 ? `🔥 ${streak} ${streak === 1 ? 'dag' : 'dagar'} i rad` : 'Starta en streak idag!'}</span>
        </div>
      </section>

      {p.activeExam && (
        <button className="card cta warn" onClick={() => navigate('/exam/run')}>
          <span className="cta-ic">⏸️</span>
          <span className="cta-text">
            <b>Fortsätt provet</b>
            <small>
              Pass {p.activeExam.passIndex + 1} av {p.activeExam.passes.length} pågår
            </small>
          </span>
          <span className="chev">›</span>
        </button>
      )}

      <button
        className={'card cta daily' + (dailyDone ? ' done' : '')}
        onClick={() => !dailyDone && start({ kind: 'daily', title: 'Dagens utmaning', ids: pickDaily(bank, dayKey()).map((q) => q.id) })}
      >
        <span className="cta-ic">☀️</span>
        <span className="cta-text">
          <b>Dagens utmaning</b>
          <small>{dailyDone ? `Klar: ${dailyDone.correct}/${dailyDone.total} rätt. Ny imorgon!` : '10 blandade frågor · +30 XP bonus'}</small>
        </span>
        <span className="chev">{dailyDone ? '✓' : '›'}</span>
      </button>

      <div className="grid2">
        <button
          className="tile"
          onClick={() =>
            start({
              kind: 'practice',
              title: 'Snabbrunda',
              ids: pickPractice(bank, p, ['ORD', 'MEK', 'XYZ', 'KVA', 'NOG'], 10).map((q) => q.id),
            })
          }
        >
          <span className="tile-ic">⚡</span>
          <b>Snabbrunda</b>
          <small>10 frågor, blandat</small>
        </button>
        <button
          className="tile"
          disabled={!due}
          onClick={() => start({ kind: 'review', title: 'Felbanken', ids: pickReview(bank, p).map((q) => q.id) })}
        >
          <span className="tile-ic">♻️</span>
          <b>Felbanken</b>
          <small>{due ? `${due} att repetera` : 'Inget att repetera'}</small>
        </button>
        <button className="tile" onClick={() => navigate('/words')}>
          <span className="tile-ic">🗯️</span>
          <b>Ordkamp</b>
          <small>60 sek · rekord {p.wordBest}</small>
        </button>
        <button className="tile" onClick={() => navigate('/exam')}>
          <span className="tile-ic">⏱️</span>
          <b>Simulera prov</b>
          <small>Riktig tidspress</small>
        </button>
      </div>

      <h2 className="h2">Delprov</h2>
      <div className="list card">
        {SECTIONS.filter((s) => availableSections.includes(s.id)).map((s) => {
          const st = p.sections[s.id]
          const acc = st && st.answered ? st.correct / st.answered : 0
          const total = bank.questions.filter((q) => q.section === s.id).length
          const seen = bank.questions.filter((q) => q.section === s.id && p.q[q.id]).length
          const stars = !st || st.answered < 10 ? 0 : acc >= 0.85 ? 3 : acc >= 0.7 ? 2 : acc >= 0.5 ? 1 : 0
          return (
            <button
              key={s.id}
              className="row"
              onClick={() =>
                start({ kind: 'practice', title: s.name, ids: pickPractice(bank, p, [s.id], 10).map((q) => q.id) })
              }
            >
              <span className="row-ic">{s.emoji}</span>
              <span className="row-main">
                <b>
                  {s.id} <span className="muted">· {s.name}</span>
                </b>
                <Bar value={seen / total} className="thin" />
                <small className="muted">
                  {seen}/{total} sedda{st?.answered ? ` · ${Math.round(acc * 100)} % rätt` : ''}
                </small>
              </span>
              <span className="stars" aria-label={`${stars} av 3 stjärnor`}>
                {'★'.repeat(stars)}
                <span className="muted">{'★'.repeat(3 - stars)}</span>
              </span>
            </button>
          )
        })}
      </div>
      <p className="footnote">
        Frågorna kommer från tidigare högskoleprov publicerade av UHR på studera.nu. ELF (engelska) publiceras inte och ingår därför inte.
        {!availableSections.includes('LÄS') && ' Läsförståelse (LÄS) ingår inte i den här versionen eftersom lästexterna är upphovsrättsskyddade.'}
      </p>
    </div>
  )
}
