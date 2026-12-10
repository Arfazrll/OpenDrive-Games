"use client"

import * as React from "react"
import * as THREE from "three"
import { Font } from "three/addons/loaders/FontLoader.js"
import helvetikerBold from "three/examples/fonts/helvetiker_bold.typeface.json"
import { cn } from "@/lib/utils"
import { createClimate, createAtmosphere, DAY_PHASES, WEATHER_MODES } from "./toybox-atmosphere"
import type { DayPhase, Weather } from "./toybox-atmosphere"
import { BRANCH_ROADS, createLandscape, crossingWaypoints, driveHeight, HIGHWAY_POINTS, nearestAnyRoad, nearestRiver, nearestRoad, riverDistance, roadTarget, sampleBiome, surfaceNormal, waterDepth, waterLevel } from "./toybox-landscape"
import { createCountryside } from "./toybox-countryside"
import { createSoundscape } from "./toybox-sound"
import { createToyboxLivingWorld } from "./toybox-world-features"
import type { DrivetrainMode, StationKind, TireCompound } from "./toybox-world-features"

/**
 * Toybox Drive World
 *
 * Drive a toy car through the yard with the arrow keys, WASD, or a tap on the
 * ground. A fast collision with a crate or letter scatters the toys and leaves a scorch
 * mark. When idle, the car follows a demo loop.
 *
 * Low-poly is the style on purpose: bevelled, chunky toy pieces with soft shading, a
 * warm key light, soft shadows and a little fog.
 *
 * three.js + react only. The rigid-body physics is hand-rolled (see #region physics).
 */

export type ToyboxDriveWorldProps = {
  /** Height of the frame. Give it a definite length. */
  height?: number | string
  className?: string
}

const GROUND = "#e5402c"
const FOG = "#d8433d"
const SKY = "#b9a2ff"
const SUN = "#ffd6a8"
const CREAM = "#fff3e4"
const PLUM = "#2a1238"
const WORD = "arfazrll"
const FONT = 'ui-rounded, "SF Pro Rounded", "Nunito", "Segoe UI Variable Display", "Segoe UI", system-ui, sans-serif'

// #region physics
export type TbV = [number, number, number]
export type TbQ = [number, number, number, number]
export type TbBody = {
  p: TbV
  q: TbQ
  v: TbV
  w: TbV
  /** half extents */
  h: TbV
  invM: number
  invI: TbV
  kind: number
  /** bounding radius */
  r: number
  still: number
  asleep: boolean
}
export type TbContact = { a: TbBody; b: TbBody | null; p: TbV; n: TbV; depth: number; bounce: number; jn: number; jt: number; jt2: number }
export type TbWorld = {
  groundHeight?: (x: number, z: number) => number
  waterLevel?: (x: number, z: number) => number | undefined
  grip?: number
  bodies: TbBody[]
  statics: TbBody[]
  car: TbBody | null
  acc: number
  /** impulse the solver put on the car this frame */
  carJ: TbV
  crash: null | { p: TbV; speed: number }
}
export type TbCar = { x: number; z: number; yaw: number; speed: number; steer: number; yawRate: number }

export const TB_CRATE = 0
export const TB_LETTER = 1
export const TB_CAR_KIND = 2
export const TB_PROP = 3

/** Physics constants. A fixed 120 Hz substep, so it behaves the same at any frame rate. */
export const TB = {
  dt: 1 / 120,
  g: 20,
  iters: 6,
  slop: 0.004,
  margin: 0.01,
  beta: 0.2,
  maxBias: 2.5,
  mu: 0.55,
  e: 0.28,
  eMin: 0.6,
  linDamp: 0.05,
  angDamp: 0.35,
  sleepK: 0.004,
  sleepT: 0.5,
  crash: 5.5,
}
export const TB_CAR = { max: 10, back: 4.5, accel: 11, brake: 24, wheelbase: 1.28, steer: 0.58, radius: 0.75, mass: 5 }

export const tbClamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v))
/** Frame-rate independent smoothing factor for a time constant tau (s). */
export const tbDamp = (dt: number, tau: number) => 1 - Math.exp(-dt / tau)
const tbAdd = (a: TbV, b: TbV): TbV => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
const tbSub = (a: TbV, b: TbV): TbV => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const tbMul = (a: TbV, s: number): TbV => [a[0] * s, a[1] * s, a[2] * s]
const tbDot = (a: TbV, b: TbV) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const tbCross = (a: TbV, b: TbV): TbV => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
export function tbRot(q: TbQ, v: TbV): TbV {
  const x = q[0], y = q[1], z = q[2], w = q[3]
  const tx = 2 * (y * v[2] - z * v[1]), ty = 2 * (z * v[0] - x * v[2]), tz = 2 * (x * v[1] - y * v[0])
  return [v[0] + w * tx + (y * tz - z * ty), v[1] + w * ty + (z * tx - x * tz), v[2] + w * tz + (x * ty - y * tx)]
}
const tbRotInv = (q: TbQ, v: TbV) => tbRot([-q[0], -q[1], -q[2], q[3]], v)
export const tbYaw = (yaw: number): TbQ => [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)]
/** The body's local up axis in world space. */
export const tbUp = (b: TbBody) => tbRot(b.q, [0, 1, 0])

/** Seeded PRNG, so explosions are repeatable in tests. */
export function tbRng(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** A box body. mass 0 = static or kinematic. Starts asleep when it is placed at rest. */
export function tbBox(p: TbV, h: TbV, mass: number, kind: number, yaw = 0, asleep = false): TbBody {
  const m = mass
  const invI: TbV = m > 0
    ? [3 / (m * (h[1] * h[1] + h[2] * h[2])), 3 / (m * (h[0] * h[0] + h[2] * h[2])), 3 / (m * (h[0] * h[0] + h[1] * h[1]))]
    : [0, 0, 0]
  return { p: [p[0], p[1], p[2]], q: tbYaw(yaw), v: [0, 0, 0], w: [0, 0, 0], h, invM: m > 0 ? 1 / m : 0, invI, kind, r: Math.hypot(h[0], h[1], h[2]), still: 0, asleep }
}
export const tbWorld = (bodies: TbBody[], statics: TbBody[] = [], car: TbBody | null = null): TbWorld => ({ bodies, statics, car, acc: 0, carJ: [0, 0, 0], crash: null })

const tbIm = (b: TbBody | null) => (!b || b.asleep ? 0 : b.invM)
function tbIinv(b: TbBody, x: TbV): TbV {
  if (b.invM === 0 || b.asleep) return [0, 0, 0]
  const l = tbRotInv(b.q, x)
  return tbRot(b.q, [l[0] * b.invI[0], l[1] * b.invI[1], l[2] * b.invI[2]])
}
const tbVelAt = (b: TbBody, r: TbV) => tbAdd(b.v, tbCross(b.w, r))
const tbK = (b: TbBody, r: TbV, n: TbV) => tbIm(b) + tbDot(tbCross(tbIinv(b, tbCross(r, n)), r), n)

/** Apply impulse J at world point pt. */
export function tbImpulseAt(b: TbBody, pt: TbV, J: TbV) {
  if (b.invM === 0) return
  if (b.asleep) { b.asleep = false; b.still = 0 }
  const r = tbSub(pt, b.p)
  b.v = tbAdd(b.v, tbMul(J, b.invM))
  b.w = tbAdd(b.w, tbIinv(b, tbCross(r, J)))
}

/** Kinetic + potential energy (per the body's own mass). */
export function tbEnergy(b: TbBody) {
  if (b.invM === 0) return 0
  const m = 1 / b.invM
  const l = tbRotInv(b.q, b.w)
  const rot = 0.5 * (l[0] * l[0] / b.invI[0] + l[1] * l[1] / b.invI[1] + l[2] * l[2] / b.invI[2])
  return 0.5 * m * tbDot(b.v, b.v) + rot + m * TB.g * b.p[1]
}

/** Lowest point of a box, in world y. */
export function tbBottom(b: TbBody) {
  let lo = Infinity
  for (const c of TB_PTS) lo = Math.min(lo, tbAdd(b.p, tbRot(b.q, [c[0] * b.h[0], c[1] * b.h[1], c[2] * b.h[2]]))[1])
  return lo
}

/** 8 corners + 6 face centres: the sample points used for every contact. */
const TB_PTS: TbV[] = []
for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) TB_PTS.push([x, y, z])
TB_PTS.push([1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1])

function tbWake(world: TbWorld, b: TbBody) {
  if (!b.asleep || b.invM === 0) return
  b.asleep = false
  b.still = 0
  // a stack wakes together, so nothing is left floating
  for (const o of world.bodies) if (o.asleep && Math.hypot(o.p[0] - b.p[0], o.p[1] - b.p[1], o.p[2] - b.p[2]) < o.r + b.r + 0.05) tbWake(world, o)
}

function tbGround(b: TbBody, out: TbContact[], height: TbWorld["groundHeight"]) {
  for (const c of TB_PTS) {
    const p = tbAdd(b.p, tbRot(b.q, [c[0] * b.h[0], c[1] * b.h[1], c[2] * b.h[2]]))
    const floor = height?.(p[0], p[2]) ?? 0
    if (p[1] >= floor + TB.margin) continue
    let n: TbV = [0, 1, 0]
    if (height) {
      const dx = height(p[0] - 0.1, p[2]) - height(p[0] + 0.1, p[2])
      const dz = height(p[0], p[2] - 0.1) - height(p[0], p[2] + 0.1)
      const len = Math.hypot(dx, 0.2, dz)
      n = [dx / len, 0.2 / len, dz / len]
    }
    out.push({ a: b, b: null, p, n, depth: (floor - p[1]) * n[1], bounce: 0, jn: 0, jt: 0, jt2: 0 })
  }
}

/** Sample points of A that are inside box B. Normal points out of B, towards A. */
function tbInto(A: TbBody, B: TbBody, out: TbContact[]) {
  const dx = A.p[0] - B.p[0], dy = A.p[1] - B.p[1], dz = A.p[2] - B.p[2]
  if (dx * dx + dy * dy + dz * dz > (A.r + B.r + TB.margin) ** 2) return
  for (const c of TB_PTS) {
    const p = tbAdd(A.p, tbRot(A.q, [c[0] * A.h[0], c[1] * A.h[1], c[2] * A.h[2]]))
    const l = tbRotInv(B.q, tbSub(p, B.p))
    const px = B.h[0] - Math.abs(l[0]), py = B.h[1] - Math.abs(l[1]), pz = B.h[2] - Math.abs(l[2])
    if (px <= -TB.margin || py <= -TB.margin || pz <= -TB.margin) continue
    let n: TbV, depth: number
    if (px <= py && px <= pz) { n = [Math.sign(l[0]) || 1, 0, 0]; depth = px }
    else if (py <= pz) { n = [0, Math.sign(l[1]) || 1, 0]; depth = py }
    else { n = [0, 0, Math.sign(l[2]) || 1]; depth = pz }
    out.push({ a: A, b: B, p, n: tbRot(B.q, n), depth, bounce: 0, jn: 0, jt: 0, jt2: 0 })
  }
}

function tbApply(world: TbWorld, c: TbContact, rA: TbV, rB: TbV | null, J: TbV) {
  const A = c.a, B = c.b
  if (tbIm(A) > 0) { A.v = tbAdd(A.v, tbMul(J, A.invM)); A.w = tbAdd(A.w, tbIinv(A, tbCross(rA, J))) }
  if (B && rB && tbIm(B) > 0) { B.v = tbSub(B.v, tbMul(J, B.invM)); B.w = tbSub(B.w, tbIinv(B, tbCross(rB, J))) }
  if (world.car && A === world.car) world.carJ = tbAdd(world.carJ, J)
  if (world.car && B === world.car) world.carJ = tbSub(world.carJ, J)
}

function tbSolve(world: TbWorld, c: TbContact, h: number) {
  const A = c.a, B = c.b
  const rA = tbSub(c.p, A.p), rB = B ? tbSub(c.p, B.p) : null
  const rel = () => (B && rB ? tbSub(tbVelAt(A, rA), tbVelAt(B, rB)) : tbVelAt(A, rA))
  let vr = rel()
  const vn = tbDot(vr, c.n)
  const kn = tbK(A, rA, c.n) + (B && rB ? tbK(B, rB, c.n) : 0)
  if (kn < 1e-9) return
  // the car is unstoppable, so its contacts push out harder: nothing is left inside it
  const cap = world.car && (A === world.car || B === world.car) ? 8 : TB.maxBias
  const bias = Math.min(cap, ((world.car && (A === world.car || B === world.car) ? 0.5 : TB.beta) / h) * Math.max(c.depth - TB.slop, 0))
  let dj = (Math.max(c.bounce, bias) - vn) / kn
  const j0 = c.jn
  c.jn = Math.max(j0 + dj, 0)
  dj = c.jn - j0
  tbApply(world, c, rA, rB, tbMul(c.n, dj))
  // Coulomb friction on two fixed tangents, capped at mu * the normal impulse
  const n = c.n
  const t1: TbV = Math.abs(n[1]) > 0.9 ? [n[1], -n[0], 0] : [-n[2], 0, n[0]]
  const l1 = Math.hypot(t1[0], t1[1], t1[2])
  const T1: TbV = [t1[0] / l1, t1[1] / l1, t1[2] / l1]
  const T2 = tbCross(n, T1)
  const max = TB.mu * (B ? 1 : world.grip ?? 1) * c.jn
  for (let k = 0; k < 2; k++) {
    const t = k ? T2 : T1
    vr = rel()
    const kt = tbK(A, rA, t) + (B && rB ? tbK(B, rB, t) : 0)
    if (kt < 1e-9) continue
    const t0 = k ? c.jt2 : c.jt
    const j = tbClamp(t0 - tbDot(vr, t) / kt, -max, max)
    if (k) c.jt2 = j
    else c.jt = j
    tbApply(world, c, rA, rB, tbMul(t, j - t0))
  }
}

function tbSubstep(world: TbWorld, h: number) {
  const { bodies, statics, car } = world
  for (const b of bodies) {
    if (b.asleep) continue
    b.v[1] -= TB.g * h
    const water = world.waterLevel?.(b.p[0], b.p[2])
    if (water === undefined || b.p[1] - b.r >= water) continue
    const up = tbRotInv(b.q, [0, 1, 0])
    const extent = Math.abs(up[0]) * b.h[0] + Math.abs(up[1]) * b.h[1] + Math.abs(up[2]) * b.h[2]
    const submerged = tbClamp((water - b.p[1] + extent) / (2 * extent))
    b.v[1] += TB.g * h * submerged * (b.kind === TB_CRATE ? 2.05 : 1.45)
    const drag = tbDamp(h * submerged, 0.27)
    b.v = tbAdd(tbMul(b.v, 1 - drag), [0.32 * drag, 0, 0])
    b.w = tbMul(b.w, 1 - drag)
  }
  const cs: TbContact[] = []
  for (const b of bodies) if (!b.asleep) tbGround(b, cs, world.groundHeight)
  for (let i = 0; i < bodies.length; i++) for (let j = i + 1; j < bodies.length; j++) {
    const A = bodies[i], B = bodies[j]
    if (A.asleep && B.asleep) continue
    tbInto(A, B, cs)
    tbInto(B, A, cs)
  }
  for (const b of bodies) {
    if (!b.asleep) for (const s of statics) {
      const reach = b.r + s.r + TB.margin
      if (Math.abs(b.p[0] - s.p[0]) > reach || Math.abs(b.p[2] - s.p[2]) > reach) continue
      tbInto(b, s, cs)
      tbInto(s, b, cs)
    }
    if (car) { tbInto(car, b, cs); tbInto(b, car, cs) }
  }
  for (const c of cs) {
    const rA = tbSub(c.p, c.a.p)
    const vA = tbVelAt(c.a, rA)
    const vB = c.b ? tbVelAt(c.b, tbSub(c.p, c.b.p)) : ([0, 0, 0] as TbV)
    const vn = tbDot(tbSub(vA, vB), c.n)
    for (const x of [c.a, c.b]) if (x && x.asleep && (vn < -0.25 || c.depth > 0.04)) tbWake(world, x)
    const other = c.a === car ? c.b : c.b === car ? c.a : null
    if (car && other && (other.kind === TB_CRATE || other.kind === TB_LETTER) && -vn > TB.crash && !world.crash) {
      world.crash = { p: c.p, speed: -vn }
    }
    c.bounce = vn < -TB.eMin ? -TB.e * vn : 0
  }
  for (let it = 0; it < TB.iters; it++) for (const c of cs) tbSolve(world, c, h)
  const ld = 1 / (1 + TB.linDamp * h), ad = 1 / (1 + TB.angDamp * h)
  for (const b of bodies) {
    if (b.asleep) continue
    b.v = tbMul(b.v, ld)
    b.w = tbMul(b.w, ad)
    b.p = tbAdd(b.p, tbMul(b.v, h))
    const q = b.q, w = b.w, k = 0.5 * h
    const nq: TbQ = [
      q[0] + k * (w[0] * q[3] + w[1] * q[2] - w[2] * q[1]),
      q[1] + k * (w[1] * q[3] + w[2] * q[0] - w[0] * q[2]),
      q[2] + k * (w[2] * q[3] + w[0] * q[1] - w[1] * q[0]),
      q[3] + k * (-w[0] * q[0] - w[1] * q[1] - w[2] * q[2]),
    ]
    const nl = Math.hypot(nq[0], nq[1], nq[2], nq[3])
    b.q = [nq[0] / nl, nq[1] / nl, nq[2] / nl, nq[3] / nl]
    const kin = tbDot(b.v, b.v) + 0.3 * tbDot(b.w, b.w)
    b.still = kin < TB.sleepK ? b.still + h : 0
    if (b.still > TB.sleepT) { b.asleep = true; b.v = [0, 0, 0]; b.w = [0, 0, 0] }
  }
}

/** Advance the world by dt (fixed substeps with an accumulator). */
export function tbStep(world: TbWorld, dt: number) {
  world.acc = Math.min(world.acc + dt, 0.1)
  while (world.acc >= TB.dt) {
    world.acc -= TB.dt
    tbSubstep(world, TB.dt)
  }
}

/** Blast: bodies inside the radius are thrown up and out and spun; the rest are untouched. */
export function tbExplode(world: TbWorld, c: TbV, radius: number, power: number, seed: number) {
  const rnd = tbRng(seed)
  let hit = 0
  for (const b of world.bodies) {
    const d = tbSub(b.p, c)
    const dist = Math.hypot(d[0], d[1], d[2])
    if (dist >= radius || b.invM === 0) continue
    const f = 1 - dist / radius
    const dir: TbV = [d[0], Math.max(d[1], 0) + 0.9 * Math.max(dist, 0.5), d[2]]
    const dl = Math.hypot(dir[0], dir[1], dir[2])
    tbWake(world, b)
    b.v = tbAdd(b.v, tbMul(dir, (power * f) / dl))
    b.v[1] += power * 0.35 * f
    b.w = tbAdd(b.w, [(rnd() - 0.5) * 14 * f, (rnd() - 0.5) * 10 * f, (rnd() - 0.5) * 14 * f])
    hit++
  }
  return hit
}

/** Arcade toy-car model: throttle and turn in -1..1. Restores original crisp acceleration with gently tamed top-speed steering. */
export function tbDrive(car: TbCar, throttle: number, turn: number, dt: number, grip = 1, grade = 0, rollingResistance = 1) {
  if (throttle !== 0) {
    const braking = car.speed !== 0 && Math.sign(car.speed) !== Math.sign(throttle)
    const acceleration = braking ? TB_CAR.brake * grip : TB_CAR.accel * (0.45 + 0.55 * grip)
    car.speed += throttle * acceleration * dt
  } else {
    const s = Math.abs(car.speed) - (2.5 + Math.abs(car.speed) * 0.9) * rollingResistance * dt
    car.speed = s <= 0 ? 0 : Math.sign(car.speed) * s
  }
  if (throttle || car.speed || Math.abs(grade) > 0.18 * grip) car.speed -= TB.g * grade / (1 + grade * grade) * dt
  car.speed = tbClamp(car.speed, -TB_CAR.back, TB_CAR.max)
  // Original responsive feel with gentle high-speed steer reduction to prevent wobble ("oleng")
  const goal = (turn * TB_CAR.steer) / (1 + Math.abs(car.speed) * 0.115)
  car.steer += (goal - car.steer) * tbDamp(dt, 0.095)
  car.yawRate = (car.speed * Math.tan(car.steer)) / TB_CAR.wheelbase * grip
  car.yaw += car.yawRate * dt
  const travel = car.speed * dt / Math.sqrt(1 + grade * grade)
  car.x += Math.sin(car.yaw) * travel
  car.z += Math.cos(car.yaw) * travel
}

/** Pure pursuit towards a point at a cruise speed. Returns [throttle, turn]. */
export function tbSteerTo(car: TbCar, tx: number, tz: number, cruise: number): [number, number] {
  let diff = Math.atan2(tx - car.x, tz - car.z) - car.yaw
  diff = Math.atan2(Math.sin(diff), Math.cos(diff))
  const want = cruise * (1 - Math.min(Math.abs(diff), 1.2) * 0.45)
  return [tbClamp((want - car.speed) * 0.9, -1, 1), tbClamp(diff * 2.0, -1, 1)]
}

/** The demo loop runs left to right across the front of the yard. */
export const TB_LOOP = { cx: 0, cz: 0.4, rx: 6.6, rz: 4.4, lead: 0.5, cruise: 4.2 }
export function tbLoopTarget(x: number, z: number): [number, number] {
  const L = TB_LOOP
  const th = Math.atan2((z - L.cz) / L.rz, (x - L.cx) / L.rx) - L.lead
  return [L.cx + L.rx * Math.cos(th), L.cz + L.rz * Math.sin(th)]
}

/** Keeps the car out of round props and inside the yard. Returns true on a bump. */
export function tbConfine(car: TbCar, props: number[][], rx = Infinity, rz = Infinity) {
  let bump = false
  for (const [x, z, r] of props) {
    const dx = car.x - x, dz = car.z - z, min = r + TB_CAR.radius
    if (Math.abs(dx) >= min || Math.abs(dz) >= min) continue
    const d = Math.hypot(dx, dz)
    if (d < min && d > 1e-6) { car.x = x + (dx / d) * min; car.z = z + (dz / d) * min; car.speed *= 0.35; bump = true }
  }
  const k = (car.x / rx) ** 2 + (car.z / rz) ** 2
  if (k > 1) { const s = 1 / Math.sqrt(k); car.x *= s; car.z *= s; car.speed *= 0.5; bump = true }
  return bump
}

const tbEaseOutBack = (u: number) => 1 + 2.70158 * (u - 1) ** 3 + 1.70158 * (u - 1) ** 2
const tbSmooth = (u: number) => { const x = tbClamp(u); return x * x * (3 - 2 * x) }
/** The cartoon fireball over time (s): pops out, swells, burns to smoke from the rim, collapses. */
export function tbFireball(t: number) {
  const grow = t < 0.24 ? tbEaseOutBack(tbClamp(t / 0.24)) : 1
  const swell = 1 + 0.14 * tbClamp((t - 0.24) / 0.7)
  const fall = t < 0.95 ? 1 : 1 - tbClamp((t - 0.95) / 0.65) ** 2
  const scale = Math.max(0, grow * swell * fall)
  const burn = 0.85 * tbSmooth((t - 0.45) / 0.8)
  const flash = Math.exp(-t / 0.09)
  const smoke = t < 0.8 ? 0 : t < 1.1 ? tbSmooth((t - 0.8) / 0.3) : 1 - tbSmooth((t - 1.1) / 1.2)
  return { scale, burn, flash, smoke: Math.max(0, smoke), done: t > 2.7 }
}
// #endregion

const FIRE_VERT = `
uniform float uT;
varying vec3 vW;
varying vec3 vN;
void main() {
  vec3 p = position;
  float k = sin(p.x * 4.0 + uT * 3.0) * sin(p.y * 3.5 - uT * 2.0) * sin(p.z * 4.2 + uT * 2.5);
  p += normal * k * 0.09;
  vec4 w = modelMatrix * vec4(p, 1.0);
  vW = w.xyz;
  vN = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * w;
}
`
const FIRE_FRAG = `
uniform float uT;
uniform float uBurn;
uniform float uFlash;
uniform vec3 uC;
varying vec3 vW;
varying vec3 vN;
float hash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float noise(vec3 x) {
  vec3 i = floor(x); vec3 f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash(i), hash(i + vec3(1.0, 0.0, 0.0)), f.x), mix(hash(i + vec3(0.0, 1.0, 0.0)), hash(i + vec3(1.0, 1.0, 0.0)), f.x), f.y),
             mix(mix(hash(i + vec3(0.0, 0.0, 1.0)), hash(i + vec3(1.0, 0.0, 1.0)), f.x), mix(hash(i + vec3(0.0, 1.0, 1.0)), hash(i + vec3(1.0, 1.0, 1.0)), f.x), f.y), f.z);
}
void main() {
  vec3 q = vW - uC;
  float n = noise(q * 1.6 + vec3(0.0, -uT * 1.2, 0.0)) * 0.65 + noise(q * 3.4 + 7.0) * 0.35;
  vec3 V = normalize(cameraPosition - vW);
  float rim = 1.0 - clamp(dot(normalize(vN), V), 0.0, 1.0);
  vec3 c = mix(vec3(1.0, 0.9, 0.2), vec3(1.0, 1.0, 0.82), uFlash);
  float f = n + rim * 0.45;
  c = mix(c, vec3(1.0, 0.6, 0.1), step(0.64, f));
  c = mix(c, vec3(0.92, 0.28, 0.06), step(0.8, f));
  float b = 1.0 - uBurn * 0.78;
  float g = n * 0.7 + rim * 0.5;
  vec3 soot = mix(vec3(0.12, 0.07, 0.08), vec3(0.3, 0.17, 0.19), step(0.56, n) * (1.0 - rim * 0.6));
  c = mix(c, vec3(1.0, 0.42, 0.08), step(b - 0.07, g));
  c = mix(c, soot, step(b, g));
  gl_FragColor = vec4(c, 1.0);
}
`

const TB_CSS = `
.tb-root { position: relative; width: 100%; height: 100vh; overflow: hidden; isolation: isolate; font-family: var(--tb-font); color: var(--tb-cream); background: var(--tb-bg); outline: none; touch-action: pan-y; -webkit-tap-highlight-color: transparent; user-select: none; -webkit-user-select: none; }
.tb-root *, .tb-root *::before, .tb-root *::after { box-sizing: border-box; }
.tb-root:focus-visible::after { content: ""; position: absolute; inset: 0; z-index: 9; pointer-events: none; box-shadow: inset 0 0 0 3px var(--tb-cream); }
.tb-gl { position: absolute; inset: 0; z-index: 0; }
.tb-conditions:not(:empty) { position: absolute; z-index: 2; top: var(--tb-g); left: var(--tb-g); padding: 6px 13px; border-radius: 999px; background: rgb(42 18 56 / 78%); color: var(--tb-cream); font-size: 13px; font-weight: 650; pointer-events: none; border: 1px solid rgb(255 243 228 / 28%); }
.tb-canvas { display: block; width: 100%; height: 100%; max-width: none; }
.tb-foot { position: absolute; z-index: 3; left: var(--tb-g); right: var(--tb-g); bottom: var(--tb-g); pointer-events: none; display: flex; align-items: end; justify-content: space-between; gap: 12px; }
.tb-hint { margin: 0; display: flex; flex-wrap: wrap; align-items: center; gap: 7px; font-size: 12.5px; line-height: 1.3; font-weight: 650; color: var(--tb-cream); opacity: 0.94; text-shadow: 0 1px 8px rgba(42,18,56,0.55); }
.tb-keys { display: inline-flex; gap: 4px; }
.tb-key { display: inline-grid; place-items: center; min-width: 22px; height: 22px; padding: 0 5px; border-radius: 6px; background: rgba(255,243,228,0.92); color: var(--tb-plum); font-family: inherit; font-size: 11px; font-weight: 800; text-shadow: none; box-shadow: 0 2px 0 rgba(42,18,56,0.35); }
.tb-touch { display: none; }
@media (pointer: coarse) { .tb-keys, .tb-fine { display: none; } .tb-touch { display: inline; } }
@media (max-width: 520px) { .tb-foot { bottom: calc(var(--tb-g) + 4px); } }
.tb-top-actions { position: absolute; z-index: 4; top: var(--tb-g); right: var(--tb-g); display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 7px; max-width: calc(100% - 210px); }
.tb-btn, .tb-music, .tb-pad button { color: var(--tb-cream); background: rgb(42 18 56 / 84%); border: 1px solid rgb(255 243 228 / 42%); font-family: inherit; cursor: pointer; touch-action: manipulation; }
.tb-btn { min-height: 36px; border-radius: 999px; padding: 0 12px; display: inline-flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 700; transition: background 0.12s, color 0.12s; }
.tb-btn:hover, .tb-music:hover { background: rgb(58 26 76 / 94%); }
.tb-btn[data-active="true"] { background: var(--tb-cream); color: var(--tb-plum); }
.tb-music { min-height: 36px; border-radius: 999px; padding: 0 13px; display: inline-flex; align-items: center; gap: 7px; font-size: 12px; font-weight: 700; }
.tb-music:focus-visible, .tb-btn:focus-visible, .tb-pad button:focus-visible { outline: 3px solid var(--tb-cream); outline-offset: 2px; }
.tb-eq { display: flex; align-items: center; gap: 2px; height: 14px; }
.tb-eq i { width: 3px; height: 6px; border-radius: 2px; background: currentColor; }
.tb-eq i:nth-child(2) { height: 12px; } .tb-eq i:nth-child(3) { height: 9px; }
.tb-music[aria-pressed=false] .tb-eq i { height: 2px; }
.tb-speedo { pointer-events: auto; display: flex; flex-direction: column; align-items: flex-end; gap: 6px; }
.tb-badges { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 5px; }
.tb-pill { padding: 4px 10px; border-radius: 999px; background: rgb(42 18 56 / 82%); border: 1px solid rgb(255 243 228 / 35%); color: var(--tb-cream); font-size: 11px; font-weight: 750; letter-spacing: 0.02em; }
.tb-pill-btn { cursor: pointer; font-family: inherit; }
.tb-pill-btn:hover { background: var(--tb-cream); color: var(--tb-plum); }
.tb-gauge { display: flex; align-items: baseline; gap: 10px; padding: 8px 14px; border-radius: 18px; background: rgb(42 18 56 / 84%); border: 1px solid rgb(255 243 228 / 40%); box-shadow: 0 6px 20px rgb(42 18 56 / 28%); }
.tb-speed-num { font-size: 24px; font-weight: 850; line-height: 1; font-variant-numeric: tabular-nums; }
.tb-speed-unit { font-size: 10px; opacity: 0.78; font-weight: 700; }
.tb-gear { padding: 2px 7px; border-radius: 8px; background: #ffc21f; color: var(--tb-plum); font-size: 12px; font-weight: 850; }
.tb-center-stack { position: absolute; z-index: 4; top: var(--tb-g); left: 50%; transform: translateX(-50%); display: flex; flex-direction: column; align-items: center; gap: 6px; pointer-events: none; }
.tb-toast { padding: 6px 14px; border-radius: 999px; background: #ffc21f; color: var(--tb-plum); font-size: 12.5px; font-weight: 800; box-shadow: 0 6px 18px rgb(42 18 56 / 35%); }
.tb-prompt { position: absolute; z-index: 4; left: 50%; bottom: calc(var(--tb-g) + 52px); transform: translateX(-50%); padding: 7px 16px; border-radius: 999px; background: rgb(42 18 56 / 88%); border: 1.5px solid #ffc21f; color: var(--tb-cream); font-size: 12.5px; font-weight: 750; pointer-events: none; white-space: nowrap; }
.tb-panel { position: absolute; z-index: 6; right: var(--tb-g); top: calc(var(--tb-g) + 46px); width: min(300px, calc(100% - 32px)); max-height: calc(100% - 110px); overflow-y: auto; padding: 14px; border-radius: 20px; background: rgb(42 18 56 / 92%); border: 1px solid rgb(255 243 228 / 38%); color: var(--tb-cream); font-size: 12px; box-shadow: 0 12px 32px rgb(20 8 30 / 45%); }
.tb-panel-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; padding-bottom: 7px; border-bottom: 1px solid rgb(255 243 228 / 20%); font-weight: 800; letter-spacing: 0.04em; color: #ffc21f; }
.tb-panel-sec { margin-bottom: 11px; }
.tb-panel-label { font-size: 11px; opacity: 0.78; margin-bottom: 5px; font-weight: 700; display: flex; justify-content: space-between; }
.tb-grid { display: flex; flex-wrap: wrap; gap: 5px; }
.tb-chip { flex: 1 1 auto; min-width: 54px; padding: 5px 8px; border-radius: 10px; border: 1px solid rgb(255 243 228 / 28%); background: rgb(255 243 228 / 8%); color: var(--tb-cream); font-family: inherit; font-size: 11px; font-weight: 700; cursor: pointer; }
.tb-chip[data-active="true"] { background: #ffc21f; color: var(--tb-plum); border-color: #ffc21f; }
.tb-photo-bar { position: absolute; z-index: 6; left: 50%; bottom: var(--tb-g); transform: translateX(-50%); width: min(520px, calc(100% - 28px)); padding: 12px 15px; border-radius: 20px; background: rgb(42 18 56 / 92%); border: 1px solid rgb(255 243 228 / 40%); box-shadow: 0 12px 32px rgb(20 8 30 / 45%); display: flex; flex-direction: column; gap: 9px; font-size: 12px; }
.tb-minimap { position: absolute; z-index: 3; left: var(--tb-g); top: calc(var(--tb-g) + 40px); border-radius: 999px; border: 2px solid rgb(255 243 228 / 55%); background: rgb(42 18 56 / 84%); box-shadow: 0 6px 20px rgb(20 8 30 / 35%); pointer-events: none; }
.tb-perf { position: absolute; z-index: 4; left: var(--tb-g); top: calc(var(--tb-g) + 40px); padding: 8px 12px; border-radius: 14px; background: rgb(42 18 56 / 86%); border: 1px solid rgb(255 243 228 / 32%); font-size: 11px; font-weight: 700; font-variant-numeric: tabular-nums; pointer-events: none; line-height: 1.5; }
.tb-pad { display: none; }
@media (any-pointer: coarse) {
  .tb-foot { bottom: max(calc(var(--tb-g) + 64px), calc(env(safe-area-inset-bottom) + 76px)); }
  .tb-pad { position: absolute; z-index: 4; left: max(var(--tb-g),env(safe-area-inset-left)); right: max(var(--tb-g),env(safe-area-inset-right)); bottom: max(var(--tb-g),env(safe-area-inset-bottom)); display: flex; justify-content: space-between; align-items: end; pointer-events: none; }
  .tb-pad-group { display: flex; align-items: end; gap: 8px; }
  .tb-pad button { pointer-events: auto; touch-action: none; height: 54px; width: clamp(46px,12.5vw,60px); border-radius: 16px; font-size: 25px; line-height: 1; box-shadow: 0 3px 0 rgb(42 18 56 / 60%); }
  .tb-pad button:active, .tb-pad button[data-held] { color: var(--tb-plum); background: var(--tb-cream); transform: translateY(2px); }
}
`

const CAM_MODES = ["Toybox", "Chase", "Hood", "Orbit"] as const
type QualityPreset = "Low" | "Medium" | "High" | "Ultra"

export function ToyboxDriveWorld({
  height = "100dvh",
  className,
}: ToyboxDriveWorldProps) {
  const rootRef = React.useRef(null as HTMLDivElement | null)
  const glRef = React.useRef(null as HTMLDivElement | null)
  const conditionsRef = React.useRef<HTMLSpanElement>(null)
  const minimapRef = React.useRef<HTMLCanvasElement>(null)
  const soundRef = React.useRef<ReturnType<typeof createSoundscape> | null>(null)
  const controlsRef = React.useRef<{
    cycleCamera: () => void
    togglePhoto: () => void
    setPhotoFov: (fov: number) => void
    capturePng: () => void
    setPhase: (idx: number) => void
    setWeather: (w: Weather | "Auto") => void
    setTimeScale: (sc: number) => void
    setDrivetrain: (m: DrivetrainMode) => void
    setCompound: (c: TireCompound) => void
    setQuality: (q: QualityPreset) => void
    triggerHorn: () => void
    resetCar: () => void
  } | null>(null)

  const [musicOn, setMusicOn] = React.useState(true)
  const musicPreference = React.useRef(true)
  const [camIndex, setCamIndex] = React.useState(0)
  const [photoMode, setPhotoMode] = React.useState(false)
  const [photoFov, setPhotoFov] = React.useState(34)
  const [showSettings, setShowSettings] = React.useState(false)
  const [showMap, setShowMap] = React.useState(false)
  const [showPerf, setShowPerf] = React.useState(false)
  const showSettingsRef = React.useRef(false)
  const showMapRef = React.useRef(false)
  const showPerfRef = React.useRef(false)
  const toggleSettings = React.useCallback((next?: boolean) => {
    setShowSettings((prev) => {
      const v = next ?? !prev
      showSettingsRef.current = v
      return v
    })
  }, [])
  const toggleMap = React.useCallback((next?: boolean) => {
    setShowMap((prev) => {
      const v = next ?? !prev
      showMapRef.current = v
      return v
    })
  }, [])
  const togglePerf = React.useCallback((next?: boolean) => {
    setShowPerf((prev) => {
      const v = next ?? !prev
      showPerfRef.current = v
      return v
    })
  }, [])
  const [quality, setQuality] = React.useState<QualityPreset>("High")
  const [weatherSel, setWeatherSel] = React.useState<Weather | "Auto">("Auto")
  const [phaseSel, setPhaseSel] = React.useState<DayPhase>("Morning")
  const [timeScale, setTimeScale] = React.useState(1)
  const [drivetrain, setDrivetrain] = React.useState<DrivetrainMode>("4WD")
  const [compound, setCompound] = React.useState<TireCompound>("A/T")
  const [toast, setToast] = React.useState("")
  const toastTimer = React.useRef(0)
  const [hud, setHud] = React.useState({
    speedKmh: 0,
    gear: "N",
    mudPct: 0,
    highBeams: false,
    leftSig: false,
    rightSig: false,
    hazard: false,
    inWater: false,
    prompt: "",
    trialActive: false,
    trialSeconds: 0,
    trialCheckpoint: 0,
  })
  const [perf, setPerf] = React.useState({ fps: 60, calls: 0, tris: 0 })

  const pushToast = React.useCallback((msg: string) => {
    setToast(msg)
    if (toastTimer.current) window.clearTimeout(toastTimer.current)
    toastTimer.current = window.setTimeout(() => setToast(""), 3200)
  }, [])

  React.useEffect(() => {
    const root = rootRef.current, host = glRef.current
    if (!root || !host) return
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches

    let renderer: THREE.WebGLRenderer
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" })
    } catch {
      // No WebGL: the red field and the copy still stand on their own.
      return
    }
    // Tuned for locked 60–90+ FPS out of the box (crisp 1.35x DPR + fast PCF shadows + ACES Filmic; Ultra = 2.0x / 2048px!)
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.35))
    renderer.shadowMap.enabled = true
    renderer.shadowMap.type = THREE.PCFShadowMap
    renderer.outputColorSpace = THREE.SRGBColorSpace
    renderer.toneMapping = THREE.ACESFilmicToneMapping
    renderer.toneMappingExposure = 1.04
    const maxAniso = Math.min(8, renderer.capabilities.getMaxAnisotropy())
    const canvas = renderer.domElement
    canvas.className = "tb-canvas"
    host.appendChild(canvas)

    const trash: { dispose: () => void }[] = []
    const keep = (x: { dispose: () => void }) => { trash.push(x); return x }
    const rand = tbRng(7)
    const scene = new THREE.Scene()
    scene.background = new THREE.Color(FOG)
    scene.fog = new THREE.Fog(FOG, 30, 80)

    /* ---------- materials + geometry helpers ---------- */
    const matCache: Record<string, THREE.MeshStandardMaterial> = {}
    const mat = (color: string, flat = false, extra: Record<string, unknown> = {}) => {
      const k = color + flat + JSON.stringify(extra)
      if (!matCache[k]) {
        matCache[k] = new THREE.MeshStandardMaterial({ color, roughness: 0.82, metalness: 0, flatShading: flat, ...extra })
        keep(matCache[k])
      }
      return matCache[k]
    }
    const geoCache: Record<string, THREE.BufferGeometry> = {}
    /** Bevelled toy block, centred. */
    const chunk = (w: number, h: number, d: number, r = 0.06) => {
      const k = [w, h, d, r].join(",")
      if (geoCache[k]) return geoCache[k]
      const b = Math.min(r, w / 4, h / 4, d / 4)
      const iw = w - 2 * b, ih = h - 2 * b, rr = Math.min(b, iw / 2, ih / 2) * 0.9
      const x0 = -iw / 2, y0 = -ih / 2
      const s = new THREE.Shape()
      s.moveTo(x0 + rr, y0)
      s.lineTo(x0 + iw - rr, y0)
      s.quadraticCurveTo(x0 + iw, y0, x0 + iw, y0 + rr)
      s.lineTo(x0 + iw, y0 + ih - rr)
      s.quadraticCurveTo(x0 + iw, y0 + ih, x0 + iw - rr, y0 + ih)
      s.lineTo(x0 + rr, y0 + ih)
      s.quadraticCurveTo(x0, y0 + ih, x0, y0 + ih - rr)
      s.lineTo(x0, y0 + rr)
      s.quadraticCurveTo(x0, y0, x0 + rr, y0)
      const g = new THREE.ExtrudeGeometry(s, { depth: d - 2 * b, bevelEnabled: true, bevelThickness: b, bevelSize: b, bevelSegments: 2, curveSegments: 3 })
      g.translate(0, 0, -(d - 2 * b) / 2)
      geoCache[k] = g
      keep(g)
      return g
    }
    const geo = (g: THREE.BufferGeometry) => { keep(g); return g }
    const put = (g: THREE.BufferGeometry, m: THREE.Material, x: number, y: number, z: number, parent: THREE.Object3D = scene, shadow = true) => {
      const mesh = new THREE.Mesh(g, m)
      mesh.position.set(x, y, z)
      mesh.castShadow = shadow
      mesh.receiveShadow = true
      parent.add(mesh)
      return mesh
    }
    const merge = (parts: THREE.BufferGeometry[]) => {
      const pos: number[] = [], nor: number[] = []
      for (const p of parts) {
        const n = p.index ? p.toNonIndexed() : p
        pos.push(...(n.getAttribute("position").array as Float32Array))
        nor.push(...(n.getAttribute("normal").array as Float32Array))
        if (n !== p) n.dispose()
        p.dispose()
      }
      const g = new THREE.BufferGeometry()
      g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3))
      g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3))
      return geo(g)
    }
    const canvasTex = (size: number, draw: (c: CanvasRenderingContext2D) => void) => {
      const cv = document.createElement("canvas")
      cv.width = cv.height = size
      const c = cv.getContext("2d")
      if (c) draw(c)
      const t = new THREE.CanvasTexture(cv)
      t.colorSpace = THREE.SRGBColorSpace
      t.anisotropy = maxAniso
      keep(t)
      return t
    }

    /* ---------- light ---------- */
    const hemi = new THREE.HemisphereLight(SKY, GROUND, 1.25)
    scene.add(hemi)
    const sun = new THREE.DirectionalLight(SUN, 2.7)
    const SUN_DIR = new THREE.Vector3(-0.42, 1, 0.7).normalize()
    sun.castShadow = true
    sun.shadow.mapSize.set(1024, 1024)
    sun.shadow.bias = -0.0004
    sun.shadow.normalBias = 0.025
    sun.shadow.radius = 2
    scene.add(sun, sun.target)
    const flash = new THREE.PointLight("#ffab3d", 0, 14, 1.6)
    flash.visible = false
    scene.add(flash)

    /* ---------- ground: red pavers, grass, leaves, water ---------- */
    const pave = canvasTex(256, (c) => {
      c.fillStyle = "#ffffff"
      c.fillRect(0, 0, 256, 256)
      const r = tbRng(3)
      for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
        const v = 236 + Math.floor(r() * 16)
        c.fillStyle = "rgb(" + v + "," + (v - 4) + "," + (v - 4) + ")"
        c.fillRect(x * 64 + 2, y * 64 + 2, 60, 60)
      }
      c.fillStyle = "rgba(120,20,20,0.10)"
      for (let i = 0; i <= 4; i++) { c.fillRect(i * 64 - 1, 0, 2, 256); c.fillRect(0, i * 64 - 1, 256, 2) }
    })
    pave.wrapS = pave.wrapT = THREE.RepeatWrapping
    pave.repeat.set(8, 6.5)
    const pavers = new THREE.MeshStandardMaterial({ color: GROUND, map: pave, roughness: 0.95 })
    const ground = put(geo(new THREE.PlaneGeometry(32, 26)), pavers, 0, 0, 0, scene, false)
    ground.rotation.x = -Math.PI / 2

    put(geo(new THREE.BoxGeometry(32, 0.5, 0.8)), mat("#c95a4a"), 0, 0, -13.2, scene, false)

    // grass: a dark under-blob with instanced tufts on it
    const blade = new THREE.ConeGeometry(0.06, 0.55, 3)
    const tuftParts: THREE.BufferGeometry[] = []
    for (let i = 0; i < 5; i++) {
      const b = blade.clone()
      b.translate(0, 0.27, 0)
      b.rotateX((rand() - 0.5) * 0.7)
      b.rotateZ((rand() - 0.5) * 0.7)
      b.translate((rand() - 0.5) * 0.22, 0, (rand() - 0.5) * 0.22)
      tuftParts.push(b)
    }
    blade.dispose()
    const tuftGeo = merge(tuftParts)
    const grassMat = mat("#ffffff", true)
    const GRASS = ["#8f6326", "#b88634", "#6e4520", "#a5702c"]
    const patches: number[][] = [[-10.5, 7.2, 4.2, 2.6], [10.8, 6.8, 3.6, 2.4], [-5.5, -8.2, 3.8, 2.0], [5.4, -8.6, 4.2, 2.1], [-13.5, -2.5, 2.6, 3.6], [13.6, -1.6, 2.4, 3.4], [0.5, 10.6, 3.2, 1.6]]
    const tuftCount = patches.reduce((s, p) => s + Math.round(p[2] * p[3] * 9), 0)
    const tufts = new THREE.InstancedMesh(tuftGeo, grassMat, tuftCount)
    tufts.castShadow = false
    tufts.receiveShadow = true
    const m4 = new THREE.Matrix4(), q4 = new THREE.Quaternion(), s4 = new THREE.Vector3(), p4 = new THREE.Vector3(), e4 = new THREE.Euler()
    const col = new THREE.Color()
    let ti = 0
    for (const [cx, cz, rx, rz] of patches) {
      const blob = new THREE.Shape()
      for (let i = 0; i <= 28; i++) {
        const a = (i / 28) * Math.PI * 2, k = 1 + (rand() - 0.5) * 0.18
        const x = cx + Math.cos(a) * rx * k, z = cz + Math.sin(a) * rz * k
        if (i === 0) blob.moveTo(x, -z)
        else blob.lineTo(x, -z)
      }
      const under = put(geo(new THREE.ShapeGeometry(blob)), mat("#6a3a1c"), 0, 0.01, 0, scene, false)
      under.rotation.x = -Math.PI / 2
      const n = Math.round(rx * rz * 9)
      for (let i = 0; i < n; i++) {
        const a = rand() * Math.PI * 2, d = Math.sqrt(rand()) * 0.95
        p4.set(cx + Math.cos(a) * rx * d, 0, cz + Math.sin(a) * rz * d)
        q4.setFromEuler(e4.set(0, rand() * Math.PI * 2, 0))
        const sc = 0.75 + rand() * 0.65 - d * 0.25
        s4.set(sc, sc * (0.8 + rand() * 0.5), sc)
        tufts.setMatrixAt(ti, m4.compose(p4, q4, s4))
        tufts.setColorAt(ti, col.set(GRASS[Math.floor(rand() * GRASS.length)]))
        ti++
      }
    }
    scene.add(tufts)
    keep(tufts)

    // leaves and pebbles scattered on the pavers
    const leafCount = 240
    const leaves = new THREE.InstancedMesh(geo(new THREE.BoxGeometry(0.16, 0.02, 0.1)), mat("#ffffff"), leafCount)
    const LEAF = ["#a8261c", "#c44a22", "#8a2a1f", "#d6782e"]
    for (let i = 0; i < leafCount; i++) {
      const a = rand() * Math.PI * 2, d = Math.sqrt(rand())
      p4.set(Math.cos(a) * 15 * d, 0.012, Math.sin(a) * 10 * d)
      q4.setFromEuler(e4.set(0, rand() * Math.PI, 0))
      leaves.setMatrixAt(i, m4.compose(p4, q4, s4.set(1, 1, 1)))
      leaves.setColorAt(i, col.set(LEAF[i % LEAF.length]))
    }
    leaves.receiveShadow = true
    scene.add(leaves)
    keep(leaves)
    const pebbles = new THREE.InstancedMesh(geo(new THREE.IcosahedronGeometry(0.13, 0)), mat("#e9dcff", true), 34)
    for (let i = 0; i < 34; i++) {
      const a = rand() * Math.PI * 2, d = 0.35 + Math.sqrt(rand()) * 0.65
      p4.set(Math.cos(a) * 14 * d, 0.04, Math.sin(a) * 9.5 * d)
      q4.setFromEuler(e4.set(rand(), rand(), rand()))
      const sc = 0.6 + rand() * 0.8
      pebbles.setMatrixAt(i, m4.compose(p4, q4, s4.set(sc, sc * 0.7, sc)))
    }
    pebbles.castShadow = false
    pebbles.receiveShadow = true
    scene.add(pebbles)
    keep(pebbles)

    /* ---------- props: trees, lanterns, benches, stairs ---------- */
    const carProps: number[][] = []
    const landscape = createLandscape(scene, carProps)
    const countryside = createCountryside(scene, landscape.grass)
    for (const mesh of landscape.instances) keep(mesh)
    const statics = landscape.colliders.map(({ center, half }) => tbBox(center, half, 0, TB_PROP))
    // High-definition 512px botanical leaf texture + matching bump map for courtyard coral & ochre trees!
    const courtyardLeafTex = canvasTex(512, (c) => {
      const r = tbRng(97)
      c.fillStyle = "#b5b0aa"
      c.fillRect(0, 0, 512, 512)
      const layers = [
        { count: 280, col: "#cfc9c2", rMin: 11, rMax: 18 },
        { count: 340, col: "#e6e1da", rMin: 9, rMax: 15 },
        { count: 300, col: "#fcf9f2", rMin: 7, rMax: 13 },
      ]
      for (const layer of layers) {
        for (let i = 0; i < layer.count; i++) {
          const x = r() * 512, y = r() * 512
          const len = layer.rMin + r() * (layer.rMax - layer.rMin)
          const wid = len * (0.48 + r() * 0.16)
          const ang = r() * Math.PI * 2
          for (const ox of [-512, 0, 512]) for (const oy of [-512, 0, 512]) {
            if (x + ox < -24 || x + ox > 536 || y + oy < -24 || y + oy > 536) continue
            c.save(); c.translate(x + ox, y + oy); c.rotate(ang)
            c.fillStyle = layer.col
            c.beginPath(); c.moveTo(-len, 0); c.quadraticCurveTo(0, -wid, len, 0); c.quadraticCurveTo(0, wid, -len, 0); c.fill()
            c.strokeStyle = "rgba(95,78,72,0.28)"; c.lineWidth = 1.1; c.stroke()
            c.strokeStyle = "rgba(130,108,98,0.3)"; c.beginPath(); c.moveTo(-len * 0.78, 0); c.lineTo(len * 0.72, 0); c.stroke()
            c.restore()
          }
        }
      }
    })
    const courtyardLeafBump = canvasTex(512, (b) => {
      const r = tbRng(97)
      b.fillStyle = "#303030"
      b.fillRect(0, 0, 512, 512)
      const layers = [
        { count: 280, col: "#767676", rMin: 11, rMax: 18 },
        { count: 340, col: "#b8b8b8", rMin: 9, rMax: 15 },
        { count: 300, col: "#f0f0f0", rMin: 7, rMax: 13 },
      ]
      for (const layer of layers) {
        for (let i = 0; i < layer.count; i++) {
          const x = r() * 512, y = r() * 512
          const len = layer.rMin + r() * (layer.rMax - layer.rMin)
          const wid = len * (0.48 + r() * 0.16)
          const ang = r() * Math.PI * 2
          for (const ox of [-512, 0, 512]) for (const oy of [-512, 0, 512]) {
            if (x + ox < -24 || x + ox > 536 || y + oy < -24 || y + oy > 536) continue
            b.save(); b.translate(x + ox, y + oy); b.rotate(ang)
            b.fillStyle = layer.col
            b.beginPath(); b.moveTo(-len, 0); b.quadraticCurveTo(0, -wid, len, 0); b.quadraticCurveTo(0, wid, -len, 0); b.fill()
            b.restore()
          }
        }
      }
    })
    courtyardLeafTex.wrapS = courtyardLeafTex.wrapT = THREE.RepeatWrapping
    courtyardLeafTex.repeat.set(2.4, 2.4)
    courtyardLeafBump.colorSpace = THREE.NoColorSpace
    courtyardLeafBump.wrapS = courtyardLeafBump.wrapT = THREE.RepeatWrapping
    courtyardLeafBump.repeat.set(2.4, 2.4)
    const leafMats = new Map<string, THREE.MeshStandardMaterial>()
    const leafMat = (hex: string) => {
      let m = leafMats.get(hex)
      if (!m) {
        m = keep(new THREE.MeshStandardMaterial({
          color: hex,
          map: courtyardLeafTex,
          bumpMap: courtyardLeafBump,
          bumpScale: 0.13,
          roughness: 0.84,
        })) as THREE.MeshStandardMaterial
        leafMats.set(hex, m)
      }
      return m
    }
    const tree = (x: number, z: number, s: number, hue: string[]) => {
      const g = new THREE.Group()
      // Sculpted warm bark trunk rooted firmly below pavers + natural split branch
      put(geo(new THREE.CylinderGeometry(0.13 * s, 0.24 * s, 1.95 * s, 9)), mat("#5b2d1f"), 0, 0.88 * s, 0, g)
      const branch = put(geo(new THREE.CylinderGeometry(0.06 * s, 0.11 * s, 0.85 * s, 7)), mat("#663424"), 0.24 * s, 1.52 * s, 0.08 * s, g)
      branch.rotation.z = -0.58
      // Painterly textured organic multi-cluster canopy (cohesive with countryside trees!)
      const blobs: Array<[number, number, number, number, number]> = [
        [0, 2.34, 0, 0.96, 0.82],
        [0.64, 2.02, 0.2, 0.7, 0.78],
        [-0.62, 2.06, -0.14, 0.74, 0.8],
        [0.08, 2.86, -0.16, 0.7, 0.76],
        [-0.18, 1.98, 0.54, 0.62, 0.78],
        [0.4, 2.48, -0.42, 0.6, 0.75],
        [-0.42, 2.52, 0.34, 0.58, 0.76],
        [0.24, 2.18, 0.54, 0.52, 0.72],
        [-0.24, 2.7, -0.4, 0.5, 0.74],
      ]
      blobs.forEach(([bx, by, bz, br, sy], i) => {
        const m = put(geo(new THREE.SphereGeometry(br * s, 11, 9)), leafMat(hue[i % hue.length]), bx * s, by * s, bz * s, g)
        m.scale.set(1.06, sy, 0.96 + (i % 3) * 0.06)
        m.rotation.set(rand() * 0.6, rand() * Math.PI, rand() * 0.4)
      })
      g.position.set(x, 0, z)
      scene.add(g)
      carProps.push([x, z, 0.35 * s])
      statics.push(tbBox([x, 0.85 * s, z], [0.24 * s, 0.85 * s, 0.24 * s], 0, TB_PROP))
    }
    const CORAL = ["#ff6a4d", "#f2553f", "#ff8457"], OCHRE = ["#e98b35", "#d27228", "#f3a043"]
    tree(-11.6, -6.4, 1.05, CORAL)
    tree(-7.8, -9.6, 0.9, OCHRE)
    tree(9.6, -8.8, 1.1, OCHRE)
    tree(12.4, -3.2, 0.85, CORAL)
    tree(-13.2, 3.2, 0.9, OCHRE)
    tree(13.0, 4.6, 0.95, CORAL)

    const glow = keep(new THREE.MeshBasicMaterial({ color: "#ffd57a" })) as THREE.MeshBasicMaterial
    const lanternLights: THREE.PointLight[] = []
    const lantern = (x: number, z: number, light: boolean) => {
      const g = new THREE.Group()
      const dark = mat("#3a1d2a")
      put(chunk(0.18, 1.7, 0.18, 0.04), dark, 0, 0.85, 0, g)
      put(chunk(0.5, 0.08, 0.5, 0.03), dark, 0, 1.72, 0, g)
      put(chunk(0.32, 0.42, 0.32, 0.03), glow, 0, 1.98, 0, g, false)
      for (const [px, pz] of [[-0.19, -0.19], [0.19, -0.19], [-0.19, 0.19], [0.19, 0.19]]) put(chunk(0.06, 0.48, 0.06, 0.015), dark, px, 1.98, pz, g)
      const cap = put(geo(new THREE.ConeGeometry(0.38, 0.28, 4)), dark, 0, 2.36, 0, g)
      cap.rotation.y = Math.PI / 4
      if (light) {
        const l = new THREE.PointLight("#ffb257", 5, 6, 2)
        l.position.set(0, 1.98, 0)
        g.add(l)
        lanternLights.push(l)
      }
      g.position.set(x, 0, z)
      scene.add(g)
      carProps.push([x, z, 0.2])
      statics.push(tbBox([x, 0.85, z], [0.1, 0.85, 0.1], 0, TB_PROP))
    }
    lantern(-8.6, -3.2, true)
    lantern(8.7, -3.6, false)
    lantern(-8.9, 4.4, false)
    lantern(9.0, 3.9, true)
    lantern(-2.9, -7.0, false)

    const bench = (x: number, z: number, yaw: number) => {
      const g = new THREE.Group()
      const wood = mat("#c8693a"), iron = mat("#3a1d2a")
      for (let i = 0; i < 3; i++) put(chunk(2.2, 0.08, 0.17, 0.03), wood, 0, 0.5, -0.2 + i * 0.2, g)
      for (let i = 0; i < 2; i++) put(chunk(2.2, 0.16, 0.07, 0.03), wood, 0, 0.78 + i * 0.22, -0.36, g).rotation.x = -0.12
      for (const sx of [-0.9, 0.9]) {
        put(chunk(0.08, 0.5, 0.62, 0.02), iron, sx, 0.25, 0, g)
        put(chunk(0.08, 0.55, 0.08, 0.02), iron, sx, 0.78, -0.37, g)
      }
      g.position.set(x, 0, z)
      g.rotation.y = yaw
      scene.add(g)
      for (const dx of [-0.8, 0, 0.8]) carProps.push([x + Math.cos(yaw) * dx, z - Math.sin(yaw) * dx, 0.35])
      statics.push(Object.assign(tbBox([x, 0.45, z], [1.1, 0.45, 0.4], 0, TB_PROP), { q: tbYaw(yaw) }))
    }
    bench(-0.6, -7.4, 0)
    bench(10.4, 0.2, -Math.PI / 2 + 0.15)

    const stone = mat("#e07a63"), stoneDark = mat("#c45f4e")
    for (let i = 0; i < 4; i++) put(chunk(3.4, 0.26, 0.9, 0.05), i % 2 ? stoneDark : stone, -9.5, 0.13 + i * 0.26, -10.4 - i * 0.62)
    for (const sx of [-11.35, -7.65]) put(chunk(0.34, 1.25, 3.1, 0.06), stoneDark, sx, 0.62, -11.3)
    for (let i = 0; i < 4; i++) put(chunk(3.4, 0.26, 0.9, 0.05), i % 2 ? stoneDark : stone, 6.5, 0.13 + i * 0.26, -10.6 - i * 0.62)
    for (const sx of [4.65, 8.35]) put(chunk(0.34, 1.25, 3.1, 0.06), stoneDark, sx, 0.62, -11.5)
    // The old shoreline and stairs now lie inside the drivable map.
    for (let x = -16; x <= 16; x += 0.5) carProps.push([x, -13.2, 0.4])
    for (const x of [-9.5, 6.5]) {
      for (let dx = -1.7; dx <= 1.8; dx += 0.5) carProps.push([x + dx, -10.4, 0.43])
    }

    const bodies: TbBody[] = []
    const linked: { body: TbBody; mesh: THREE.Object3D }[] = []

    /* ---------- freestanding toy letters ---------- */
    const font = new Font(helvetikerBold)
    const letterMaterials = [mat("#fbeeff"), mat("#b596ff")]
    const letters = Array.from(WORD, (character) => {
      const geometry = geo(new THREE.ExtrudeGeometry(font.generateShapes(character, 1.95), {
        depth: 0.42,
        bevelEnabled: true,
        bevelThickness: 0.07,
        bevelSize: 0.04,
        bevelSegments: 3,
        curveSegments: 10,
      }))
      geometry.center()
      const half = geometry.boundingBox!.getSize(new THREE.Vector3()).multiplyScalar(0.5)
      const mesh = new THREE.Mesh(geometry, letterMaterials)
      mesh.name = character
      mesh.castShadow = mesh.receiveShadow = true
      scene.add(mesh)
      return { mesh, half }
    })

    const letterGap = 0.18
    const wordWidth = letters.reduce((width, { half }) => width + 2 * half.x, 0) + (letters.length - 1) * letterGap
    let left = -wordWidth / 2
    letters.forEach(({ mesh, half }, i) => {
      const stagger = i % 2 === 0 ? 1 : -1
      const body = tbBox([left + half.x, half.y, stagger * 0.1], [half.x, half.y, half.z], 2.2, TB_LETTER, stagger * 0.04, true)
      bodies.push(body)
      linked.push({ body, mesh })
      left += 2 * half.x + letterGap
    })

    /* ---------- crates ---------- */
    const crateTex = canvasTex(128, (c) => {
      c.fillStyle = "#e08a45"
      c.fillRect(0, 0, 128, 128)
      c.fillStyle = "#f2a35c"
      for (let i = 0; i < 4; i++) c.fillRect(16, 16 + i * 25, 96, 20)
      c.strokeStyle = "#9c4a24"
      c.lineWidth = 16
      c.strokeRect(8, 8, 112, 112)
      c.lineWidth = 12
      c.beginPath()
      c.moveTo(14, 114)
      c.lineTo(114, 14)
      c.stroke()
    })
    const crateMat = keep(new THREE.MeshStandardMaterial({ map: crateTex, roughness: 0.85 })) as THREE.MeshStandardMaterial
    const CS = 0.74
    const crateGeo = geo(new THREE.BoxGeometry(CS, CS, CS))
    const crate = (x: number, y: number, z: number, yaw: number) => {
      const mesh = put(crateGeo, crateMat, x, y, z)
      const body = tbBox([x, y, z], [CS / 2, CS / 2, CS / 2], 0.9, TB_CRATE, yaw, true)
      bodies.push(body)
      linked.push({ body, mesh })
    }
    const h0 = CS / 2
    crate(-3.9, h0, 2.3, 0.1)
    crate(-3.1, h0, 2.3, -0.05)
    crate(-3.5, h0 * 3 + 0.002, 2.3, 0.3)
    crate(3.3, h0, 2.0, 0.15)
    crate(4.15, h0, 2.15, -0.1)
    crate(-8.8, h0, 0.6, 0.6)
    crate(8.7, h0, 0.9, -0.3)
    for (const l of linked) { l.mesh.position.set(l.body.p[0], l.body.p[1], l.body.p[2]); l.mesh.quaternion.set(l.body.q[0], l.body.q[1], l.body.q[2], l.body.q[3]) }

    /* ---------- the toy car ---------- */
    const carRoot = new THREE.Group()
    const carBody = new THREE.Group()
    carRoot.add(carBody)
    const cleanYellow = new THREE.Color("#ffc21f")
    const mudTint = new THREE.Color("#7a5c3e")
    const yellow = keep(new THREE.MeshStandardMaterial({ color: "#ffc21f", roughness: 0.82 })) as THREE.MeshStandardMaterial
    const cream = mat("#fff2da"), ink = mat("#2a1730"), tyre = mat("#2b1d2d")
    const brakeLampMat = keep(new THREE.MeshStandardMaterial({ color: "#b82828", emissive: "#7a1010", roughness: 0.5 })) as THREE.MeshStandardMaterial
    const reverseLampMat = keep(new THREE.MeshBasicMaterial({ color: "#5e534a" })) as THREE.MeshBasicMaterial
    const leftSigMat = keep(new THREE.MeshBasicMaterial({ color: "#734a1c" })) as THREE.MeshBasicMaterial
    const rightSigMat = keep(new THREE.MeshBasicMaterial({ color: "#734a1c" })) as THREE.MeshBasicMaterial
    put(chunk(1.16, 0.4, 1.9, 0.13), yellow, 0, 0.47, 0, carBody)
    put(chunk(0.96, 0.44, 0.98, 0.13), cream, 0, 0.86, -0.18, carBody)
    put(chunk(0.99, 0.24, 0.64, 0.06), ink, 0, 0.9, -0.15, carBody, false)
    put(chunk(0.82, 0.24, 0.1, 0.03), ink, 0, 0.9, 0.29, carBody, false)
    put(chunk(1.22, 0.16, 0.2, 0.06), ink, 0, 0.32, 0.95, carBody)
    put(chunk(1.22, 0.16, 0.2, 0.06), ink, 0, 0.32, -0.95, carBody)
    put(chunk(0.46, 0.05, 0.9, 0.02), mat("#ff5a3c"), 0, 0.68, 0.38, carBody, false)
    for (const sx of [-0.36, 0.36]) {
      put(chunk(0.2, 0.12, 0.06, 0.02), glow, sx, 0.5, 0.96, carBody, false)
      put(chunk(0.18, 0.1, 0.06, 0.02), brakeLampMat, sx, 0.5, -0.96, carBody, false)
      put(chunk(0.1, 0.07, 0.05, 0.015), reverseLampMat, sx * 0.55, 0.47, -0.96, carBody, false)
      const sigMat = sx > 0 ? leftSigMat : rightSigMat
      put(chunk(0.09, 0.09, 0.06, 0.015), sigMat, sx * 1.44, 0.5, 0.95, carBody, false)
      put(chunk(0.09, 0.09, 0.06, 0.015), sigMat, sx * 1.44, 0.5, -0.95, carBody, false)
    }
    put(geo(new THREE.CylinderGeometry(0.018, 0.018, 0.6, 5)), ink, 0.32, 1.35, -0.45, carBody, false)
    const ball = put(geo(new THREE.IcosahedronGeometry(0.08, 1)), mat("#ff5a3c", true), 0.32, 1.66, -0.45, carBody, false)
    const wheelGeo = geo(new THREE.CylinderGeometry(0.29, 0.29, 0.26, 14))
    wheelGeo.rotateZ(Math.PI / 2)
    const hubGeo = geo(new THREE.CylinderGeometry(0.12, 0.12, 0.28, 8))
    hubGeo.rotateZ(Math.PI / 2)
    const wheels: THREE.Group[] = [], steerers: THREE.Group[] = []
    for (const [wx, wz] of [[-0.6, 0.62], [0.6, 0.62], [-0.6, -0.62], [0.6, -0.62]]) {
      const pivot = new THREE.Group()
      pivot.position.set(wx, 0.29, wz)
      const spin = new THREE.Group()
      put(wheelGeo, tyre, 0, 0, 0, spin)
      put(hubGeo, cream, 0, 0, 0, spin, false)
      pivot.add(spin)
      carRoot.add(pivot)
      wheels.push(spin)
      if (wz > 0) steerers.push(pivot)
    }
    scene.add(carRoot)

    const living = createToyboxLivingWorld(scene)
    for (const obs of living.staticObstacles) carProps.push(obs)

    const car: TbCar = { x: 0, z: TB_LOOP.cz + TB_LOOP.rz, yaw: Math.PI / 2, speed: 0, steer: 0, yawRate: 0 }
    const carPhys = tbBox([car.x, 0.46, car.z], [0.6, 0.38, 1.0], 0, TB_CAR_KIND)
    const world = tbWorld(bodies, statics, carPhys)
    const sound = createSoundscape()
    soundRef.current = sound
    sound.setMusic(musicPreference.current)
    world.groundHeight = driveHeight
    world.waterLevel = waterLevel
    const climate = createClimate()
    const applyAtmosphere = createAtmosphere(scene, {
      sun, hemisphere: hemi, sunDirection: SUN_DIR, lanterns: lanternLights,
      car: carRoot, pavers, asphalt: landscape.asphalt, cobble: landscape.cobble, grass: landscape.grass,
    }, tbRng(319), () => sound.playThunder())
    const normal = new THREE.Vector3(), planeNormal = new THREE.Vector3(0, 0, 1)

    /* ---------- tap target marker ---------- */
    const markerMat = keep(new THREE.MeshBasicMaterial({ color: CREAM, transparent: true, opacity: 0, depthWrite: false })) as THREE.MeshBasicMaterial
    const marker = new THREE.Mesh(geo(new THREE.RingGeometry(0.34, 0.5, 32)), markerMat)
    marker.rotation.x = -Math.PI / 2
    marker.position.y = 0.03
    scene.add(marker)

    /* ---------- explosions ---------- */
    const scorchTex = canvasTex(256, (c) => {
      const r = tbRng(11)
      const blot = (x: number, y: number, rad: number, a: number) => {
        const g = c.createRadialGradient(x, y, 0, x, y, rad)
        g.addColorStop(0, "rgba(18,8,10," + a + ")")
        g.addColorStop(0.6, "rgba(28,10,12," + a * 0.75 + ")")
        g.addColorStop(1, "rgba(28,10,12,0)")
        c.fillStyle = g
        c.beginPath()
        c.arc(x, y, rad, 0, Math.PI * 2)
        c.fill()
      }
      blot(128, 128, 92, 0.92)
      for (let i = 0; i < 14; i++) {
        const a = r() * Math.PI * 2, d = 40 + r() * 50
        blot(128 + Math.cos(a) * d, 128 + Math.sin(a) * d, 16 + r() * 26, 0.7)
      }
      c.strokeStyle = "rgba(18,8,10,0.55)"
      c.lineCap = "round"
      for (let i = 0; i < 18; i++) {
        const a = r() * Math.PI * 2, d0 = 60 + r() * 20, d1 = d0 + 20 + r() * 34
        c.lineWidth = 3 + r() * 5
        c.beginPath()
        c.moveTo(128 + Math.cos(a) * d0, 128 + Math.sin(a) * d0)
        c.lineTo(128 + Math.cos(a) * d1, 128 + Math.sin(a) * d1)
        c.stroke()
      }
    })
    const scorchGeo = geo(new THREE.PlaneGeometry(1, 1))
    const lobeGeo = geo(new THREE.IcosahedronGeometry(1, 3))
    const emberGeo = geo(new THREE.BoxGeometry(0.15, 0.1, 0.15))
    const puffGeo = geo(new THREE.IcosahedronGeometry(1, 1))
    type Boom = {
      t: number
      c: THREE.Vector3
      fire: THREE.Group
      lobes: { mesh: THREE.Mesh; o: THREE.Vector3; r: number }[]
      smoke: { mesh: THREE.Mesh; o: THREE.Vector3; r: number }[]
      fireMat: THREE.ShaderMaterial
      smokeMat: THREE.ShaderMaterial
      scorch: THREE.Mesh
      scorchMat: THREE.MeshBasicMaterial
      embers: THREE.InstancedMesh
      emberMat: THREE.MeshStandardMaterial
      ember: { p: THREE.Vector3; v: THREE.Vector3; r: THREE.Euler; w: THREE.Vector3; down: boolean }[]
      puffs: { mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial; ph: number }[]
      fireGone: boolean
    }
    const booms: Boom[] = []
    const fireMaterial = (burn: number) =>
      keep(new THREE.ShaderMaterial({
        vertexShader: FIRE_VERT,
        fragmentShader: FIRE_FRAG,
        uniforms: { uT: { value: 0 }, uBurn: { value: burn }, uFlash: { value: 1 }, uC: { value: new THREE.Vector3() } },
      })) as THREE.ShaderMaterial
    let boomSeed = 1
    const boom = (at: TbV, power: number) => {
      const r = tbRng(boomSeed++)
      const c = new THREE.Vector3(at[0], driveHeight(at[0], at[2]), at[2])
      const fireMat = fireMaterial(0), smokeMat = fireMaterial(1.25)
      fireMat.uniforms.uC.value.copy(c)
      smokeMat.uniforms.uC.value.copy(c)
      const fire = new THREE.Group()
      fire.position.set(c.x, c.y + 1.05, c.z)
      scene.add(fire)
      const lobes: Boom["lobes"] = []
      for (let i = 0; i < 10; i++) {
        const a = r() * Math.PI * 2, el = (r() - 0.3) * 1.2, d = i === 0 ? 0 : 0.45 + r() * 0.5
        const o = new THREE.Vector3(Math.cos(a) * Math.cos(el) * d, Math.sin(el) * d * 0.8 + (i === 0 ? 0.1 : 0), Math.sin(a) * Math.cos(el) * d)
        const mesh = new THREE.Mesh(lobeGeo, fireMat)
        mesh.position.copy(o)
        fire.add(mesh)
        lobes.push({ mesh, o, r: i === 0 ? 0.95 : 0.5 + r() * 0.35 })
      }
      const smoke: Boom["smoke"] = []
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2 + r()
        const o = new THREE.Vector3(Math.cos(a) * 0.55, 0.4 + r() * 0.5, Math.sin(a) * 0.55)
        const mesh = new THREE.Mesh(lobeGeo, smokeMat)
        mesh.scale.setScalar(0.001)
        mesh.position.copy(o)
        fire.add(mesh)
        smoke.push({ mesh, o, r: 0.5 + r() * 0.3 })
      }
      const scorchMat = keep(new THREE.MeshBasicMaterial({ map: scorchTex, transparent: true, depthWrite: false, opacity: 0, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 })) as THREE.MeshBasicMaterial
      const scorch = new THREE.Mesh(scorchGeo, scorchMat)
      scorch.quaternion.setFromUnitVectors(planeNormal, surfaceNormal(c.x, c.z, normal))
      scorch.rotateZ(r() * Math.PI * 2)
      scorch.position.set(c.x, c.y + 0.06 + booms.length * 0.001, c.z)
      scorch.scale.setScalar(0.001)
      scorch.renderOrder = 1
      scene.add(scorch)
      const emberMat = keep(new THREE.MeshStandardMaterial({ color: "#2b1714", emissive: "#ff8a24", emissiveIntensity: 2.2, roughness: 0.9 })) as THREE.MeshStandardMaterial
      const N = 18
      const embers = new THREE.InstancedMesh(emberGeo, emberMat, N)
      embers.castShadow = true
      const ember: Boom["ember"] = []
      for (let i = 0; i < N; i++) {
        const a = r() * Math.PI * 2, up = 4 + r() * 6, out = 2 + r() * 5
        ember.push({
          p: new THREE.Vector3(c.x, c.y + 0.8, c.z),
          v: new THREE.Vector3(Math.cos(a) * out, up, Math.sin(a) * out),
          r: new THREE.Euler(r() * 3, r() * 3, r() * 3),
          w: new THREE.Vector3((r() - 0.5) * 14, (r() - 0.5) * 14, (r() - 0.5) * 14),
          down: false,
        })
      }
      scene.add(embers)
      const puffs: Boom["puffs"] = []
      for (let i = 0; i < 4; i++) {
        const pm = keep(new THREE.MeshBasicMaterial({ color: "#4a3438", transparent: true, opacity: 0, depthWrite: false })) as THREE.MeshBasicMaterial
        const mesh = new THREE.Mesh(puffGeo, pm)
        mesh.visible = false
        scene.add(mesh)
        puffs.push({ mesh, mat: pm, ph: i / 4 })
      }
      booms.push({ t: 0, c, fire, lobes, smoke, fireMat, smokeMat, scorch, scorchMat, embers, emberMat, ember, puffs, fireGone: false })
      // the blast itself
      tbExplode(world, [c.x, c.y + 0.4, c.z], 4.4, 4.5 + power * 0.6, boomSeed * 31)
      if (!still) shake = Math.min(0.45, 0.12 + power * 0.03)
      if (booms.length > 14) {
        // keep the yard from filling up forever: the oldest scorch fades out of the record
        const old = booms.shift()
        if (old) { scene.remove(old.scorch, old.embers); old.embers.dispose() }
      }
    }
    const updateBooms = (dt: number) => {
      let flashI = 0
      for (const b of booms) {
        b.t += dt
        const f = tbFireball(b.t)
        if (!b.fireGone) {
          b.fireMat.uniforms.uT.value = b.t
          b.fireMat.uniforms.uBurn.value = f.burn
          b.fireMat.uniforms.uFlash.value = f.flash
          b.smokeMat.uniforms.uT.value = b.t
          const S = 1.7 * f.scale
          for (let i = 0; i < b.lobes.length; i++) {
            const L = b.lobes[i]
            const wob = 1 + 0.07 * Math.sin(b.t * 9 + i * 1.7)
            L.mesh.scale.setScalar(Math.max(0.001, S * L.r * wob))
            L.mesh.position.copy(L.o).multiplyScalar(S)
          }
          for (let i = 0; i < b.smoke.length; i++) {
            const L = b.smoke[i]
            const rise = Math.max(0, b.t - 0.8) * 1.6
            L.mesh.scale.setScalar(Math.max(0.001, 0.95 * L.r * f.smoke))
            const k = 0.35 + 0.75 * f.smoke
            L.mesh.position.set(L.o.x * k, L.o.y * k + 0.3 + rise * 0.8, L.o.z * k)
          }
          if (f.done) {
            b.fireGone = true
            scene.remove(b.fire)
            b.fireMat.dispose()
            b.smokeMat.dispose()
          }
          flashI = Math.max(flashI, b.t < 1.2 ? Math.max(f.flash, 0.55 * f.scale * (1 - f.burn)) : 0)
          if (flashI > 0 && b.t < 1.2) flash.position.set(b.c.x, b.c.y + 1.8, b.c.z)
        }
        // the scorch spreads under the fireball, then stays
        const sc = 3.4 * (0.55 + 0.45 * tbClamp((b.t - 0.35) / 0.8))
        b.scorch.scale.setScalar(b.t < 0.35 ? 0.001 : sc)
        b.scorchMat.opacity = tbClamp((b.t - 0.35) / 0.5)
        // embers: thrown, land, cool and stay
        let moving = false
        for (let i = 0; i < b.ember.length; i++) {
          const e = b.ember[i]
          if (!e.down) {
            moving = true
            e.v.y -= TB.g * dt
            e.p.addScaledVector(e.v, dt)
            e.r.x += e.w.x * dt
            e.r.y += e.w.y * dt
            e.r.z += e.w.z * dt
            const floor = driveHeight(e.p.x, e.p.z) + 0.06
            if (e.p.y < floor) { e.p.y = floor; e.down = true; e.r.x = 0; e.r.z = 0 }
          }
          q4.setFromEuler(e.r)
          b.embers.setMatrixAt(i, m4.compose(e.p, q4, s4.set(1, 1, 1)))
        }
        if (moving || b.t < 4) b.embers.instanceMatrix.needsUpdate = true
        b.emberMat.emissiveIntensity = 2.2 * Math.max(0, 1 - b.t / 3.5)
        // a few lazy puffs of smoke off the scorch for a while
        for (const p of b.puffs) {
          const life = b.t - 1.0 - p.ph * 1.2
          const alive = life > 0 && b.t < 8
          p.mesh.visible = alive
          if (!alive) continue
          const u = (life % 2.4) / 2.4
          p.mesh.position.set(b.c.x + Math.sin(p.ph * 9 + life) * 0.3, b.c.y + 0.3 + u * 2.2, b.c.z + Math.cos(p.ph * 7) * 0.3)
          p.mesh.scale.setScalar(0.25 + u * 0.55)
          p.mat.opacity = 0.55 * Math.sin(Math.PI * u) * tbClamp((8 - b.t) / 2)
        }
      }
      flash.intensity = flashI * 90
      flash.visible = flash.intensity > 0.05
    }

    /* ---------- camera ---------- */
    const camera = new THREE.PerspectiveCamera(30, 1, 0.5, 220)
    const HOME = new THREE.Vector3(0, 0.6, 0.2)
    const camTarget = HOME.clone()
    const camGoal = new THREE.Vector3()
    const EL = (46 * Math.PI) / 180
    let YAWC = (10 * Math.PI) / 180
    let dist = 18
    let shake = 0
    let W = 1, H = 1
    const probeCam = new THREE.PerspectiveCamera()
    const ndcCar = new THREE.Vector3()
    const fit = () => {
      W = Math.max(1, root.clientWidth)
      H = Math.max(1, root.clientHeight)
      renderer.setSize(W, H, false)
      camera.aspect = W / H
      // Face the yard squarely in portrait.
      YAWC = (tbClamp((camera.aspect - 0.8) * 1.5) * 10 * Math.PI) / 180
      const tanH = Math.tan((camera.fov * Math.PI) / 360) * camera.aspect
      // Keep the demo loop in frame, with extra room in portrait.
      const span = 2 * (TB_LOOP.rx + (camera.aspect < 1.2 ? 1.3 : TB_CAR.radius))
      dist = Math.max(14, span / (2 * tanH))
      camera.far = dist * 4 + 60
      camera.updateProjectionMatrix()
      probeCam.copy(camera)
      const fog = scene.fog as THREE.Fog
      fog.near = dist * 1.05
      fog.far = dist * 2.6 + 20
      const half = Math.max(15, dist * 0.56)
      const sc = sun.shadow.camera
      sc.left = sc.bottom = -half
      sc.right = sc.top = half
      sc.near = 1
      sc.far = 74
      sc.updateProjectionMatrix()
    }
    fit()
    /* ---------- camera modes (Toybox default + Chase + Hood + Orbit + Photo Mode) ---------- */
    let camMode = 0
    let isPhotoMode = false
    let photoFovVal = 34
    let orbitYaw = 0.55
    let orbitPitch = 0.42
    let orbitDist = 11.5
    let draggingOrbit = false
    let lastDragX = 0, lastDragY = 0
    const chasePos = new THREE.Vector3()
    const chaseLook = new THREE.Vector3()
    const chaseDesiredPos = new THREE.Vector3()
    const chaseDesiredLook = new THREE.Vector3()
    const hoodOffset = new THREE.Vector3()
    const hoodLook = new THREE.Vector3()
    let chaseInit = false

    const setCamFov = (fov: number) => {
      if (Math.abs(camera.fov - fov) > 0.05) {
        camera.fov = fov
        camera.updateProjectionMatrix()
      }
    }

    const placeCamera = (dt: number, t: number) => {
      if (isPhotoMode || camMode === 3) {
        // Free Orbit / Photo Mode camera circling the yellow toy car
        setCamFov(isPhotoMode ? photoFovVal : 40)
        const targetY = carRoot.position.y + 0.75
        camTarget.set(car.x, targetY, car.z)
        const cp = Math.cos(orbitPitch)
        const desiredX = camTarget.x + Math.sin(orbitYaw) * cp * orbitDist
        const desiredZ = camTarget.z + Math.cos(orbitYaw) * cp * orbitDist
        const desiredY = Math.max(driveHeight(desiredX, desiredZ) + 0.85, camTarget.y + Math.sin(orbitPitch) * orbitDist)
        camera.position.set(desiredX, desiredY, desiredZ)
        camera.lookAt(camTarget)
      } else if (camMode === 1) {
        // Dynamic Chase Cam with speed FOV expansion
        const spdNorm = tbClamp(Math.abs(car.speed) / TB_CAR.max)
        setCamFov(46 + spdNorm * 9)
        const backDist = 6.2 + spdNorm * 0.9
        const desiredX = car.x - Math.sin(car.yaw) * backDist
        const desiredZ = car.z - Math.cos(car.yaw) * backDist
        const desiredY = Math.max(driveHeight(desiredX, desiredZ) + 1.0, carRoot.position.y + 2.55)
        chaseDesiredPos.set(desiredX, desiredY, desiredZ)
        chaseDesiredLook.set(car.x + Math.sin(car.yaw) * 4.2, carRoot.position.y + 0.85, car.z + Math.cos(car.yaw) * 4.2)
        if (!chaseInit || dt <= 0) {
          chasePos.copy(chaseDesiredPos)
          chaseLook.copy(chaseDesiredLook)
          chaseInit = true
        } else {
          chasePos.lerp(chaseDesiredPos, tbDamp(dt, 0.14))
          chaseLook.lerp(chaseDesiredLook, tbDamp(dt, 0.1))
        }
        camTarget.copy(chaseLook)
        camera.position.copy(chasePos)
        camera.lookAt(chaseLook)
      } else if (camMode === 2) {
        // Hood Cam looking over the yellow hood & red racing stripe
        setCamFov(56 + tbClamp(Math.abs(car.speed) / TB_CAR.max) * 6)
        hoodOffset.set(0, 1.06, 0.22).applyQuaternion(carRoot.quaternion).add(carRoot.position)
        hoodLook.set(0, 0.86, 10).applyQuaternion(carRoot.quaternion).add(carRoot.position)
        camTarget.copy(hoodLook)
        camera.position.copy(hoodOffset)
        camera.lookAt(hoodLook)
      } else {
        // Default: Iconic Toybox Drive World isometric/angled overhead view
        setCamFov(30)
        const fx = tbClamp((camera.aspect - 0.6) * 0.5, 0.08, 0.45)
        const follow = tbSmooth((Math.hypot(car.x, car.z) - 7) / 9)
        const viewDistance = dist * (1 + 0.48 * follow)
        camGoal.set(
          HOME.x + (car.x - HOME.x) * THREE.MathUtils.lerp(fx, 1, follow),
          HOME.y + carRoot.position.y,
          HOME.z + (car.z - HOME.z) * THREE.MathUtils.lerp(0.45, 1, follow),
        )
        // keep the car itself comfortably inside the frame
        probeCam.position.set(camGoal.x + Math.sin(YAWC) * Math.cos(EL) * viewDistance, camGoal.y + Math.sin(EL) * viewDistance, camGoal.z + Math.cos(YAWC) * Math.cos(EL) * viewDistance)
        probeCam.lookAt(camGoal)
        probeCam.updateMatrixWorld()
        ndcCar.set(car.x, carRoot.position.y + 0.5, car.z).project(probeCam)
        camGoal.z += Math.max(0, -0.62 - ndcCar.y) * dist * 0.35 - Math.max(0, ndcCar.y - 0.7) * dist * 0.35
        camGoal.x += Math.max(0, ndcCar.x - 0.78) * dist * 0.4 - Math.max(0, -0.78 - ndcCar.x) * dist * 0.4
        if (dt > 0) camTarget.lerp(camGoal, tbDamp(dt, 0.6))
        camera.position.set(
          camTarget.x + Math.sin(YAWC) * Math.cos(EL) * viewDistance,
          camTarget.y + Math.sin(EL) * viewDistance,
          camTarget.z + Math.cos(YAWC) * Math.cos(EL) * viewDistance,
        )
        camera.lookAt(camTarget)
      }
      if (shake > 0.001 && !isPhotoMode) {
        camera.position.x += Math.sin(t * 61) * shake
        camera.position.y += Math.sin(t * 47 + 1) * shake * 0.7
        shake *= Math.exp(-dt / 0.22)
      }
      sun.target.position.copy(camTarget)
      sun.position.copy(camTarget).addScaledVector(SUN_DIR, 40)
    }
    placeCamera(0, 0)

    /* ---------- vehicle mode, lighting & feature state ---------- */
    let drivetrainMode: DrivetrainMode = "4WD"
    let tireCompound: TireCompound = "A/T"
    let highBeams = false
    let leftSignal = false
    let rightSignal = false
    let hazardLights = false
    let mudLevel = 0.04
    let currentStation: StationKind = "none"
    let highSpeedArmed = false

    const applyDrivetrain = (m: DrivetrainMode) => {
      drivetrainMode = m
      setDrivetrain(m)
      pushToast(`Drivetrain: ${m}`)
    }
    const applyCompound = (c: TireCompound) => {
      tireCompound = c
      setCompound(c)
      pushToast(`Tires: ${c}`)
    }
    const doHorn = () => {
      sound.unlock()
      sound.playHorn()
      if (living.triggerHorn(car.x, car.z)) {
        sound.playBirdScatter()
        pushToast("Flock startled!")
      }
    }
    const doResetCar = () => {
      const nr = nearestRoad(car.x, car.z)
      const pt = nr.distanceSq < 180 ** 2 ? roadTarget(nr.index, 0) : new THREE.Vector3(0, 0, TB_LOOP.cz + TB_LOOP.rz)
      const nxt = roadTarget(nr.index, 2)
      car.x = pt.x
      car.z = pt.z
      car.yaw = nr.distanceSq < 180 ** 2 ? Math.atan2(nxt.x - pt.x, nxt.z - pt.z) : Math.PI / 2
      car.speed = 0
      car.steer = 0
      car.yawRate = 0
      tapGoal = null
      pushToast("Car reset to road")
    }
    const applyQuality = (q: QualityPreset) => {
      setQuality(q)
      const cap = q === "Low" ? 1.0 : q === "Medium" ? 1.2 : q === "High" ? 1.35 : 2.0
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, cap))
      const sm = q === "Low" ? 512 : q === "Ultra" ? 2048 : 1024
      if (sun.shadow.mapSize.x !== sm) {
        sun.shadow.mapSize.set(sm, sm)
        sun.shadow.map?.dispose()
        sun.shadow.map = null
      }
      fit()
      pushToast(`Quality: ${q}`)
    }

    controlsRef.current = {
      cycleCamera() {
        camMode = (camMode + 1) % CAM_MODES.length
        chaseInit = false
        setCamIndex(camMode)
        pushToast(`Camera: ${CAM_MODES[camMode]}`)
        kick()
      },
      togglePhoto() {
        isPhotoMode = !isPhotoMode
        setPhotoMode(isPhotoMode)
        if (isPhotoMode) {
          orbitYaw = car.yaw + 0.65
          orbitPitch = 0.36
          orbitDist = 10.5
        }
        placeCamera(0, clock)
        renderer.render(scene, camera)
        kick()
      },
      setPhotoFov(fov: number) {
        photoFovVal = fov
        setPhotoFov(fov)
        placeCamera(0, clock)
        renderer.render(scene, camera)
      },
      capturePng() {
        renderer.render(scene, camera)
        const a = document.createElement("a")
        a.download = `toybox-drive-${Date.now()}.png`
        a.href = canvas.toDataURL("image/png")
        a.click()
        pushToast("Photo saved!")
      },
      setPhase(idx: number) {
        climate.setPhase(idx)
        setPhaseSel(DAY_PHASES[idx] ?? "Morning")
        applyAtmosphere(climate, 0, still, dist, highBeams)
        renderer.render(scene, camera)
        kick()
      },
      setWeather(w: Weather | "Auto") {
        setWeatherSel(w)
        if (w === "Auto") {
          climate.autoWeather = true
        } else {
          climate.setWeather(w, true)
        }
        kick()
      },
      setTimeScale(sc: number) {
        climate.timeScale = sc
        setTimeScale(sc)
        kick()
      },
      setDrivetrain: applyDrivetrain,
      setCompound: applyCompound,
      setQuality: applyQuality,
      triggerHorn: doHorn,
      resetCar: doResetCar,
    }

    /* ---------- input ---------- */
    let hover = false
    const active = () => root.contains(document.activeElement) || (hover && (document.activeElement === document.body || document.activeElement === null))
    const DRIVE = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "KeyW", "KeyA", "KeyS", "KeyD", "Space"]
    const keys = new Map<string, string>()
    const fingers = new Map<number, HTMLButtonElement>()
    const buttonCode = (target: EventTarget | null) => target instanceof HTMLButtonElement ? target.dataset.drive : undefined
    const onKeyDown = (e: KeyboardEvent) => {
      if (!active()) return
      if (e.target instanceof HTMLElement && (e.target.tagName === "TEXTAREA" || e.target.tagName === "SELECT")) return
      if (e.code === "Escape") {
        if (isPhotoMode) controlsRef.current?.togglePhoto()
        else if (showSettingsRef.current) toggleSettings(false)
        return
      }
      if (!e.repeat) {
        if (e.code === "KeyH") { doHorn(); return }
        if (e.code === "KeyC" && !isPhotoMode) { controlsRef.current?.cycleCamera(); return }
        if (e.code === "KeyP") { controlsRef.current?.togglePhoto(); return }
        if (e.code === "KeyT") {
          const order: DrivetrainMode[] = ["2WD", "4WD", "LOCK"]
          applyDrivetrain(order[(order.indexOf(drivetrainMode) + 1) % order.length])
          return
        }
        if (e.code === "KeyL") {
          highBeams = !highBeams
          pushToast(highBeams ? "High Beams ON" : "High Beams OFF")
          return
        }
        if (e.code === "KeyQ") { leftSignal = !leftSignal; if (leftSignal) { rightSignal = false; hazardLights = false }; return }
        if (e.code === "KeyE") { rightSignal = !rightSignal; if (rightSignal) { leftSignal = false; hazardLights = false }; return }
        if (e.code === "KeyX") { hazardLights = !hazardLights; if (hazardLights) { leftSignal = false; rightSignal = false }; return }
        if (e.code === "KeyR" && !isPhotoMode) { doResetCar(); return }
        if (e.code === "KeyM") { toggleMap(); return }
        if (e.code === "KeyO" && !isPhotoMode) { toggleSettings(); return }
        if (e.code === "F3") { e.preventDefault(); togglePerf(); return }
        if (e.code === "Digit1" && currentStation === "garage") { applyCompound("Street"); return }
        if (e.code === "Digit2" && currentStation === "garage") { applyCompound("A/T"); return }
        if (e.code === "Digit3" && currentStation === "garage") { applyCompound("M/T"); return }
        if (e.code === "KeyF") {
          sound.unlock()
          if (currentStation === "wash") {
            living.startWash()
            pushToast("High-pressure wash started!")
          } else if (currentStation === "garage") {
            mudLevel = 0
            pushToast("Tuned & sparkling clean!")
          } else if (currentStation === "trial") {
            const res = living.toggleTrial()
            pushToast(res === "started" ? "Time Trial started! Head to Summit & West Bridge!" : "Time Trial cancelled")
          }
          return
        }
      }
      const code = (e.code === "Space" || e.code === "Enter") ? (buttonCode(e.target) ?? (e.code === "Space" ? "Space" : undefined)) : e.code
      if (!code || !DRIVE.includes(code)) return
      sound.unlock()
      e.preventDefault()
      keys.set(e.code, code)
      lastInput = clock
      tapGoal = null
      kick()
    }
    const onKeyUp = (e: KeyboardEvent) => { keys.delete(e.code) }
    const releaseFinger = (e: PointerEvent) => {
      const button = fingers.get(e.pointerId)
      fingers.delete(e.pointerId)
      if (button && !Array.from(fingers.values()).includes(button)) delete button.dataset.held
      if (down?.id === e.pointerId) down = null
      draggingOrbit = false
    }
    const onBlur = () => {
      keys.clear()
      for (const button of fingers.values()) delete button.dataset.held
      fingers.clear()
      down = null
      draggingOrbit = false
    }
    const onEnter = () => { hover = true }
    const onLeave = () => { hover = false; if (!root.contains(document.activeElement)) keys.clear() }
    let down: { id: number; x: number; y: number; t: number } | null = null
    const ray = new THREE.Raycaster(), ndc = new THREE.Vector2()
    let tapGoal: THREE.Vector3 | null = null
    let via: { x: number; z: number }[] = []
    const onDown = (e: PointerEvent) => {
      sound.unlock()
      if (e.target instanceof HTMLButtonElement && buttonCode(e.target)) {
        e.preventDefault()
        e.target.setPointerCapture(e.pointerId)
        e.target.dataset.held = ""
        fingers.set(e.pointerId, e.target)
        tapGoal = null
        down = null
        lastInput = clock
        kick()
      } else if (e.target === canvas) {
        down = { id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now() }
        if (isPhotoMode || camMode === 3) {
          draggingOrbit = true
          lastDragX = e.clientX
          lastDragY = e.clientY
        }
      }
    }
    const onMove = (e: PointerEvent) => {
      if (!draggingOrbit) return
      orbitYaw -= (e.clientX - lastDragX) * 0.007
      orbitPitch = tbClamp(orbitPitch + (e.clientY - lastDragY) * 0.005, 0.12, 1.25)
      lastDragX = e.clientX
      lastDragY = e.clientY
      if (isPhotoMode) {
        placeCamera(0, clock)
        renderer.render(scene, camera)
      }
    }
    const onWheel = (e: WheelEvent) => {
      if (!isPhotoMode && camMode !== 3) return
      orbitDist = tbClamp(orbitDist + Math.sign(e.deltaY) * 0.9, 4.5, 28)
      if (isPhotoMode) {
        placeCamera(0, clock)
        renderer.render(scene, camera)
      }
    }
    const onUp = (e: PointerEvent) => {
      sound.unlock()
      draggingOrbit = false
      if (fingers.has(e.pointerId)) { releaseFinger(e); return }
      const d = down
      if (d?.id !== e.pointerId) return
      down = null
      if (isPhotoMode || !d || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 10 || performance.now() - d.t > 600) return
      const r = root.getBoundingClientRect()
      ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1)
      ray.setFromCamera(ndc, camera)
      const hit = ray.intersectObjects([ground, landscape.roadMesh, ...landscape.branchMeshes, ...countryside.floors], false)[0]?.point
      if (hit) {
        tapGoal = hit
        via = crossingWaypoints(car.x, car.z, hit.x, hit.z)
        lastInput = clock
        kick()
      }
    }
    window.addEventListener("keydown", onKeyDown)
    window.addEventListener("keyup", onKeyUp)
    window.addEventListener("blur", onBlur)
    root.addEventListener("pointerenter", onEnter)
    root.addEventListener("pointerleave", onLeave)
    root.addEventListener("pointerdown", onDown)
    root.addEventListener("pointermove", onMove)
    root.addEventListener("pointerup", onUp)
    root.addEventListener("wheel", onWheel, { passive: true })
    root.addEventListener("pointercancel", releaseFinger)
    root.addEventListener("lostpointercapture", releaseFinger)

    /* ---------- loop ---------- */
    const IDLE = 4
    let clock = 0
    let lastInput = -IDLE
    let lastBoom = -10
    let roll = 0, pitch = 0, prevSpeed = 0, bob = 0, bobV = 0
    let smoothFwdSlope = 0, smoothRightSlope = 0, lastCaveEnclosure = 0
    let hudTick = 0, minimapTick = 0.1, fpsSmooth = 60
    let prevBrakeLit = false, prevRevLit = false, prevLeftLit = false, prevRightLit = false

    const drawMinimap = () => {
      const mc = minimapRef.current
      if (!mc || !showMapRef.current) return
      const g = mc.getContext("2d")
      if (!g) return
      const S = mc.width, H2 = S / 2, sc = H2 / 86
      g.clearRect(0, 0, S, S)
      g.save()
      g.beginPath()
      g.arc(H2, H2, H2 - 1, 0, Math.PI * 2)
      g.clip()
      g.fillStyle = "rgba(42, 18, 56, 0.86)"
      g.fillRect(0, 0, S, S)

      // Rotate map around car heading so car always faces UP
      const az = Math.atan2(Math.sin(car.yaw), -Math.cos(car.yaw))
      g.translate(H2, H2)
      g.rotate(-az)

      // Red courtyard rectangle
      g.fillStyle = "rgba(229, 64, 44, 0.72)"
      g.fillRect((-16 - car.x) * sc, (-13 - car.z) * sc, 32 * sc, 26 * sc)

      // Turquoise river polyline
      g.strokeStyle = "#56b4d3"
      g.lineWidth = 3.8
      g.beginPath()
      for (let rx = -100; rx <= 100; rx += 5) {
        const rz = nearestRiver(rx, -20)
        if (rx === -100) g.moveTo((rx - car.x) * sc, (rz - car.z) * sc)
        else g.lineTo((rx - car.x) * sc, (rz - car.z) * sc)
      }
      g.stroke()

      // Branching roads (asphalt in cream, cobblestone/rocky stone in slate-stone, gravel trails in warm tan)
      for (const br of BRANCH_ROADS) {
        g.strokeStyle =
          br.surface === "asphalt"
            ? "rgba(255, 243, 228, 0.82)"
            : br.surface === "cobble"
              ? "rgba(204, 198, 190, 0.88)"
              : "rgba(232, 194, 146, 0.78)"
        g.lineWidth = br.surface === "gravel" ? 1.8 : 2.15
        g.beginPath()
        for (let i = 0; i < br.points.length; i += 2) {
          const p = br.points[i]
          const px = (p.x - car.x) * sc, pz = (p.z - car.z) * sc
          if (i === 0) g.moveTo(px, pz)
          else g.lineTo(px, pz)
        }
        g.stroke()
      }

      // Main highway loop
      g.strokeStyle = "rgba(255, 243, 228, 0.88)"
      g.lineWidth = 2.4
      g.beginPath()
      for (let i = 0; i < HIGHWAY_POINTS.length; i += 2) {
        const p = HIGHWAY_POINTS[i]
        const px = (p.x - car.x) * sc, pz = (p.z - car.z) * sc
        if (i === 0) g.moveTo(px, pz)
        else g.lineTo(px, pz)
      }
      g.closePath()
      g.stroke()

      // Landmarks (Lookout, Cave, Town Square, Farmstead) & Station markers
      const dots: Array<[number, number, string]> = [
        [living.lookout.x, living.lookout.z, "#ff4238"],
        [living.cave.x, living.cave.z, "#b694ff"],
        [living.town.x, living.town.z, "#6ee7b7"],
        [living.farm.x, living.farm.z, "#f59e0b"],
        ...living.stations.map((s): [number, number, string] => [s.x, s.z, s.id === "wash" ? "#58c4dd" : s.id === "garage" ? "#ffc21f" : "#ff6a4d"]),
      ]
      for (const [dx, dz, col] of dots) {
        g.fillStyle = col
        g.beginPath()
        g.arc((dx - car.x) * sc, (dz - car.z) * sc, 3.1, 0, Math.PI * 2)
        g.fill()
      }
      g.restore()

      // Yellow car chevron centered pointing UP
      g.fillStyle = "#ffc21f"
      g.beginPath()
      g.moveTo(H2, H2 - 6)
      g.lineTo(H2 + 4.5, H2 + 4.5)
      g.lineTo(H2, H2 + 2)
      g.lineTo(H2 - 4.5, H2 + 4.5)
      g.closePath()
      g.fill()
    }

    const sceneryBodies = new WeakMap<ReturnType<typeof countryside.colliders>[number], TbBody>()
    let onTour = false, terrainRevision = -1, puddleWet = 0
    const update = (dt: number, elapsed = dt) => {
      const simDt = isPhotoMode ? 0 : dt
      const simElapsed = isPhotoMode ? 0 : elapsed
      clock += simDt
      climate.advance(simElapsed)
      countryside.stream(car.x, car.z)
      if (terrainRevision !== countryside.revision) {
        terrainRevision = countryside.revision
        const nearbyStatics = countryside.colliders().map(prop => {
          let body = sceneryBodies.get(prop)
          if (!body) {
            body = tbBox(prop.center, prop.half, 0, TB_PROP)
            sceneryBodies.set(prop, body)
          }
          return body
        })
        world.statics = statics.concat(nearbyStatics)
      }
      const road = nearestRoad(car.x, car.z)
      const anyRoad = nearestAnyRoad(car.x, car.z)
      const courtyard = Math.abs(car.x) <= 16 && Math.abs(car.z) <= 13
      const onBranchOrMain = anyRoad.distanceSq <= anyRoad.halfWidth ** 2
      const onAsphalt = courtyard || (onBranchOrMain && anyRoad.surface === "asphalt")
      const onCobble = !onAsphalt && onBranchOrMain && anyRoad.surface === "cobble"
      const onGravelRoad = !onAsphalt && !onCobble && onBranchOrMain
      const offRoad = !onAsphalt && !onCobble
      const depth = waterDepth(car.x, car.z)
      const immersion = tbSmooth(depth / 1.6)
      const handbrake = keys.has("Space")
      const compoundGrip = tireCompound === "Street"
        ? (offRoad || climate.snow > 0.35 ? 0.80 : 1.06)
        : tireCompound === "M/T"
          ? (offRoad || depth > 0 || climate.snow > 0.35 ? 1.28 : 0.92)
          : (offRoad ? 1.05 : 0.98)
      const driveGrip = drivetrainMode === "LOCK"
        ? (offRoad || depth > 0 || climate.snow > 0.25 ? 1.22 : 1.0)
        : drivetrainMode === "2WD"
          ? (offRoad ? 0.88 : 1.02)
          : 1.04
      const surfaceGrip = onAsphalt ? 1 : onCobble ? 0.96 : onGravelRoad ? 0.92 : 0.86
      const grip = tbClamp(climate.grip * surfaceGrip * (1 - immersion * 0.23 - puddleWet * 0.08) * compoundGrip * driveGrip * (handbrake ? 0.56 : 1), 0.28, 1.25)
      const manual = keys.size > 0 || fingers.size > 0
      const kd = (a: string, b: string) => {
        for (const code of keys.values()) if (code === a || code === b) return 1
        for (const button of fingers.values()) if (button.dataset.drive === a) return 1
        return 0
      }
      let throttle = kd("ArrowUp", "KeyW") - kd("ArrowDown", "KeyS")
      let turn = kd("ArrowLeft", "KeyA") - kd("ArrowRight", "KeyD")
      if (handbrake) throttle = 0
      if (manual) lastInput = clock
      if (!manual && tapGoal && !isPhotoMode) {
        const target = via[0] ?? tapGoal
        const d = Math.hypot(target.x - car.x, target.z - car.z)
        if (d < 0.8) {
          if (via.length) via.shift()
          else tapGoal = null
        } else [throttle, turn] = tbSteerTo(car, target.x, target.z, Math.min(8.5 * grip, 2 + d * 1.2))
        lastInput = clock
      } else if (!manual && !still && !isPhotoMode && clock - lastInput > IDLE && road.distanceSq < 24 ** 2) {
        if (!courtyard || (clock - lastInput > 20 && Math.abs(car.x) < 2 && car.z > 3 && Math.sin(car.yaw) > 0.8)) onTour = true
        if (onTour) {
          const p = roadTarget(road.index)
          ;[throttle, turn] = tbSteerTo(car, p.x, p.z, 5.4 * grip)
        } else {
          const [tx, tz] = tbLoopTarget(car.x, car.z)
          ;[throttle, turn] = tbSteerTo(car, tx, tz, TB_LOOP.cruise * grip)
        }
      }
      if (manual || tapGoal) onTour = false
      const oldX = car.x, oldZ = car.z, oldY = driveHeight(oldX, oldZ)
      surfaceNormal(oldX, oldZ, normal)
      const grade = -(normal.x * Math.sin(car.yaw) + normal.z * Math.cos(car.yaw)) / normal.y
      if (simDt > 0) {
        // Playful redline lift-off exhaust pop
        if (car.speed > 7.4 && throttle > 0.5) highSpeedArmed = true
        if (highSpeedArmed && throttle <= 0 && car.speed > 5.2) {
          highSpeedArmed = false
          living.triggerBackfire(car.x, driveHeight(car.x, car.z), car.z, car.yaw)
          sound.playBackfire()
        }
        tbDrive(car, throttle, turn, simDt, grip, grade * (1 - 0.65 * immersion), (onAsphalt ? 1 : onCobble ? 1.05 : onGravelRoad ? 1.18 : 1.45) * (handbrake ? 2.4 : 1))
        if (handbrake && Math.abs(car.speed) > 1.2) {
          car.yaw += turn * Math.sign(car.speed) * simDt * 1.25
        }
        if (depth > 0) {
          car.speed *= Math.exp(-simDt * (drivetrainMode === "LOCK" ? 1.4 : 2.1) * immersion)
          const drift = simDt * immersion * 0.46
          car.x += drift
          car.z += drift * (nearestRiver(oldX + 0.5, oldZ) - nearestRiver(oldX - 0.5, oldZ))
        }
        tbConfine(car, carProps)
        countryside.near(car.x, car.z, circles => tbConfine(car, circles))
      }

      const y = driveHeight(car.x, car.z) + immersion * 0.24
      surfaceNormal(car.x, car.z, normal)
      const forwardSlope = -(normal.x * Math.sin(car.yaw) + normal.z * Math.cos(car.yaw)) / normal.y
      const rightSlope = -(normal.x * Math.cos(car.yaw) - normal.z * Math.sin(car.yaw)) / normal.y
      const slopeDamp = simDt > 0 ? tbDamp(simDt, 0.055) : 1
      smoothFwdSlope += (forwardSlope - smoothFwdSlope) * slopeDamp
      smoothRightSlope += (rightSlope - smoothRightSlope) * slopeDamp
      carRoot.position.set(car.x, y, car.z)
      carRoot.rotation.set(-Math.atan(smoothFwdSlope), car.yaw, Math.atan(smoothRightSlope), "YXZ")

      // the car is a kinematic box in the physics world (zero per-frame array allocations!)
      carPhys.p[0] = car.x; carPhys.p[1] = y + 0.46; carPhys.p[2] = car.z
      carPhys.q[0] = carRoot.quaternion.x; carPhys.q[1] = carRoot.quaternion.y; carPhys.q[2] = carRoot.quaternion.z; carPhys.q[3] = carRoot.quaternion.w
      if (simDt > 0) {
        carPhys.v[0] = (car.x - oldX) / simDt
        carPhys.v[1] = (driveHeight(car.x, car.z) - oldY) / simDt
        carPhys.v[2] = (car.z - oldZ) / simDt
      } else {
        carPhys.v[0] = carPhys.v[1] = carPhys.v[2] = 0
      }
      carPhys.w[0] = 0; carPhys.w[1] = car.yawRate; carPhys.w[2] = 0
      world.carJ[0] = 0; world.carJ[1] = 0; world.carJ[2] = 0
      world.grip = climate.grip
      world.crash = null
      const speed0 = car.speed
      if (simDt > 0) tbStep(world, simDt)
      const crash = world.crash as TbWorld["crash"]
      const jf = (world.carJ[0] * Math.sin(car.yaw) + world.carJ[2] * Math.cos(car.yaw)) / TB_CAR.mass
      if (jf !== 0) car.speed = car.speed > 0 ? Math.max(car.speed * 0.2, car.speed + jf) : Math.min(car.speed * 0.2, car.speed + jf)
      if (crash && clock - lastBoom > 1.0) {
        lastBoom = clock
        boom(crash.p, crash.speed)
        car.speed = -Math.sign(speed0 || 1) * Math.min(3.5, Math.abs(speed0) * 0.4 + 1.5)
        bobV += 6
      }

      for (const l of linked) {
        l.mesh.position.set(l.body.p[0], l.body.p[1], l.body.p[2])
        l.mesh.quaternion.set(l.body.q[0], l.body.q[1], l.body.q[2], l.body.q[3])
      }

      // car pose, wheels, working lamps, mud accumulation & springy toy body
      for (const w of wheels) w.rotation.x += (car.speed * simDt) / 0.29
      for (const s of steerers) s.rotation.y = car.steer
      const acc = simDt > 0 ? (car.speed - prevSpeed) / simDt : 0
      prevSpeed = car.speed
      roll += (tbClamp(-car.speed * car.yawRate * 0.009, -0.085, 0.085) - roll) * tbDamp(simDt, 0.14)
      pitch += (tbClamp(-acc * 0.005, -0.065, 0.065) - pitch) * tbDamp(simDt, 0.16)
      carBody.rotation.set(pitch, 0, roll)
      bobV += (-bob * 140 - bobV * 9 - acc * 0.4) * simDt
      bob += bobV * simDt
      ball.position.set(0.32 + tbClamp(bob, -0.3, 0.3) * 0.25, 1.66, -0.45 - tbClamp(bob, -0.3, 0.3) * 0.2)

      // Working brake, reverse & blinking turn-signal lamps (only update material colors on state change!)
      const brakingNow = handbrake || (throttle < -0.1 && car.speed > 0.3) || (throttle > 0.1 && car.speed < -0.3)
      const reversingNow = car.speed < -0.15
      if (brakingNow !== prevBrakeLit) {
        prevBrakeLit = brakingNow
        brakeLampMat.emissiveIntensity = brakingNow ? 2.4 : 0.65
        brakeLampMat.color.set(brakingNow ? "#ff3b30" : "#b82828")
      }
      if (reversingNow !== prevRevLit) {
        prevRevLit = reversingNow
        reverseLampMat.color.set(reversingNow ? "#fff9e6" : "#5e534a")
      }
      const blinkOn = Math.sin(clock * 8.5) > 0
      const leftLit = blinkOn && (leftSignal || hazardLights)
      const rightLit = blinkOn && (rightSignal || hazardLights)
      if (leftLit !== prevLeftLit) {
        prevLeftLit = leftLit
        leftSigMat.color.set(leftLit ? "#ffb703" : "#614222")
      }
      if (rightLit !== prevRightLit) {
        prevRightLit = rightLit
        rightSigMat.color.set(rightLit ? "#ffb703" : "#614222")
      }

      if (tapGoal) {
        marker.position.set(tapGoal.x, tapGoal.y + 0.04, tapGoal.z)
        marker.quaternion.setFromUnitVectors(planeNormal, surfaceNormal(tapGoal.x, tapGoal.z, normal))
        markerMat.opacity = 0.75
        marker.scale.setScalar(1 + 0.12 * Math.sin(clock * 6))
      } else markerMat.opacity *= Math.exp(-simDt / 0.15)
      marker.visible = markerMat.opacity > 0.01

      if (simDt > 0) updateBooms(simDt)
      const caveLights = lastCaveEnclosure > 0.22
      const lampLevel = applyAtmosphere(climate, simElapsed, still, dist, highBeams || caveLights)
      const nature = countryside.update(simElapsed, car.x, car.z, depth, car.speed, climate.rain, lampLevel, still)
      puddleWet = nature.wet

      const carSlip = tbClamp(Math.abs(car.yawRate) * Math.abs(car.speed) * 0.08 + (handbrake ? 0.85 : 0))
      const livingEv = living.update({
        dt: simDt,
        elapsed: simElapsed,
        carX: car.x,
        carY: y,
        carZ: car.z,
        carYaw: car.yaw,
        carSpeed: car.speed,
        carSlip,
        offRoad,
        snow: climate.snow,
        rain: climate.rain,
        waterDepth: depth,
        puddleWet,
        night: lampLevel,
        headlightsOn: highBeams || lampLevel > 0.25 || caveLights,
        wind: nature.wind,
        reduced: still,
        frozen: isPhotoMode,
        handbrake,
        elevatedCam: camMode === 0 && !isPhotoMode,
      })
      lastCaveEnclosure = livingEv.caveEnclosure
      if (simDt > 0) tbConfine(car, livingEv.trafficObstacles)
      currentStation = livingEv.station
      if (livingEv.birdsStartled) sound.playBirdScatter()
      if (livingEv.trafficHonk) sound.playHorn()
      if (livingEv.bridgeCreak) sound.playBridgeCreak()
      if (livingEv.trialFinishedSec !== null) {
        pushToast(`Circuit Complete: ${livingEv.trialFinishedSec.toFixed(1)}s!`)
      }

      // Dynamic mud accumulation off-road & rinsing in river, rain, or Wash Canopy
      if (simDt > 0) {
        if (livingEv.washRinsing) mudLevel = Math.max(0, mudLevel - simDt * 0.42)
        else if (depth > 0.08) mudLevel = Math.max(0, mudLevel - simDt * (0.18 + Math.abs(car.speed) * 0.04))
        else if (climate.rain > 0.35) mudLevel = Math.max(0, mudLevel - simDt * 0.04)
        else if (offRoad && Math.abs(car.speed) > 1.2) mudLevel = Math.min(1, mudLevel + simDt * Math.abs(car.speed) * 0.008)
        yellow.color.copy(cleanYellow).lerp(mudTint, mudLevel * 0.58)
        yellow.roughness = 0.82 + mudLevel * 0.14
      }

      let scrape = 0
      for (const body of bodies) {
        if (body.kind !== TB_CRATE || body.asleep) continue
        const distance = Math.hypot(body.p[0] - car.x, body.p[2] - car.z)
        if (distance < 12 && tbBottom(body) < driveHeight(body.p[0], body.p[2]) + 0.08) {
          scrape = Math.max(scrape, Math.hypot(body.v[0], body.v[2]) / (1 + distance * 0.48))
        }
      }
      const biome = sampleBiome(car.x, car.z)
      sound.mix(
        nature.wind,
        riverDistance(car.x, car.z),
        depth,
        puddleWet,
        car.speed,
        scrape,
        Math.hypot(world.carJ[0], world.carJ[1], world.carJ[2]),
        throttle,
        carSlip,
        livingEv.caveEnclosure,
        lampLevel,
        biome.dominant,
      )
      const zoneName =
        livingEv.caveEnclosure > 0.35
          ? "Granite Cave"
          : Math.hypot(car.x - living.town.x, car.z - living.town.z) < 18
            ? "Town Square"
            : Math.hypot(car.x - living.farm.x, car.z - living.farm.z) < 14
              ? "Meadow Farm"
              : biome.dominant[0].toUpperCase() + biome.dominant.slice(1)
      const label = climate.phase + " · " + climate.weather + " · " + zoneName
      if (conditionsRef.current && conditionsRef.current.textContent !== label) conditionsRef.current.textContent = label
      placeCamera(dt, clock)
      // Throttle 2D Canvas minimap redraw to 20 Hz (saves ~75% Canvas2D CPU time at 90 FPS!)
      minimapTick += Math.max(dt, 0.016)
      if (minimapTick >= 0.05) {
        minimapTick = 0
        drawMinimap()
      }

      // Throttled HUD & telemetry sync (~12 Hz)
      hudTick += Math.max(dt, 0.016)
      if (elapsed > 0) fpsSmooth += (Math.min(240, 1 / Math.max(0.001, elapsed)) - fpsSmooth) * 0.1
      if (hudTick >= 0.085) {
        hudTick = 0
        const spdKmh = Math.round(Math.abs(car.speed) * 6.8)
        const gear = car.speed < -0.15 ? "R" : spdKmh < 2 ? "N" : String(Math.min(5, 1 + Math.floor(spdKmh / 14)))
        setPhaseSel(climate.phase)
        setHud({
          speedKmh: spdKmh,
          gear,
          mudPct: Math.round(mudLevel * 100),
          highBeams,
          leftSig: leftSignal,
          rightSig: rightSignal,
          hazard: hazardLights,
          inWater: depth > 0.08,
          prompt: livingEv.stationPrompt,
          trialActive: livingEv.trialActive,
          trialSeconds: livingEv.trialSeconds,
          trialCheckpoint: livingEv.trialCheckpoint,
        })
        if (showPerfRef.current) {
          setPerf({
            fps: Math.round(fpsSmooth),
            calls: renderer.info.render.calls,
            tris: renderer.info.render.triangles,
          })
        }
      }
    }

    let raf = 0
    let last = performance.now()
    let onScreen = true
    let calm = 0
    const settled = () =>
      Math.abs(car.speed) < 0.01 && !keys.size && !fingers.size && !tapGoal && !countryside.pending && booms.every((b) => b.t > 9) && bodies.every((b) => b.asleep) && camTarget.distanceTo(camGoal) < 0.002 && shake < 0.001
    // Capture hook for frame-by-frame review, only when the host page opts in before mount.
    const probe = (window as unknown as { __tbProbe?: boolean }).__tbProbe
      ? { car, world, booms, climate, countryside, sound, paused: false, step: (ms: number) => { for (let t = 0; t < ms - 1e-6; t += 1000 / 60) update(1 / 60); renderer.render(scene, camera); return canvas.toDataURL("image/jpeg", 0.92) } }
      : null
    if (probe) (canvas as unknown as { __tb: unknown }).__tb = probe
    const frame = (now: number) => {
      raf = 0
      if (!onScreen || document.hidden) return
      if (probe && probe.paused) { last = now; raf = requestAnimationFrame(frame); return }
      const elapsed = Math.max(0, (now - last) / 1000)
      last = now
      update(Math.min(0.05, elapsed), elapsed)
      renderer.render(scene, camera)
      // Parked reduced-motion scenes only wake once a second for light and weather.
      if (still && settled()) {
        if (++calm > 3) { idleTimer = window.setTimeout(() => { idleTimer = 0; raf = requestAnimationFrame(frame) }, 1000); return }
      } else calm = 0
      raf = requestAnimationFrame(frame)
    }
    let idleTimer = 0
    function kick() {
      window.clearTimeout(idleTimer)
      if (raf || !onScreen || document.hidden) return
      last = performance.now()
      calm = 0
      raf = requestAnimationFrame(frame)
    }
    const io = new IntersectionObserver(([entry]) => {
      onScreen = entry.isIntersecting
      sound.setVisible(onScreen && !document.hidden)
      if (onScreen) kick()
      else { window.clearTimeout(idleTimer); cancelAnimationFrame(raf); raf = 0 }
    })
    io.observe(root)
    const onVis = () => {
      sound.setVisible(onScreen && !document.hidden)
      if (document.hidden) { onBlur(); window.clearTimeout(idleTimer); cancelAnimationFrame(raf); raf = 0 } else kick()
    }
    document.addEventListener("visibilitychange", onVis)
    const ro = new ResizeObserver(() => { fit(); placeCamera(0, clock); renderer.render(scene, camera); kick() })
    ro.observe(root)
    update(0)
    renderer.render(scene, camera)
    kick()

    return () => {
      window.clearTimeout(idleTimer)
      cancelAnimationFrame(raf)
      io.disconnect()
      ro.disconnect()
      document.removeEventListener("visibilitychange", onVis)
      window.removeEventListener("keydown", onKeyDown)
      window.removeEventListener("keyup", onKeyUp)
      window.removeEventListener("blur", onBlur)
      root.removeEventListener("pointerenter", onEnter)
      root.removeEventListener("pointerleave", onLeave)
      root.removeEventListener("pointerdown", onDown)
      root.removeEventListener("pointermove", onMove)
      root.removeEventListener("pointerup", onUp)
      root.removeEventListener("wheel", onWheel)
      root.removeEventListener("pointercancel", releaseFinger)
      root.removeEventListener("lostpointercapture", releaseFinger)
      if (toastTimer.current) window.clearTimeout(toastTimer.current)
      controlsRef.current = null
      sound.dispose()
      soundRef.current = null
      living.dispose()
      countryside.dispose()
      for (const b of booms) { if (!b.fireGone) { b.fireMat.dispose(); b.smokeMat.dispose() } b.embers.dispose() }
      scene.traverse((o) => {
        const m = o as THREE.Mesh
        if (m.geometry) m.geometry.dispose()
        const mm = m.material as THREE.Material | THREE.Material[] | undefined
        if (Array.isArray(mm)) mm.forEach((x) => x.dispose())
        else if (mm) mm.dispose()
      })
      for (const x of trash) x.dispose()
      renderer.dispose()
      renderer.forceContextLoss()
      canvas.remove()
    }
  }, [pushToast, toggleMap, togglePerf, toggleSettings])

  return (
    <div
      ref={rootRef}
      className={cn("tb-root", className)}
      tabIndex={0}
      role="region"
      aria-label={`Toybox Drive World with ${WORD} in 3D letters. Drive the car with the arrow keys or WASD, or tap the ground.`}
      style={{
        height,
        background: GROUND,
        color: CREAM,
        ["--tb-bg" as string]: GROUND,
        ["--tb-cream" as string]: CREAM,
        ["--tb-plum" as string]: PLUM,
        ["--tb-font" as string]: FONT,
        ["--tb-g" as string]: "clamp(16px, 2.6vw, 36px)",
      }}
      data-audit-noscroll=""
    >
      <style>{TB_CSS}</style>
      <div ref={glRef} className="tb-gl" aria-hidden="true" />
      <span ref={conditionsRef} className="tb-conditions" />

      {showMap && !photoMode && (
        <canvas ref={minimapRef} width={126} height={126} className="tb-minimap" aria-label="World minimap" />
      )}
      {showPerf && (
        <div className="tb-perf" style={{ top: showMap && !photoMode ? "calc(var(--tb-g) + 176px)" : "calc(var(--tb-g) + 40px)" }}>
          <div>FPS: {perf.fps}</div>
          <div>Draw Calls: {perf.calls}</div>
          <div>Triangles: {(perf.tris / 1000).toFixed(1)}k</div>
        </div>
      )}

      <div className="tb-center-stack">
        {hud.trialActive && (
          <div className="tb-pill">
            Circuit Trial · {hud.trialSeconds.toFixed(1)}s · {hud.trialCheckpoint}/2
          </div>
        )}
        {toast && <div className="tb-toast">{toast}</div>}
      </div>

      {!photoMode && (
        <div className="tb-top-actions">
          <button type="button" className="tb-btn" onClick={() => controlsRef.current?.cycleCamera()} title="Switch Camera (C)">
            Cam: {CAM_MODES[camIndex]}
          </button>
          <button type="button" className="tb-btn" data-active={showMap} onClick={() => toggleMap()} title="Toggle Minimap (M)">
            Map
          </button>
          <button type="button" className="tb-btn" onClick={() => controlsRef.current?.togglePhoto()} title="Photo Mode (P)">
            Photo
          </button>
          <button type="button" className="tb-btn" data-active={showSettings} onClick={() => toggleSettings()} title="World Settings (O)">
            Settings
          </button>
          <button
            className="tb-music"
            type="button"
            aria-label="Background music"
            aria-pressed={musicOn}
            onClick={() => {
              const next = !musicPreference.current
              musicPreference.current = next
              soundRef.current?.setMusic(next)
              soundRef.current?.unlock()
              setMusicOn(next)
            }}
          >
            <span className="tb-eq" aria-hidden="true"><i /><i /><i /></span>
            Music {musicOn ? "on" : "off"}
          </button>
        </div>
      )}

      {showSettings && !photoMode && (
        <div className="tb-panel" role="dialog" aria-label="Toybox World Settings">
          <div className="tb-panel-head">
            <span>TOYBOX WORLD</span>
            <button type="button" className="tb-chip" style={{ flex: "0 0 auto", minWidth: 0 }} onClick={() => toggleSettings(false)}>✕</button>
          </div>
          <div className="tb-panel-sec">
            <div className="tb-panel-label"><span>Time of Day</span><span>{phaseSel}</span></div>
            <div className="tb-grid">
              {DAY_PHASES.map((ph, idx) => (
                <button key={ph} type="button" className="tb-chip" data-active={phaseSel === ph} onClick={() => controlsRef.current?.setPhase(idx)}>
                  {ph}
                </button>
              ))}
            </div>
          </div>
          <div className="tb-panel-sec">
            <div className="tb-panel-label"><span>Clock Speed</span></div>
            <div className="tb-grid">
              {([[0, "Pause"], [1, "1×"], [2.5, "2.5×"]] as const).map(([val, lbl]) => (
                <button key={lbl} type="button" className="tb-chip" data-active={timeScale === val} onClick={() => controlsRef.current?.setTimeScale(val)}>
                  {lbl}
                </button>
              ))}
            </div>
          </div>
          <div className="tb-panel-sec">
            <div className="tb-panel-label"><span>Weather</span></div>
            <div className="tb-grid">
              <button type="button" className="tb-chip" data-active={weatherSel === "Auto"} onClick={() => controlsRef.current?.setWeather("Auto")}>Auto</button>
              {WEATHER_MODES.map((w) => (
                <button key={w} type="button" className="tb-chip" data-active={weatherSel === w} onClick={() => controlsRef.current?.setWeather(w)}>
                  {w}
                </button>
              ))}
            </div>
          </div>
          <div className="tb-panel-sec">
            <div className="tb-panel-label"><span>Drivetrain [T]</span><span>Tires [1/2/3]</span></div>
            <div className="tb-grid" style={{ marginBottom: 6 }}>
              {(["2WD", "4WD", "LOCK"] as const).map((m) => (
                <button key={m} type="button" className="tb-chip" data-active={drivetrain === m} onClick={() => controlsRef.current?.setDrivetrain(m)}>
                  {m}
                </button>
              ))}
            </div>
            <div className="tb-grid">
              {(["Street", "A/T", "M/T"] as const).map((c) => (
                <button key={c} type="button" className="tb-chip" data-active={compound === c} onClick={() => controlsRef.current?.setCompound(c)}>
                  {c}
                </button>
              ))}
            </div>
          </div>
          <div className="tb-panel-sec" style={{ marginBottom: 0 }}>
            <div className="tb-panel-label"><span>Quality</span><span>Profiler [F3]</span></div>
            <div className="tb-grid">
              {(["Low", "Medium", "High", "Ultra"] as const).map((q) => (
                <button key={q} type="button" className="tb-chip" data-active={quality === q} onClick={() => controlsRef.current?.setQuality(q)}>
                  {q}
                </button>
              ))}
              <button type="button" className="tb-chip" data-active={showPerf} onClick={() => togglePerf()}>
                Perf
              </button>
            </div>
          </div>
        </div>
      )}

      {photoMode && (
        <div className="tb-photo-bar" role="dialog" aria-label="Photo Mode Controls">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
            <strong style={{ color: "#ffc21f" }}>PHOTO MODE · Drag to Orbit · Scroll to Zoom</strong>
            <div style={{ display: "flex", gap: 6 }}>
              <button type="button" className="tb-chip" data-active="true" onClick={() => controlsRef.current?.capturePng()}>Save PNG</button>
              <button type="button" className="tb-chip" onClick={() => controlsRef.current?.togglePhoto()}>Exit [P]</button>
            </div>
          </div>
          <label style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <span style={{ minWidth: 68 }}>Zoom FOV</span>
            <input
              type="range"
              min={18}
              max={64}
              step={1}
              value={photoFov}
              onChange={(e) => controlsRef.current?.setPhotoFov(Number(e.target.value))}
              style={{ flex: 1, accentColor: "#ffc21f" }}
            />
            <span style={{ minWidth: 34, textAlign: "right" }}>{photoFov}°</span>
          </label>
          <div className="tb-grid">
            {DAY_PHASES.map((ph, idx) => (
              <button key={ph} type="button" className="tb-chip" data-active={phaseSel === ph} onClick={() => controlsRef.current?.setPhase(idx)}>
                {ph}
              </button>
            ))}
          </div>
        </div>
      )}

      {hud.prompt && !photoMode && <div className="tb-prompt">{hud.prompt}</div>}

      {!photoMode && (
        <div className="tb-pad" role="group" aria-label="Driving controls">
          <div className="tb-pad-group">
            <button type="button" data-drive="ArrowLeft" aria-label="Steer left">←</button>
            <button type="button" data-drive="ArrowRight" aria-label="Steer right">→</button>
            <button type="button" aria-label="Horn" onClick={() => controlsRef.current?.triggerHorn()} style={{ fontSize: 16 }}>H</button>
          </div>
          <div className="tb-pad-group">
            <button type="button" data-drive="ArrowDown" aria-label="Brake or reverse">↓</button>
            <button type="button" data-drive="ArrowUp" aria-label="Accelerate">↑</button>
          </div>
        </div>
      )}

      {!photoMode && (
        <div className="tb-foot">
          <p className="tb-hint">
            <span className="tb-keys" aria-hidden="true">
              <kbd className="tb-key">↑</kbd>
              <kbd className="tb-key">←</kbd>
              <kbd className="tb-key">↓</kbd>
              <kbd className="tb-key">→</kbd>
            </span>
            <span className="tb-fine">WASD drive · Space drift · H horn · C cam · L beams · R reset</span>
            <span className="tb-touch">Tap the ground to drive.</span>
          </p>

          <div className="tb-speedo">
            <div className="tb-badges">
              {hud.inWater && <span className="tb-pill">FORDING</span>}
              {hud.highBeams && <span className="tb-pill">BEAMS</span>}
              {(hud.leftSig || hud.hazard) && <span className="tb-pill">◀</span>}
              {(hud.rightSig || hud.hazard) && <span className="tb-pill">▶</span>}
              {hud.mudPct > 5 && <span className="tb-pill">MUD {hud.mudPct}%</span>}
              <button
                type="button"
                className="tb-pill tb-pill-btn"
                onClick={() => {
                  const order: DrivetrainMode[] = ["2WD", "4WD", "LOCK"]
                  controlsRef.current?.setDrivetrain(order[(order.indexOf(drivetrain) + 1) % order.length])
                }}
                title="Cycle Drivetrain (T)"
              >
                {drivetrain}
              </button>
              <span className="tb-pill">{compound}</span>
            </div>
            <div className="tb-gauge">
              <span className="tb-gear">{hud.gear}</span>
              <span className="tb-speed-num">{hud.speedKmh}</span>
              <span className="tb-speed-unit">KM/H</span>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

export default ToyboxDriveWorld
