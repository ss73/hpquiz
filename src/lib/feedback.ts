// Sound effects (synthesised with WebAudio, no asset files) and haptics.
import { getProgress } from '../state/store'

let ctx: AudioContext | null = null

function tone(freqs: number[], dur = 0.09, type: OscillatorType = 'sine', gain = 0.06) {
  if (!getProgress().settings.sound) return
  try {
    ctx ??= new AudioContext()
    const t0 = ctx.currentTime
    freqs.forEach((f, i) => {
      const o = ctx!.createOscillator()
      const g = ctx!.createGain()
      o.type = type
      o.frequency.value = f
      const start = t0 + i * dur
      g.gain.setValueAtTime(0, start)
      g.gain.linearRampToValueAtTime(gain, start + 0.01)
      g.gain.exponentialRampToValueAtTime(0.0001, start + dur * 1.6)
      o.connect(g).connect(ctx!.destination)
      o.start(start)
      o.stop(start + dur * 1.8)
    })
  } catch {
    /* audio unavailable */
  }
}

// iOS Safari has no Vibration API. Since iOS 18, toggling a native switch
// (<input type="checkbox" switch>) gives a haptic tick, also when clicked from script
// inside a user gesture, so that's used as the fallback: one tick per pulse.
function iosTick() {
  const label = document.createElement('label')
  label.ariaHidden = 'true'
  label.style.display = 'none'
  const input = document.createElement('input')
  input.type = 'checkbox'
  input.setAttribute('switch', '')
  label.appendChild(input)
  document.body.appendChild(label)
  label.click()
  label.remove()
}

function vibrate(pattern: number | number[]) {
  if (!getProgress().settings.haptics) return
  try {
    if (typeof navigator.vibrate === 'function') {
      navigator.vibrate(pattern)
      return
    }
    // pulses are the odd entries of [on, off, on, …]; tick at each pulse start
    const steps = Array.isArray(pattern) ? pattern : [pattern]
    let t = 0
    steps.forEach((ms, i) => {
      if (i % 2 === 0) {
        if (t === 0) iosTick()
        else setTimeout(iosTick, t)
      }
      t += ms
    })
  } catch {
    /* unsupported */
  }
}

export const sfx = {
  correct(combo = 1) {
    const base = 520 + Math.min(combo, 10) * 30
    tone([base, base * 1.25], 0.08, 'triangle')
    vibrate(15)
  },
  wrong() {
    tone([220, 180], 0.11, 'sawtooth', 0.035)
    vibrate([30, 40, 30])
  },
  tap() {
    tone([660], 0.03, 'sine', 0.025)
    vibrate(5)
  },
  levelUp() {
    tone([523, 659, 784, 1047], 0.11, 'triangle', 0.07)
    vibrate([20, 30, 20, 30, 60])
  },
  achievement() {
    tone([784, 988, 1175], 0.1, 'triangle', 0.06)
    vibrate([15, 25, 40])
  },
  tick() {
    tone([880], 0.03, 'square', 0.02)
  },
}
