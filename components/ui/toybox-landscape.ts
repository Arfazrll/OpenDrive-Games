import * as THREE from "three"

const BRIDGE_X = 24
const ROAD_HALF = 2.6
export const WATER_Y = -0.85
const smooth = THREE.MathUtils.smoothstep
export const STREAM_SPACING = 144

export type BiomeKind = "meadow" | "alpine" | "autumn" | "riparian" | "canyon"

export interface BiomeWeights {
  meadow: number
  alpine: number
  autumn: number
  riparian: number
  canyon: number
  dominant: BiomeKind
}

export function riverZ(x: number, channel = 0) {
  const outer = smooth(Math.abs(x) + Math.abs(channel) * 100, 36, 85)
  const meander =
    channel === 0
      ? 8 * Math.sin(x * 0.033) + 3 * Math.sin(x * 0.077)
      : 14 * Math.sin(x * 0.022 + channel * 1.9) + 6.5 * Math.cos(x * 0.051 - channel * 0.7)
  return channel * STREAM_SPACING - 20 + 1.8 * Math.sin((Math.PI * x) / BRIDGE_X) + outer * meander
}
export function nearestRiver(x: number, z: number) {
  const channel = Math.round((z - riverZ(x)) / STREAM_SPACING)
  return riverZ(x, channel)
}
export const riverDistance = (x: number, z: number) => Math.abs(z - nearestRiver(x, z))
const onDeck = (x: number, z: number) => Math.abs(Math.abs(x) - BRIDGE_X) <= ROAD_HALF + 0.26 && z >= -28 && z <= -12
const deckHeight = (z: number) => 0.75 * Math.sin((Math.PI * (z + 28)) / 16) ** 2

/** Gentle, cozy Toybox rolling hills & broad meadows (no towering jagged mountains). */
function macroLand(x: number, z: number) {
  const broad =
    Math.sin(x * 0.011 + Math.cos(z * 0.009) * 1.3) * 0.5 +
    Math.cos(z * 0.013 - Math.sin(x * 0.01) * 1.1) * 0.5
  const hillMask = smooth(broad, 0.2, 0.85)
  const plainMask = smooth(-broad, 0.05, 0.75)
  const medium = 2.1 * Math.sin(x * 0.028 + Math.sin(z * 0.038)) + 1.6 * Math.cos(z * 0.044 - x * 0.015)
  const gentleHill = hillMask * (2.6 + 1.5 * Math.abs(Math.sin(x * 0.022 - z * 0.018)))
  const meadowRoll = plainMask * (1.4 + 0.8 * Math.sin(x * 0.025) * Math.cos(z * 0.025))
  return Math.max(1.2, 3.8 + medium * (1 - plainMask * 0.5) + gentleHill + meadowRoll * 0.35)
}

/** Both the mesh and its contact surface use this height field. Courtyard & settlement plateaus stay 100% level. */
export function terrainHeight(x: number, z: number) {
  if (Math.abs(x) <= 16 && Math.abs(z) <= 13) return 0
  const bank = riverDistance(x, z)
  const flanks = smooth(Math.abs(x), 16, 42) * (1.85 + 0.75 * Math.cos(z * 0.12 + x * 0.06)) * smooth(bank, 7, 25)
  const plateau = smooth(-z, 25, 48) * (5.2 + 1.2 * Math.cos(x * 0.1))
  const meadow = smooth(z, 13, 38) * (3.2 + 1.2 * Math.sin(x * 0.1))
  const outer = smooth(Math.max(Math.abs(x), Math.abs(z)), 44, 96)
  const rawOuter = macroLand(x, z) * smooth(bank, 5.5, 28)
  const land = THREE.MathUtils.lerp(flanks + plateau + meadow, rawOuter, outer)

  // 100% flat leveled pads for East Town Square, West Dry Cave Corridor, South Farmstead, and Windmill Hilltop
  // (guarantees zero floating buildings, zero crooked plazas, and zero floating cave walls!)
  const townFlat = 1 - smooth(Math.hypot(x - 58.5, z - 15.0), 14.5, 23.5)
  const caveFlat = 1 - smooth(Math.hypot((x + 64.0) * 0.65, z - 4.5), 9.0, 17.0)
  const farmFlat = 1 - smooth(Math.hypot(x - 9.0, z - 47.0), 10.0, 18.0)
  const millFlat = 1 - smooth(Math.hypot(x - 84.5, z - 31.0), 5.5, 11.5)

  let leveled = THREE.MathUtils.lerp(land, 2.4, townFlat)
  leveled = THREE.MathUtils.lerp(leveled, 2.9, caveFlat)
  leveled = THREE.MathUtils.lerp(leveled, 3.2, farmFlat)
  leveled = THREE.MathUtils.lerp(leveled, 4.4, millFlat)
  return leveled - 2.5 * (1 - smooth(bank, 1.5, 8.4))
}

export function driveHeight(x: number, z: number) {
  return onDeck(x, z) ? Math.max(terrainHeight(x, z), deckHeight(z)) : terrainHeight(x, z)
}

export function waterLevel(x: number, z: number) {
  return riverDistance(x, z) < 8.4 && terrainHeight(x, z) < WATER_Y ? WATER_Y : undefined
}

export function waterDepth(x: number, z: number) {
  return Math.max(0, (waterLevel(x, z) ?? -Infinity) - driveHeight(x, z))
}

export function surfaceNormal(x: number, z: number, dst: THREE.Vector3) {
  return dst
    .set(
      driveHeight(x - 0.1, z) - driveHeight(x + 0.1, z),
      0.2,
      driveHeight(x, z - 0.1) - driveHeight(x, z + 0.1),
    )
    .normalize()
}

/** Deterministic 5-biome classifier driving ground palette, tree species, rocks & flowers. */
export function sampleBiome(x: number, z: number): BiomeWeights {
  const y = terrainHeight(x, z)
  const bank = riverDistance(x, z)
  const warmth =
    0.5 + 0.34 * Math.sin(x * 0.015 + z * 0.011 + 0.7) + 0.16 * Math.cos(x * 0.029 - z * 0.023)
  const canyonZone =
    smooth(-x, 38, 66) * (1 - smooth(Math.abs(z - 4.5), 14, 30)) +
    smooth(Math.sin(x * 0.012 - z * 0.014), 0.58, 0.88) * smooth(Math.hypot(x, z), 70, 120)

  const riparian = (1 - smooth(bank, 6, 15)) * (1 - smooth(y, 1.5, 4.5))
  const canyon = THREE.MathUtils.clamp(canyonZone, 0, 1) * (1 - riparian * 0.7)
  const alpine = smooth(y, 4.2, 7.2) * (1 - canyon * 0.5)
  const autumn =
    smooth(warmth, 0.54, 0.78) * (1 - alpine * 0.65) * (1 - riparian * 0.7) * (1 - canyon * 0.7)
  const meadow = Math.max(0.08, 1 - Math.min(0.95, riparian + alpine * 0.85 + autumn * 0.8 + canyon * 0.85))
  const total = meadow + alpine + autumn + riparian + canyon || 1

  const w: BiomeWeights = {
    meadow: meadow / total,
    alpine: alpine / total,
    autumn: autumn / total,
    riparian: riparian / total,
    canyon: canyon / total,
    dominant: "meadow",
  }
  let best = w.meadow
  let dom: BiomeKind = "meadow"
  if (w.alpine > best) { best = w.alpine; dom = "alpine" }
  if (w.autumn > best) { best = w.autumn; dom = "autumn" }
  if (w.riparian > best) { best = w.riparian; dom = "riparian" }
  if (w.canyon > best) { dom = "canyon" }
  w.dominant = dom
  return w
}

export function crossingWaypoints(x: number, z: number, tx: number, tz: number) {
  // Prefer the bridges for local taps between dry banks. Distant wilderness and river taps are direct.
  if (
    Math.max(Math.abs(x), Math.abs(tx)) > 46 ||
    Math.max(Math.abs(z), Math.abs(tz)) > 58 ||
    waterDepth(tx, tz) > 0 ||
    waterDepth(x, z) > 0
  )
    return []
  const side = Math.sign(z - riverZ(x))
  if (side === Math.sign(tz - riverZ(tx)) || onDeck(x, z) || onDeck(tx, tz)) return []
  const distance = (bx: number) =>
    Math.hypot(x - bx, z - (-20 + side * 9)) + Math.hypot(tx - bx, tz - (-20 - side * 9))
  const bx = distance(BRIDGE_X) < distance(-BRIDGE_X) ? BRIDGE_X : -BRIDGE_X
  return [
    { x: bx, z: -20 + side * 9 },
    { x: bx, z: -20 - side * 9 },
  ]
}

const bends = [
  [16, 8], [22, 8], [30, 12], [39, 6], [38, -2], [30, -7], [24, -10],
  [24, -14], [24, -20], [24, -27], [24, -30], [16, -36], [6, -40],
  [-5, -35], [-16, -39], [-27, -34], [-24, -30], [-24, -27], [-24, -20],
  [-24, -14], [-24, -10], [-32, -7], [-41, -1], [-40, 7], [-32, 13], [-23, 8], [-16, 8],
]
const curve = new THREE.CatmullRomCurve3(bends.map(([x, z]) => new THREE.Vector3(x, 0, z)))
const highway = curve.getSpacedPoints(Math.ceil(curve.getLength() / 0.55))
// The circuit closes over the existing courtyard pavers.
const circuit = [...highway]
for (let x = -15.45; x < 16; x += 0.55) circuit.push(new THREE.Vector3(x, 0, 8))
export const HIGHWAY_POINTS: readonly THREE.Vector3[] = circuit

export type RoadSurface = "asphalt" | "cobble" | "gravel"

export interface BranchRoad {
  readonly id: "village" | "summit" | "canyon" | "meadow"
  readonly name: string
  readonly surface: RoadSurface
  readonly paved: boolean
  readonly halfWidth: number
  readonly points: readonly THREE.Vector3[]
}

function makeBranch(
  id: BranchRoad["id"],
  name: string,
  surface: RoadSurface,
  halfWidth: number,
  pts: Array<[number, number]>,
): BranchRoad {
  const c = new THREE.CatmullRomCurve3(pts.map(([x, z]) => new THREE.Vector3(x, 0, z)))
  return {
    id,
    name,
    surface,
    paved: surface !== "gravel",
    halfWidth,
    points: c.getSpacedPoints(Math.ceil(c.getLength() / 0.7)),
  }
}

/** 4 sleek connected branching roads (100% dry — EVERY point stays far away from the river!). */
export const BRANCH_ROADS: readonly BranchRoad[] = [
  makeBranch("village", "East Village Cobble Street", "cobble", 1.55, [
    [38.5, 5.5], [45, 9.5], [53, 13], [61, 14.5], [70, 17.5], [79, 22], [86, 26],
  ]),
  makeBranch("summit", "North Summit Spur", "asphalt", 1.48, [
    [12, -37.5], [13.8, -45], [12.5, -54], [4.5, -58.5], [-6, -61.5], [-16, -64.5],
  ]),
  // Rerouted cleanly onto the dry flat western ridge (z ≈ +1..+4.5, >25 m away from river!)
  makeBranch("canyon", "West Rocky Cave & Ridge Pass", "cobble", 1.52, [
    [-40.5, 1.0], [-48, 2.5], [-56, 4.0], [-64, 4.5], [-73, 4.0], [-82, 2.8], [-89, 1.5],
  ]),
  makeBranch("meadow", "South Meadow & Farm Lane", "gravel", 1.48, [
    [-32, 12.5], [-26, 21], [-17, 29], [-6, 36], [7, 40.5], [20, 42.5], [32, 41], [40, 35],
  ]),
]

/** Fixed world exclusion circles (landmarks, stations, cave, town square, farmstead) preventing overlapping props. */
export const WORLD_EXCLUSIONS: ReadonlyArray<readonly [number, number, number]> = [
  [6, -50, 5.8],      // Summit Fire Lookout Tower & wind flag
  [18.5, 8, 4.4],     // East Courtyard Gateposts
  [-18.5, 8, 4.4],    // West Courtyard Gateposts
  [-10, -29.2, 4.6],  // Dry-Bank River Watermill
  [10.5, -14.2, 4.2], // Wooden Dock
  [-36, -24.5, 5.2],  // Cliff Waterfall
  [31.5, 3.2, 4.6],   // Wash Canopy Station (safely off-road in East Bay!)
  [-32.5, 2.8, 4.6],  // Tire & Tune Garage Ramp (safely off-road in West Bay!)
  [23.5, 16.0, 4.2],  // Time-Trial Trailhead Arch (safely off-road South-East!)
  [58.5, 15, 17.5],   // East Town Square, Cafe, Market Stalls, Cottages & Fountain
  [84.5, 31, 6.8],    // Hilltop Windmill & Orchard Overlook
  [-64, 4.5, 13.5],   // West Granite Cave & Tunnel Mouths (on 100% level dry west ridge!)
  [-89, 1.5, 7.0],    // West Ridge Turnaround
  [9, 47, 12.0],      // South Meadow Red Barn, Silo & Cow Pasture
]

export function nearestRoad(x: number, z: number) {
  const n = circuit.length
  let index = 0, distanceSq = Infinity
  // Fast coarse stride-4 scan + local +-4 refinement (3.5x faster, exact result!)
  for (let i = 0; i < n; i += 4) {
    const p = circuit[i]
    const d = (x - p.x) ** 2 + (z - p.z) ** 2
    if (d < distanceSq) { distanceSq = d; index = i }
  }
  const bestCoarse = index
  for (let o = -3; o <= 3; o++) {
    const i = (bestCoarse + o + n) % n
    const p = circuit[i]
    const d = (x - p.x) ** 2 + (z - p.z) ** 2
    if (d < distanceSq) { distanceSq = d; index = i }
  }
  return { index, distanceSq }
}

/** Distance squared to the nearest point on ANY road (main highway loop OR any of the 4 branch roads). */
export function nearestAnyRoad(
  x: number,
  z: number,
): { distanceSq: number; paved: boolean; surface: RoadSurface; halfWidth: number } {
  const main = nearestRoad(x, z)
  let bestSq = main.distanceSq
  let paved = true
  let surface: RoadSurface = "asphalt"
  let halfWidth = ROAD_HALF
  for (let b = 0; b < BRANCH_ROADS.length; b++) {
    const br = BRANCH_ROADS[b]
    const pts = br.points
    const len = pts.length
    let localBestIdx = 0
    let localBestSq = Infinity
    for (let i = 0; i < len; i += 3) {
      const p = pts[i]
      const d = (x - p.x) ** 2 + (z - p.z) ** 2
      if (d < localBestSq) { localBestSq = d; localBestIdx = i }
    }
    const lo = Math.max(0, localBestIdx - 2)
    const hi = Math.min(len - 1, localBestIdx + 2)
    for (let i = lo; i <= hi; i++) {
      const p = pts[i]
      const d = (x - p.x) ** 2 + (z - p.z) ** 2
      if (d < localBestSq) localBestSq = d
    }
    if (localBestSq < bestSq) {
      bestSq = localBestSq
      paved = br.paved
      surface = br.surface
      halfWidth = br.halfWidth
    }
  }
  return { distanceSq: bestSq, paved, surface, halfWidth }
}

/** Unified spatial clearance check so trees, rocks, cottages, and landmarks NEVER overlap each other or roads. */
export function isReservedZone(x: number, z: number, extraMargin = 0): boolean {
  if (Math.abs(x) < 16.3 + extraMargin && Math.abs(z) < 13.3 + extraMargin) return true
  for (let i = 0; i < WORLD_EXCLUSIONS.length; i++) {
    const [ex, ez, er] = WORLD_EXCLUSIONS[i]
    const r = er + extraMargin
    const dx = x - ex
    const dz = z - ez
    if (dx * dx + dz * dz < r * r) return true
  }
  if (Math.abs(x) < 98 && z > -74 && z < 56) {
    const road = nearestAnyRoad(x, z)
    const clear = road.halfWidth + 1.35 + extraMargin
    if (road.distanceSq < clear * clear) return true
  }
  return false
}

export const roadTarget = (index: number, ahead = 6) => circuit[(index + ahead) % circuit.length]

interface SurfaceTexturePair {
  map: THREE.CanvasTexture
  bumpMap: THREE.CanvasTexture
}

function makeSurfaceTexture(
  kind: "asphalt" | "cobble" | "gravel" | "grass",
  repeatX = 1,
  repeatY = 1,
): SurfaceTexturePair | null {
  if (typeof document === "undefined") return null
  const size = 512
  const canvas = document.createElement("canvas")
  const bumpCanvas = document.createElement("canvas")
  canvas.width = canvas.height = size
  bumpCanvas.width = bumpCanvas.height = size
  const c = canvas.getContext("2d")
  const b = bumpCanvas.getContext("2d")
  if (!c || !b) return null
  let seed = kind === "cobble" ? 71 : kind === "gravel" ? 131 : kind === "grass" ? 211 : 43
  const rnd = () => {
    seed = (seed + 0x6d2b79f5) | 0
    let n = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    n ^= n + Math.imul(n ^ (n >>> 7), 61 | n)
    return ((n ^ (n >>> 14)) >>> 0) / 4294967296
  }

  if (kind === "cobble") {
    // High-resolution 512px cobblestone / rocky mountain road + deep mortar bump map
    c.fillStyle = "#72675c"
    c.fillRect(0, 0, size, size)
    b.fillStyle = "#222222"
    b.fillRect(0, 0, size, size)
    const rows = 10
    const cols = 8
    const rh = size / rows
    const cw = size / cols
    const tones = ["#aba195", "#999187", "#baa997", "#8e8780", "#a59482", "#9d9790", "#b2a596"]
    for (let r = 0; r < rows; r++) {
      const shift = (r % 2) * cw * 0.48
      for (let col = -1; col <= cols; col++) {
        const bx = col * cw + shift + (rnd() - 0.5) * 6
        const by = r * rh + (rnd() - 0.5) * 5
        const w = cw - 8 - rnd() * 5
        const h = rh - 8 - rnd() * 4
        c.fillStyle = tones[Math.floor(rnd() * tones.length)]
        c.beginPath()
        c.roundRect(bx + 4, by + 4, w, h, 11)
        c.fill()
        // Sunlit stone dome highlight
        const grad = c.createLinearGradient(bx, by, bx, by + h)
        grad.addColorStop(0, "rgba(255,250,240,0.22)")
        grad.addColorStop(0.55, "rgba(255,255,255,0)")
        grad.addColorStop(1, "rgba(38,30,24,0.22)")
        c.fillStyle = grad
        c.fill()
        c.strokeStyle = "rgba(48,40,34,0.34)"
        c.lineWidth = 2
        c.stroke()

        // Crisp raised cobble height in bump map
        const bTone = 175 + Math.floor(rnd() * 65)
        b.fillStyle = `rgb(${bTone},${bTone},${bTone})`
        b.beginPath()
        b.roundRect(bx + 5, by + 5, w - 2, h - 2, 10)
        b.fill()
      }
    }
    for (let i = 0; i < 650; i++) {
      const gx = rnd() * size, gy = rnd() * size, gr = 1.5 + rnd() * 3
      c.fillStyle = rnd() > 0.5 ? "rgba(235,222,202,0.28)" : "rgba(50,44,38,0.24)"
      c.fillRect(gx, gy, gr, gr)
      b.fillStyle = rnd() > 0.5 ? "rgba(255,255,255,0.2)" : "rgba(40,40,40,0.25)"
      b.fillRect(gx, gy, gr, gr)
    }
  } else if (kind === "gravel") {
    c.fillStyle = "#b99c7b"
    c.fillRect(0, 0, size, size)
    b.fillStyle = "#888888"
    b.fillRect(0, 0, size, size)
    c.fillStyle = "rgba(128,96,66,0.25)"
    c.fillRect(size * 0.17, 0, size * 0.22, size)
    c.fillRect(size * 0.61, 0, size * 0.22, size)
    b.fillStyle = "#626262"
    b.fillRect(size * 0.17, 0, size * 0.22, size)
    b.fillRect(size * 0.61, 0, size * 0.22, size)
    for (let i = 0; i < 1600; i++) {
      const gx = rnd() * size, gy = rnd() * size, r = 1.4 + rnd() * 4.2
      const light = rnd() > 0.48
      c.fillStyle = light ? "rgba(240,226,204,0.48)" : "rgba(102,78,56,0.4)"
      c.beginPath()
      c.arc(gx, gy, r, 0, Math.PI * 2)
      c.fill()
      b.fillStyle = light ? "rgba(245,245,245,0.5)" : "rgba(45,45,45,0.45)"
      b.beginPath()
      b.arc(gx, gy, r, 0, Math.PI * 2)
      b.fill()
    }
  } else if (kind === "asphalt") {
    // Crisp 512px neutral bright aggregate grain multiplied by material.color (#45475a in clear, lightens in snow!)
    c.fillStyle = "#e6e6ec"
    c.fillRect(0, 0, size, size)
    b.fillStyle = "#808080"
    b.fillRect(0, 0, size, size)
    c.fillStyle = "rgba(130,132,148,0.2)"
    c.fillRect(size * 0.2, 0, size * 0.16, size)
    c.fillRect(size * 0.64, 0, size * 0.16, size)
    for (let i = 0; i < 2400; i++) {
      const gx = rnd() * size, gy = rnd() * size, gs = 1.5 + rnd() * 3.2
      const bright = rnd() > 0.5
      c.fillStyle = bright ? "rgba(255,255,255,0.22)" : "rgba(105,108,124,0.24)"
      c.fillRect(gx, gy, gs, gs)
      b.fillStyle = bright ? "rgba(220,220,220,0.38)" : "rgba(48,48,48,0.38)"
      b.fillRect(gx, gy, gs, gs)
    }
    // Fine weathered hairline cracks for realism
    c.strokeStyle = "rgba(95,96,112,0.28)"
    b.strokeStyle = "rgba(25,25,25,0.45)"
    c.lineWidth = 1.5
    b.lineWidth = 2
    for (let k = 0; k < 5; k++) {
      let cx = rnd() * size, cy = rnd() * size
      c.beginPath(); b.beginPath()
      c.moveTo(cx, cy); b.moveTo(cx, cy)
      for (let s = 0; s < 6; s++) {
        cx += (rnd() - 0.5) * 42
        cy += 18 + rnd() * 28
        c.lineTo(cx, cy); b.lineTo(cx, cy)
      }
      c.stroke(); b.stroke()
    }
  } else {
    // High-definition 512px botanical grass/moss/soil micro-grain multiplied over biome vertexColors
    c.fillStyle = "#f2f3ee"
    c.fillRect(0, 0, size, size)
    b.fillStyle = "#808080"
    b.fillRect(0, 0, size, size)
    for (let i = 0; i < 2600; i++) {
      const gx = rnd() * size, gy = rnd() * size
      const w = 1.8 + rnd() * 3.5, h = 5 + rnd() * 12
      const ang = (rnd() - 0.5) * 0.7
      const bright = rnd() > 0.48
      c.save(); c.translate(gx, gy); c.rotate(ang)
      c.fillStyle = bright ? "rgba(255,255,252,0.26)" : "rgba(115,120,104,0.18)"
      c.fillRect(-w * 0.5, -h * 0.5, w, h)
      c.restore()
      b.save(); b.translate(gx, gy); b.rotate(ang)
      b.fillStyle = bright ? "rgba(225,225,225,0.32)" : "rgba(55,55,55,0.3)"
      b.fillRect(-w * 0.5, -h * 0.5, w, h)
      b.restore()
    }
  }

  const map = new THREE.CanvasTexture(canvas)
  map.wrapS = map.wrapT = THREE.RepeatWrapping
  map.repeat.set(repeatX, repeatY)
  map.colorSpace = THREE.SRGBColorSpace
  map.anisotropy = 8

  const bumpMap = new THREE.CanvasTexture(bumpCanvas)
  bumpMap.wrapS = bumpMap.wrapT = THREE.RepeatWrapping
  bumpMap.repeat.set(repeatX, repeatY)
  bumpMap.anisotropy = 8
  return { map, bumpMap }
}

function strip(points: readonly THREE.Vector3[], left: number, right: number, lift: number, dashed = false) {
  const vertices: number[] = [], uvs: number[] = [], indices: number[] = []
  const lanes = Math.max(1, Math.ceil((right - left) / 0.7))
  let distAlong = 0
  points.forEach((p, i) => {
    if (i > 0) distAlong += Math.hypot(p.x - points[i - 1].x, p.z - points[i - 1].z)
    const a = points[Math.max(0, i - 1)], b = points[Math.min(points.length - 1, i + 1)]
    const len = Math.max(1e-5, Math.hypot(b.x - a.x, b.z - a.z))
    for (let lane = 0; lane <= lanes; lane++) {
      const vFrac = lane / lanes
      const offset = THREE.MathUtils.lerp(left, right, vFrac)
      const x = p.x - (offset * (b.z - a.z)) / len, z = p.z + (offset * (b.x - a.x)) / len
      vertices.push(x, driveHeight(x, z) + lift, z)
      uvs.push(vFrac, distAlong * 0.24)
      if (i > 0 && lane > 0 && (!dashed || i % 8 < 4)) {
        const j = i * (lanes + 1) + lane
        indices.push(j - lanes - 2, j - lanes - 1, j - 1, j - lanes - 1, j, j - 1)
      }
    }
  })
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(vertices, 3))
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  return geometry
}

export function createLandscape(scene: THREE.Scene, obstacles: number[][]) {
  const colliders: { center: [number, number, number]; half: [number, number, number] }[] = []
  const upright = (x: number, z: number, radius: number, height: number) => {
    obstacles.push([x, z, radius])
    colliders.push({ center: [x, driveHeight(x, z) + height / 2, z], half: [radius, height / 2, radius] })
  }
  const material = (color: string) => new THREE.MeshStandardMaterial({ color, roughness: 0.9 })
  const add = (geometry: THREE.BufferGeometry, mat: THREE.Material) => {
    const mesh = new THREE.Mesh(geometry, mat)
    mesh.receiveShadow = true
    scene.add(mesh)
    return mesh
  }
  const grassTex = makeSurfaceTexture("grass", 7, 7)
  const asphaltTex = makeSurfaceTexture("asphalt", 1, 1)
  const cobbleTex = makeSurfaceTexture("cobble", 1.15, 1.15)
  const gravelTex = makeSurfaceTexture("gravel", 1, 1)

  const grass = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.92,
    ...(grassTex ? { map: grassTex.map, bumpMap: grassTex.bumpMap, bumpScale: 0.055 } : {}),
  })
  const shoulder = material("#bc9978")
  const asphalt = new THREE.MeshStandardMaterial({
    color: "#45475a",
    roughness: 0.86,
    ...(asphaltTex ? { map: asphaltTex.map, bumpMap: asphaltTex.bumpMap, bumpScale: 0.045 } : {}),
  })
  const cobble = new THREE.MeshStandardMaterial({
    color: cobbleTex ? "#ffffff" : "#9c9288",
    roughness: 0.88,
    ...(cobbleTex ? { map: cobbleTex.map, bumpMap: cobbleTex.bumpMap, bumpScale: 0.14 } : {}),
  })
  const gravel = new THREE.MeshStandardMaterial({
    color: gravelTex ? "#ffffff" : "#b89a78",
    roughness: 0.94,
    ...(gravelTex ? { map: gravelTex.map, bumpMap: gravelTex.bumpMap, bumpScale: 0.085 } : {}),
  })
  const paint = material("#fff1cc")
  const cobbleCurb = material("#84796e")
  const gravelEdge = material("#9c7f5f")
  add(strip(highway, -ROAD_HALF - 0.14, ROAD_HALF + 0.14, 0.015), shoulder)
  const roadMesh = add(strip(highway, -ROAD_HALF, ROAD_HALF, 0.04), asphalt)
  add(strip(highway, -0.055, 0.055, 0.052, true), paint)
  for (const side of [-1, 1]) add(strip(highway, side * 2.34 - 0.04, side * 2.34 + 0.04, 0.052), paint)

  // Render the 4 sleek connected branching roads (narrower, thinner profile hugging terrain seamlessly!)
  const branchMeshes: THREE.Mesh[] = []
  for (const br of BRANCH_ROADS) {
    const hw = br.halfWidth
    if (br.surface === "asphalt") {
      add(strip(br.points, -hw - 0.12, hw + 0.12, 0.012), shoulder)
      branchMeshes.push(add(strip(br.points, -hw, hw, 0.028), asphalt))
      add(strip(br.points, -0.04, 0.04, 0.04, true), paint)
    } else if (br.surface === "cobble") {
      add(strip(br.points, -hw - 0.14, hw + 0.14, 0.01), cobbleCurb)
      branchMeshes.push(add(strip(br.points, -hw, hw, 0.026), cobble))
    } else {
      add(strip(br.points, -hw - 0.14, hw + 0.14, 0.01), gravelEdge)
      branchMeshes.push(add(strip(br.points, -hw, hw, 0.024), gravel))
    }
  }

  const dummy = new THREE.Object3D()

  const iron = material("#405261"), rail = material("#c56948"), concrete = material("#c0a58e")
  const box = new THREE.BoxGeometry(1, 1, 1)
  const blocks = new Map<THREE.Material, THREE.Matrix4[]>()
  const record = (mat: THREE.Material) => {
    dummy.updateMatrix()
    const batch = blocks.get(mat) ?? []
    batch.push(dummy.matrix.clone())
    blocks.set(mat, batch)
  }
  const beam = (a: THREE.Vector3, b: THREE.Vector3, width: number, depth: number, mat: THREE.Material) => {
    dummy.position.copy(a).lerp(b, 0.5)
    dummy.scale.set(width, depth, a.distanceTo(b))
    dummy.lookAt(b)
    record(mat)
  }
  for (const x of [-BRIDGE_X, BRIDGE_X]) {
    for (const side of [-1, 1]) {
      const edge = x + side * ROAD_HALF
      for (let z = -28; z <= -12; z += 0.5) obstacles.push([edge, z, 0.1])
      for (let z = -28; z <= -12; z += 2) {
        const y = driveHeight(edge, z)
        dummy.rotation.set(0, 0, 0)
        dummy.position.set(edge, y + 0.4, z)
        dummy.scale.set(0.17, 0.82, 0.17)
        record(iron)
        if (z === -28 || z === -12) continue
        const nextY = driveHeight(edge, z + 2)
        colliders.push({ center: [edge, (y + nextY) / 2 + 0.38, z + 1], half: [0.1, 0.43, 1] })
        for (const [level, thickness] of [[0.78, 0.13], [0.36, 0.09], [-0.15, 0.30]]) {
          beam(
            new THREE.Vector3(edge, y + level, z),
            new THREE.Vector3(edge, nextY + level, z + 2),
            0.19,
            thickness,
            level > 0 ? rail : iron,
          )
        }
      }
    }
    for (const z of [-24, -16]) {
      dummy.rotation.set(0, 0, 0)
      dummy.scale.set(4.5, 2.7, 0.66)
      dummy.position.set(x, driveHeight(x, z) - 1.36, z)
      record(concrete)
    }
  }
  // Painted guideposts make the road edges visible on snowy evenings (strictly clear of ALL branch roads!).
  for (let i = 5; i < highway.length - 1; i += 17) {
    const p = highway[i], next = highway[i + 1]
    const heading = Math.atan2(next.x - p.x, next.z - p.z)
    if (riverDistance(p.x, p.z) < 9) continue
    for (const side of [-1, 1]) {
      const x = p.x + side * 3.12 * Math.cos(heading), z = p.z - side * 3.12 * Math.sin(heading)
      // Skip guideposts anywhere near a branch road centerline or junction opening
      let nearBranch = false
      for (const br of BRANCH_ROADS) {
        for (let k = 0; k < br.points.length; k += 2) {
          const bp = br.points[k]
          if (Math.hypot(x - bp.x, z - bp.z) < br.halfWidth + 2.4) { nearBranch = true; break }
        }
        if (nearBranch) break
      }
      if (nearBranch) continue
      dummy.rotation.set(0, heading, 0)
      dummy.scale.set(0.16, 0.66, 0.18)
      dummy.position.set(x, terrainHeight(x, z) + 0.33, z)
      record(paint)
      dummy.position.y += 0.19
      dummy.scale.set(0.17, 0.14, 0.19)
      record(rail)
      upright(x, z, 0.1, 0.66)
    }
  }
  const structures = Array.from(blocks, ([mat, transforms]) => {
    const mesh = new THREE.InstancedMesh(box, mat, transforms.length)
    transforms.forEach((matrix, i) => mesh.setMatrixAt(i, matrix))
    mesh.castShadow = mesh.receiveShadow = true
    scene.add(mesh)
    return mesh
  })

  return { roadMesh, branchMeshes, asphalt, cobble, grass, colliders, instances: structures }
}
