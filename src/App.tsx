import { useEffect, useState } from 'react'
import { loadBank, type Bank } from './data/content'
import { BottomNav, Celebrations } from './components/Chrome'
import { useRoute } from './lib/router'
import { useProgress } from './state/store'
import { Home } from './screens/Home'
import { Practice } from './screens/Practice'
import { Session } from './screens/Session'
import { WordGame } from './screens/WordGame'
import { ExamResult, ExamRun, ExamSetup } from './screens/Exam'
import { Profile } from './screens/Profile'

const TAB_PATHS = ['/', '/practice', '/exam', '/profile']

export function App() {
  const [bank, setBank] = useState<Bank | null>(null)
  const [error, setError] = useState<string | null>(null)
  const route = useRoute()
  const theme = useProgress().settings.theme

  useEffect(() => {
    loadBank().then(setBank, (e) => setError(String(e)))
  }, [])

  useEffect(() => {
    if (theme === 'auto') document.documentElement.removeAttribute('data-theme')
    else document.documentElement.setAttribute('data-theme', theme)
  }, [theme])

  if (error) return <div className="boot">Kunde inte ladda frågorna: {error}</div>
  if (!bank) return <div className="boot">Laddar…</div>

  let screen
  switch (route.path) {
    case '/practice':
      screen = <Practice bank={bank} />
      break
    case '/session':
      screen = <Session bank={bank} />
      break
    case '/words':
      screen = <WordGame bank={bank} />
      break
    case '/exam':
      screen = <ExamSetup bank={bank} />
      break
    case '/exam/run':
      screen = <ExamRun bank={bank} />
      break
    case '/exam/result':
      screen = <ExamResult bank={bank} />
      break
    case '/profile':
      screen = <Profile bank={bank} />
      break
    default:
      screen = <Home bank={bank} />
  }
  const tabs = TAB_PATHS.includes(route.path)
  return (
    <div className={'app' + (tabs ? ' with-nav' : '')}>
      <main key={route.key + route.path}>{screen}</main>
      {tabs && <BottomNav />}
      <Celebrations />
    </div>
  )
}
