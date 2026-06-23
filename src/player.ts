import * as THREE from 'three'
import { World, CHUNK_HEIGHT } from './world'

const PLAYER_HALF_WIDTH = 0.3
const PLAYER_HEIGHT = 1.8
const EYE_OFFSET = 1.62
const WALK_SPEED = 5.2
const RUN_MULTIPLIER = 1.8
const JUMP_VELOCITY = 8.6
const GRAVITY = -26
const MOUSE_SENSITIVITY = 0.0022
const MAX_PITCH = Math.PI / 2 - 0.02
const TERMINAL_VELOCITY = -40
const FLY_SPEED = 9.0
const FLY_RUN_MULTIPLIER = 2.2
const FLY_VERTICAL_SPEED = 7.5

export class Player {
  position = new THREE.Vector3(0.5, 0, 0.5)
  velocity = new THREE.Vector3()
  yaw = 0
  pitch = 0
  onGround = false
  flying = false
  // Transient camera pitch offset for fire recoil. Springs back each frame.
  recoilPitch = 0

  kick(amount: number) {
    this.recoilPitch += amount
    if (this.recoilPitch > 0.18) this.recoilPitch = 0.18
  }

  toggleFly() {
    this.flying = !this.flying
    if (this.flying) {
      this.velocity.y = 0
      this.onGround = false
    }
  }

  spawn(world: World) {
    // Find ground at origin.
    let y = CHUNK_HEIGHT - 1
    while (y > 0 && !world.isSolid(0, y, 0)) y--
    this.position.set(0.5, y + 1.01, 0.5)
    this.velocity.set(0, 0, 0)
  }

  applyMouse(dx: number, dy: number) {
    this.yaw -= dx * MOUSE_SENSITIVITY
    this.pitch -= dy * MOUSE_SENSITIVITY
    if (this.pitch > MAX_PITCH) this.pitch = MAX_PITCH
    if (this.pitch < -MAX_PITCH) this.pitch = -MAX_PITCH
  }

  forwardVector() {
    return new THREE.Vector3(-Math.sin(this.yaw), 0, -Math.cos(this.yaw))
  }

  rightVector() {
    return new THREE.Vector3(Math.cos(this.yaw), 0, -Math.sin(this.yaw))
  }

  decayRecoil(dt: number) {
    this.recoilPitch *= Math.exp(-dt * 14)
    if (Math.abs(this.recoilPitch) < 1e-4) this.recoilPitch = 0
  }

  update(dt: number, keys: Set<string>, world: World) {
    const forward = this.forwardVector()
    const right = this.rightVector()
    const wish = new THREE.Vector3()
    if (keys.has('KeyW')) wish.add(forward)
    if (keys.has('KeyS')) wish.sub(forward)
    if (keys.has('KeyD')) wish.add(right)
    if (keys.has('KeyA')) wish.sub(right)
    if (wish.lengthSq() > 0) wish.normalize()
    const running = keys.has('ShiftLeft') || keys.has('ShiftRight')

    if (this.flying) {
      const speed = FLY_SPEED * (running ? FLY_RUN_MULTIPLIER : 1)
      this.velocity.x = wish.x * speed
      this.velocity.z = wish.z * speed
      let vy = 0
      if (keys.has('Space')) vy += FLY_VERTICAL_SPEED
      if (keys.has('KeyC') || keys.has('ControlLeft') || keys.has('ControlRight')) vy -= FLY_VERTICAL_SPEED
      this.velocity.y = vy
      this.moveAxis(world, 'x', this.velocity.x * dt)
      this.moveAxis(world, 'z', this.velocity.z * dt)
      this.moveAxis(world, 'y', this.velocity.y * dt)
      this.onGround = false
      return
    }

    const speed = WALK_SPEED * (running ? RUN_MULTIPLIER : 1)
    this.velocity.x = wish.x * speed
    this.velocity.z = wish.z * speed

    if (keys.has('Space') && this.onGround) {
      this.velocity.y = JUMP_VELOCITY
      this.onGround = false
    }

    this.velocity.y += GRAVITY * dt
    if (this.velocity.y < TERMINAL_VELOCITY) this.velocity.y = TERMINAL_VELOCITY

    this.moveAxis(world, 'x', this.velocity.x * dt)
    this.moveAxis(world, 'z', this.velocity.z * dt)
    const yMoved = this.moveAxis(world, 'y', this.velocity.y * dt)
    if (this.velocity.y <= 0 && Math.abs(yMoved - this.velocity.y * dt) > 1e-5) {
      this.onGround = true
      this.velocity.y = 0
    } else if (this.velocity.y > 0 && Math.abs(yMoved - this.velocity.y * dt) > 1e-5) {
      this.velocity.y = 0
    } else if (this.velocity.y < 0) {
      this.onGround = false
    }
  }

  // Try to move along one axis, resolving against solid blocks.
  // Returns the actual delta applied.
  private moveAxis(world: World, axis: 'x' | 'y' | 'z', delta: number): number {
    if (delta === 0) return 0
    const next = this.position.clone()
    if (axis === 'x') next.x += delta
    if (axis === 'y') next.y += delta
    if (axis === 'z') next.z += delta

    if (!this.collides(world, next)) {
      this.position.copy(next)
      return delta
    }

    // Binary search to the contact point.
    let lo = 0
    let hi = delta
    for (let i = 0; i < 8; i++) {
      const mid = (lo + hi) / 2
      const test = this.position.clone()
      if (axis === 'x') test.x += mid
      if (axis === 'y') test.y += mid
      if (axis === 'z') test.z += mid
      if (this.collides(world, test)) hi = mid
      else lo = mid
    }
    if (axis === 'x') this.position.x += lo
    if (axis === 'y') this.position.y += lo
    if (axis === 'z') this.position.z += lo
    return lo
  }

  private collides(world: World, pos: THREE.Vector3): boolean {
    const minX = Math.floor(pos.x - PLAYER_HALF_WIDTH)
    const maxX = Math.floor(pos.x + PLAYER_HALF_WIDTH)
    const minY = Math.floor(pos.y)
    const maxY = Math.floor(pos.y + PLAYER_HEIGHT - 0.001)
    const minZ = Math.floor(pos.z - PLAYER_HALF_WIDTH)
    const maxZ = Math.floor(pos.z + PLAYER_HALF_WIDTH)
    for (let y = minY; y <= maxY; y++) {
      for (let z = minZ; z <= maxZ; z++) {
        for (let x = minX; x <= maxX; x++) {
          if (world.isSolid(x, y, z)) return true
        }
      }
    }
    return false
  }

  applyToCamera(camera: THREE.PerspectiveCamera) {
    camera.position.set(this.position.x, this.position.y + EYE_OFFSET, this.position.z)
    const euler = new THREE.Euler(this.pitch + this.recoilPitch, this.yaw, 0, 'YXZ')
    camera.quaternion.setFromEuler(euler)
  }
}
