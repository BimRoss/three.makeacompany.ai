import { Player } from './player'

// Touch look feels sluggish at desktop sensitivity; boost it ~2x.
const LOOK_SCALE = 1.8
const JOYSTICK_DEADZONE = 0.14

export function isTouchDevice(): boolean {
  return 'ontouchstart' in window || navigator.maxTouchPoints > 0
}

interface TouchUI {
  root: HTMLDivElement
  joystick: HTMLDivElement
  knob: HTMLDivElement
  jump: HTMLDivElement
  run: HTMLDivElement
  fly: HTMLDivElement
  down: HTMLDivElement
}

function buildUI(): TouchUI {
  const root = document.createElement('div')
  root.id = 'touch-controls'
  root.innerHTML = `
    <div id="touch-joystick"><div id="touch-knob"></div></div>
    <div id="touch-jump">JUMP</div>
    <div id="touch-run">RUN</div>
    <div id="touch-fly">FLY</div>
    <div id="touch-down">DOWN</div>
  `
  document.body.appendChild(root)

  const style = document.createElement('style')
  style.textContent = `
    #touch-controls { position: fixed; inset: 0; pointer-events: none; z-index: 50; touch-action: none; user-select: none; -webkit-user-select: none; }
    #touch-joystick {
      position: absolute; left: 24px; bottom: 24px; width: 140px; height: 140px;
      border: 2px solid rgba(0,0,0,0.55); border-radius: 50%;
      background: rgba(255,255,255,0.35); pointer-events: auto;
    }
    #touch-knob {
      position: absolute; left: 50%; top: 50%; width: 60px; height: 60px;
      margin-left: -30px; margin-top: -30px; border-radius: 50%;
      background: rgba(0,0,0,0.7); transition: background 0.1s;
    }
    #touch-jump, #touch-run, #touch-fly, #touch-down {
      position: absolute; width: 76px; height: 76px;
      border-radius: 50%; border: 2px solid rgba(0,0,0,0.55);
      background: rgba(255,255,255,0.55); pointer-events: auto;
      display: flex; align-items: center; justify-content: center;
      font-family: ui-monospace, Menlo, monospace; font-size: 13px; font-weight: bold;
      color: #111; user-select: none;
    }
    #touch-jump { right: 28px; bottom: 28px; }
    #touch-run  { right: 28px; bottom: 118px; }
    #touch-fly  { right: 118px; bottom: 28px; }
    #touch-down { right: 118px; bottom: 118px; }
    #touch-jump:active, #touch-run:active, #touch-fly:active, #touch-down:active { background: #FFD23F; }
    #touch-fly.on { background: #2EC4F1; color: #fff; }
    /* Hide pointer-lock overlay's cursor hint on touch. */
    body.touch #click-to-play .panel { font-size: 13px; }
  `
  document.head.appendChild(style)

  return {
    root,
    joystick: root.querySelector('#touch-joystick') as HTMLDivElement,
    knob: root.querySelector('#touch-knob') as HTMLDivElement,
    jump: root.querySelector('#touch-jump') as HTMLDivElement,
    run: root.querySelector('#touch-run') as HTMLDivElement,
    fly: root.querySelector('#touch-fly') as HTMLDivElement,
    down: root.querySelector('#touch-down') as HTMLDivElement,
  }
}

export interface TouchState {
  active: boolean
  // Synthetic key set the player consumes — same shape as keyboard keys.
  keys: Set<string>
}

export interface TouchControlOpts {
  onFire?: () => void
}

export function installTouchControls(player: Player, canvas: HTMLCanvasElement, overlay: HTMLDivElement, opts: TouchControlOpts = {}): TouchState {
  document.body.classList.add('touch')
  const ui = buildUI()
  const keys = new Set<string>()
  const state: TouchState = { active: false, keys }

  // Joystick.
  let joystickId: number | null = null
  let joystickCenter: { x: number; y: number } | null = null
  const JOY_RADIUS = 60

  const setJoyKeys = (dx: number, dy: number) => {
    const mag = Math.hypot(dx, dy)
    keys.delete('KeyW'); keys.delete('KeyS'); keys.delete('KeyA'); keys.delete('KeyD')
    if (mag < JOYSTICK_DEADZONE) return
    // Forward = up on screen (dy negative).
    if (-dy > Math.abs(dx) * 0.4) keys.add('KeyW')
    if (dy > Math.abs(dx) * 0.4) keys.add('KeyS')
    if (dx > Math.abs(dy) * 0.4) keys.add('KeyD')
    if (-dx > Math.abs(dy) * 0.4) keys.add('KeyA')
  }

  ui.joystick.addEventListener('touchstart', (e) => {
    e.preventDefault()
    const t = e.changedTouches[0]
    joystickId = t.identifier
    const rect = ui.joystick.getBoundingClientRect()
    joystickCenter = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
  }, { passive: false })

  ui.joystick.addEventListener('touchmove', (e) => {
    e.preventDefault()
    if (joystickId === null || !joystickCenter) return
    for (const t of Array.from(e.changedTouches)) {
      if (t.identifier !== joystickId) continue
      const rawDx = t.clientX - joystickCenter.x
      const rawDy = t.clientY - joystickCenter.y
      const mag = Math.hypot(rawDx, rawDy)
      const clamped = Math.min(1, mag / JOY_RADIUS)
      const nx = mag > 0 ? rawDx / mag : 0
      const ny = mag > 0 ? rawDy / mag : 0
      ui.knob.style.transform = `translate(${nx * clamped * 40}px, ${ny * clamped * 40}px)`
      setJoyKeys(nx * clamped, ny * clamped)
    }
  }, { passive: false })

  const endJoystick = (e: TouchEvent) => {
    if (joystickId === null) return
    for (const t of Array.from(e.changedTouches)) {
      if (t.identifier !== joystickId) continue
      joystickId = null
      joystickCenter = null
      ui.knob.style.transform = ''
      keys.delete('KeyW'); keys.delete('KeyS'); keys.delete('KeyA'); keys.delete('KeyD')
    }
  }
  ui.joystick.addEventListener('touchend', endJoystick, { passive: false })
  ui.joystick.addEventListener('touchcancel', endJoystick, { passive: false })

  // Jump button.
  ui.jump.addEventListener('touchstart', (e) => {
    e.preventDefault()
    keys.add('Space')
  }, { passive: false })
  const endJump = (e: TouchEvent) => { e.preventDefault(); keys.delete('Space') }
  ui.jump.addEventListener('touchend', endJump, { passive: false })
  ui.jump.addEventListener('touchcancel', endJump, { passive: false })

  // Run (sticky toggle on tap).
  let running = false
  ui.run.addEventListener('touchstart', (e) => {
    e.preventDefault()
    running = !running
    if (running) {
      keys.add('ShiftLeft')
      ui.run.style.background = '#FFD23F'
    } else {
      keys.delete('ShiftLeft')
      ui.run.style.background = ''
    }
  }, { passive: false })

  // Fly: toggles player.flying. While flying, JUMP doubles as "ascend" and DOWN descends.
  ui.fly.addEventListener('touchstart', (e) => {
    e.preventDefault()
    player.toggleFly()
    ui.fly.classList.toggle('on', player.flying)
  }, { passive: false })

  // Descend button (only meaningful while flying).
  ui.down.addEventListener('touchstart', (e) => {
    e.preventDefault()
    keys.add('KeyC')
  }, { passive: false })
  const endDown = (e: TouchEvent) => { e.preventDefault(); keys.delete('KeyC') }
  ui.down.addEventListener('touchend', endDown, { passive: false })
  ui.down.addEventListener('touchcancel', endDown, { passive: false })

  // Look-drag: anywhere on the canvas that isn't a control.
  // A short tap that didn't drag fires a projectile.
  let lookId: number | null = null
  let lookLast: { x: number; y: number } | null = null
  let tapStart: { id: number; t: number; x: number; y: number; moved: number } | null = null
  const TAP_MS = 250
  const TAP_PX = 14
  const wasActiveBeforeTap = { v: false }

  canvas.addEventListener('touchstart', (e) => {
    if (lookId !== null) return
    const t = e.changedTouches[0]
    lookId = t.identifier
    lookLast = { x: t.clientX, y: t.clientY }
    tapStart = { id: t.identifier, t: performance.now(), x: t.clientX, y: t.clientY, moved: 0 }
    wasActiveBeforeTap.v = state.active
    state.active = true
    overlay.classList.add('hidden')
  }, { passive: true })

  canvas.addEventListener('touchmove', (e) => {
    if (lookId === null || !lookLast) return
    for (const t of Array.from(e.changedTouches)) {
      if (t.identifier !== lookId) continue
      const dx = t.clientX - lookLast.x
      const dy = t.clientY - lookLast.y
      lookLast = { x: t.clientX, y: t.clientY }
      if (tapStart) tapStart.moved += Math.hypot(dx, dy)
      player.applyMouse(dx * LOOK_SCALE, dy * LOOK_SCALE)
    }
  }, { passive: true })

  const endLook = (e: TouchEvent) => {
    if (lookId === null) return
    for (const t of Array.from(e.changedTouches)) {
      if (t.identifier !== lookId) continue
      const now = performance.now()
      if (wasActiveBeforeTap.v && tapStart && tapStart.id === lookId &&
          now - tapStart.t < TAP_MS && tapStart.moved < TAP_PX) {
        opts.onFire?.()
      }
      lookId = null
      lookLast = null
      tapStart = null
    }
  }
  canvas.addEventListener('touchend', endLook, { passive: true })
  canvas.addEventListener('touchcancel', endLook, { passive: true })

  // Overlay: tap anywhere on it dismisses (no pointer lock on touch).
  overlay.addEventListener('touchstart', (e) => {
    e.preventDefault()
    state.active = true
    overlay.classList.add('hidden')
  }, { passive: false })

  return state
}
