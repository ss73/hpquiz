import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import './styles.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

// Offline support in production builds (caches the app shell and every image you've viewed).
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(() => {}))
}

// iPhone home-screen splash (see index.html): keep it up for at least 1 s after launch, then fade out.
const splash = document.getElementById('splash')
if (splash && document.documentElement.classList.contains('splash')) {
  setTimeout(
    () => {
      splash.classList.add('out')
      setTimeout(() => document.documentElement.classList.remove('splash'), 400)
    },
    Math.max(0, 1000 - performance.now()),
  )
}
