import * as THREE from "three"
import {
  BRANCH_ROADS,
  driveHeight,
  HIGHWAY_POINTS,
  nearestRiver,
  riverDistance,
  surfaceNormal,
  terrainHeight,
  WATER_Y,
} from "./toybox-landscape.ts"

export type TireCompound = "Street" | "A/T" | "M/T"
export type DrivetrainMode = "2WD" | "4WD" | "LOCK"
export type StationKind = "none" | "wash" | "garage" | "trial"

export interface LivingWorldFrameInput {
  dt: number
  elapsed: number
  carX: number
  carY: number
  carZ: number
  carYaw: number
  carSpeed: number
  carSlip: number
  offRoad: boolean
  snow: number
  rain: number
  waterDepth: number
  puddleWet: number
  night: number
  headlightsOn: boolean
  wind: number
  reduced: boolean
  frozen: boolean
  handbrake: boolean
  elevatedCam?: boolean
}

export interface LivingWorldEvents {
  station: StationKind
  stationPrompt: string
  birdsStartled: boolean
  trafficHonk: boolean
  bridgeCreak: boolean
  washRinsing: boolean
  caveEnclosure: number
  trialActive: boolean
  trialSeconds: number
  trialCheckpoint: number
  trialFinishedSec: number | null
  trafficObstacles: number[][]
}

export interface ToyboxLivingWorld {
  readonly staticObstacles: number[][]
  readonly stations: ReadonlyArray<{ id: Exclude<StationKind, "none">; x: number; z: number; radius: number; label: string }>
  readonly lookout: { x: number; z: number }
  readonly cave: { x: number; z: number }
  readonly town: { x: number; z: number }
  readonly farm: { x: number; z: number }
  triggerHorn(carX: number, carZ: number): boolean
  triggerBackfire(x: number, y: number, z: number, yaw: number): void
  startWash(): void
  toggleTrial(): "started" | "cancelled"
  update(input: LivingWorldFrameInput): LivingWorldEvents
  dispose(): void
}

const TAU = Math.PI * 2
const clamp = THREE.MathUtils.clamp

/** Helper: smoothly sample closed highway spline with courtyard transit shifted slightly south to z=9.8 so traffic stays clear of letters/crates. */
function buildTrafficLoop(): THREE.Vector3[] {
  return HIGHWAY_POINTS.map((p) => {
    const inYard = Math.abs(p.x) <= 16.5 && p.z > 5.5
    return new THREE.Vector3(p.x, 0, inYard ? Math.max(p.z, 9.8) : p.z)
  })
}

export function createToyboxLivingWorld(scene: THREE.Scene): ToyboxLivingWorld {
  const root = new THREE.Group()
  root.name = "toybox-living-world"
  scene.add(root)

  const disposables: { dispose(): void }[] = []
  const track = <T extends { dispose(): void }>(res: T): T => {
    disposables.push(res)
    return res
  }

  // Shared chunky low-poly flat-shaded Toybox materials & geometries (matching Gambar 2 palette!)
  const matSolid = track(new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 0.88, flatShading: true }))
  const matGlow = track(new THREE.MeshBasicMaterial({ color: "#ffffff" }))
  const matWing = track(new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 0.86, flatShading: true, side: THREE.DoubleSide }))

  const boxGeo = track(new THREE.BoxGeometry(1, 1, 1))
  const cylGeo = track(new THREE.CylinderGeometry(0.5, 0.5, 1, 8))
  const coneGeo = track(new THREE.ConeGeometry(0.5, 1, 7))
  const puffGeo = track(new THREE.IcosahedronGeometry(0.5, 1))
  const ringGeo = track(new THREE.RingGeometry(0.28, 0.42, 18).rotateX(-Math.PI / 2))

  // Pre-allocated scratch math objects (ZERO allocations inside update())
  const dummy = new THREE.Object3D()
  const tmpColor = new THREE.Color()
  const tmpVecA = new THREE.Vector3()
  const tmpVecB = new THREE.Vector3()
  const tmpNorm = new THREE.Vector3()

  const staticObstacles: number[][] = []

  // Static InstancedMesh builders for landmarks & storytelling props (kept under ~8 draw calls total!)
  type StaticEntry = { matrix: THREE.Matrix4; color: THREE.Color }
  const staticBoxes: StaticEntry[] = []
  const staticCyls: StaticEntry[] = []
  const staticCones: StaticEntry[] = []
  const staticGlows: StaticEntry[] = []

  function addStatic(
    list: StaticEntry[],
    hex: string,
    x: number,
    y: number,
    z: number,
    sx: number,
    sy: number,
    sz: number,
    yaw = 0,
    pitch = 0,
    roll = 0,
  ) {
    dummy.position.set(x, y, z)
    dummy.rotation.set(pitch, yaw, roll, "YXZ")
    dummy.scale.set(sx, sy, sz)
    dummy.updateMatrix()
    list.push({ matrix: dummy.matrix.clone(), color: new THREE.Color(hex) })
  }

  /** Automatically extends a solid stone foundation down past the lowest terrain corner so NO building can ever float! */
  function groundedPlinth(hex: string, x: number, topY: number, z: number, sx: number, sz: number, yaw = 0) {
    const hw = sx * 0.5
    const hd = sz * 0.5
    const cos = Math.cos(yaw)
    const sin = Math.sin(yaw)
    let minY = terrainHeight(x, z)
    for (const cx of [-hw, hw]) {
      for (const cz of [-hd, hd]) {
        const py = terrainHeight(x + cx * cos + cz * sin, z - cx * sin + cz * cos)
        if (py < minY) minY = py
      }
    }
    const bot = minY - 0.9
    addStatic(staticBoxes, hex, x, (bot + topY) * 0.5, z, sx, Math.max(0.5, topY - bot), sz, yaw)
  }

  // ---------- 1. ORIENTATION LANDMARKS (CHUNKY CARTOON TOYBOX STYLE) ----------
  // 1A. Summit Fire Lookout Tower on the northern highland overlooking the whole valley (legs deeply rooted on slope!)
  const lookout = { x: 6, z: -50 }
  const towerY = terrainHeight(lookout.x, lookout.z)
  const towerMinY = Math.min(
    terrainHeight(lookout.x - 1.45, lookout.z - 1.45),
    terrainHeight(lookout.x + 1.45, lookout.z - 1.45),
    terrainHeight(lookout.x - 1.45, lookout.z + 1.45),
    terrainHeight(lookout.x + 1.45, lookout.z + 1.45),
  )
  const legBottom = towerMinY - 1.4
  const legTop = towerY + 9.4
  const legH = legTop - legBottom
  for (const sx of [-1.45, 1.45]) {
    for (const sz of [-1.45, 1.45]) {
      addStatic(staticBoxes, "#7c573c", lookout.x + sx, (legBottom + legTop) * 0.5, lookout.z + sz, 0.3, legH, 0.3, 0, sz * -0.03, sx * 0.03)
      staticObstacles.push([lookout.x + sx, lookout.z + sz, 0.28])
    }
  }
  // Cross bracing & observation deck
  for (const h of [2.4, 5.2, 7.8]) {
    addStatic(staticBoxes, "#9c704c", lookout.x, towerY + h, lookout.z + 1.25, 2.7, 0.16, 0.16)
    addStatic(staticBoxes, "#9c704c", lookout.x, towerY + h, lookout.z - 1.25, 2.7, 0.16, 0.16)
    addStatic(staticBoxes, "#9c704c", lookout.x + 1.25, towerY + h, lookout.z, 0.16, 0.16, 2.7)
    addStatic(staticBoxes, "#9c704c", lookout.x - 1.25, towerY + h, lookout.z, 0.16, 0.16, 2.7)
  }
  addStatic(staticBoxes, "#c78d57", lookout.x, towerY + 9.4, lookout.z, 4.4, 0.3, 4.4) // walkway deck
  addStatic(staticBoxes, "#fff0d6", lookout.x, towerY + 10.6, lookout.z, 2.8, 2.1, 2.8) // cabin walls
  addStatic(staticGlows, "#ffe39c", lookout.x, towerY + 10.75, lookout.z, 2.86, 0.85, 2.3) // glowing wrap windows
  addStatic(staticGlows, "#ffe39c", lookout.x, towerY + 10.75, lookout.z, 2.3, 0.85, 2.86)
  addStatic(staticCones, "#c95843", lookout.x, towerY + 12.6, lookout.z, 4.7, 2.0, 4.7, Math.PI / 4) // red hip roof
  addStatic(staticCyls, "#5c6d75", lookout.x, towerY + 14.1, lookout.z, 0.12, 1.6, 0.12) // central beacon mast
  addStatic(staticCyls, "#5c6d75", lookout.x + 1.1, towerY + 11.75, lookout.z + 1.1, 0.08, 1.0, 0.08) // anemometer support mast!
  // Animated anemometer + blinking red night beacon on summit tower
  const towerBeaconMat = track(new THREE.MeshBasicMaterial({ color: "#ff4238" }))
  const towerBeacon = new THREE.Mesh(puffGeo, towerBeaconMat)
  towerBeacon.position.set(lookout.x, towerY + 14.9, lookout.z)
  towerBeacon.scale.setScalar(0.32)
  root.add(towerBeacon)
  const anemometer = new THREE.Group()
  anemometer.position.set(lookout.x + 1.1, towerY + 12.25, lookout.z + 1.1)
  const anemoArmA = new THREE.Mesh(boxGeo, matSolid)
  anemoArmA.scale.set(0.95, 0.06, 0.06)
  const anemoArmB = new THREE.Mesh(boxGeo, matSolid)
  anemoArmB.scale.set(0.06, 0.06, 0.95)
  anemometer.add(anemoArmA, anemoArmB)
  root.add(anemometer)

  // 1B. Stone-and-Timber Lantern Gateposts flanking courtyard exits (zero overhead bar blocking camera or road!)
  for (const ax of [18.5, -18.5]) {
    for (const side of [-1, 1]) {
      const pz = 8 + side * 3.95
      const py = terrainHeight(ax, pz)
      addStatic(staticBoxes, "#8e8276", ax, py + 0.25, pz, 0.92, 1.4, 0.92) // grounded stone plinth
      addStatic(staticCyls, "#7d5438", ax, py + 1.45, pz, 0.34, 1.5, 0.34) // timber post
      addStatic(staticBoxes, "#3a2530", ax, py + 2.22, pz, 0.56, 0.12, 0.56) // lantern base
      addStatic(staticGlows, "#ffe194", ax, py + 2.52, pz, 0.38, 0.48, 0.38) // warm lantern
      addStatic(staticCones, "#3a2530", ax, py + 2.9, pz, 0.68, 0.32, 0.68, Math.PI / 4) // lantern cap
      staticObstacles.push([ax, pz, 0.48])
    }
  }

  // 1C. Spinning Wooden Watermill seated on dry north riverbank (-10, -29.2) with deep stone pier foundation
  const millPos = { x: -10, z: -29.2 }
  const millY = terrainHeight(millPos.x, millPos.z)
  groundedPlinth("#8e8276", millPos.x, millY + 0.12, millPos.z, 3.7, 3.5)
  addStatic(staticBoxes, "#d9c29c", millPos.x, millY + 1.4, millPos.z, 3.4, 2.8, 3.2)
  addStatic(staticCones, "#9c5646", millPos.x, millY + 3.6, millPos.z, 4.8, 1.9, 4.8, Math.PI / 4)
  addStatic(staticGlows, "#ffdf9a", millPos.x, millY + 1.5, millPos.z + 1.63, 0.85, 0.85, 0.06)
  staticObstacles.push([millPos.x, millPos.z, 2.1])
  const millWheel = new THREE.Group()
  millWheel.position.set(millPos.x, millY + 0.95, millPos.z + 1.85)
  const wheelMat = track(new THREE.MeshStandardMaterial({ color: "#7f5539", roughness: 0.9, flatShading: true }))
  for (let i = 0; i < 6; i++) {
    const spoke = new THREE.Mesh(boxGeo, wheelMat)
    spoke.scale.set(2.3, 0.16, 0.32)
    spoke.rotation.z = (i * Math.PI) / 6
    millWheel.add(spoke)
  }
  root.add(millWheel)

  // 1D. Wooden Lake/River Dock + Bobbing Pastel Rowboat at (10.5, -14.2)
  const dockPos = { x: 10.5, z: -14.2 }
  const dockY = WATER_Y + 0.32
  addStatic(staticBoxes, "#a9774d", dockPos.x, dockY, dockPos.z - 1.4, 2.2, 0.16, 4.4)
  for (const sx of [-0.95, 0.95]) {
    for (const sz of [0.2, -1.4, -3.0]) {
      addStatic(staticCyls, "#6e4d34", dockPos.x + sx, dockY - 0.55, dockPos.z + sz, 0.18, 1.35, 0.18)
    }
  }
  staticObstacles.push([dockPos.x, dockPos.z, 1.2])
  const boat = new THREE.Group()
  boat.position.set(dockPos.x + 1.9, WATER_Y + 0.08, dockPos.z - 2.6)
  const boatHullMat = track(new THREE.MeshStandardMaterial({ color: "#e87a5d", roughness: 0.85, flatShading: true }))
  const boatSeatMat = track(new THREE.MeshStandardMaterial({ color: "#fff1d4", roughness: 0.85, flatShading: true }))
  const hull = new THREE.Mesh(boxGeo, boatHullMat)
  hull.scale.set(1.05, 0.34, 2.2)
  const seat = new THREE.Mesh(boxGeo, boatSeatMat)
  seat.scale.set(0.88, 0.08, 0.42)
  seat.position.y = 0.12
  boat.add(hull, seat)
  root.add(boat)

  // 1E. Sculpted Cliff Waterfall with Custom Animated GLSL Flowing Foam Shader at (-36, -24.5)
  const wfPos = { x: -36, z: -24.5 }
  const wfTopY = Math.max(WATER_Y + 4.6, terrainHeight(wfPos.x, wfPos.z - 3.5))
  const wfHeight = wfTopY - WATER_Y + 0.35
  // Layered granite cliff buttresses & mossy top cap framing the cascade cleanly
  for (const [ox, oz, s, col] of [
    [-2.0, -1.7, 2.5, "#747a82"],
    [2.0, -1.6, 2.4, "#6c727b"],
    [0, -2.9, 3.1, "#7c838a"],
    [-1.1, -2.5, 2.6, "#637d5b"],
    [1.2, -2.4, 2.5, "#607a58"],
  ] as const) {
    addStatic(staticCones, col, wfPos.x + ox, WATER_Y + s * 0.82 - 0.5, wfPos.z + oz, s * 1.5, s * 2.55, s * 1.4, ox)
  }
  const wfGeo = track(new THREE.PlaneGeometry(2.5, wfHeight, 10, 18))
  const wfP = wfGeo.getAttribute("position")
  for (let i = 0; i < wfP.count; i++) {
    const vNorm = (wfP.getY(i) + wfHeight * 0.5) / wfHeight // 0 bottom -> 1 crest
    // Parabolic arching water trajectory spilling smoothly over cliff crest into plunge pool
    const archZ = (1 - vNorm * vNorm) * 1.15
    wfP.setZ(i, archZ)
  }
  wfGeo.computeVertexNormals()
  const wfUniforms = { uTime: { value: 0 }, uNight: { value: 0 } }
  const wfMat = track(
    new THREE.ShaderMaterial({
      uniforms: wfUniforms,
      transparent: true,
      side: THREE.DoubleSide,
      depthWrite: false,
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: `
        uniform float uTime;
        uniform float uNight;
        varying vec2 vUv;
        void main() {
          float flow1 = sin(vUv.x * 18.0 + sin(vUv.y * 8.0 + uTime * 7.5)) * 0.5 + 0.5;
          float flow2 = sin(vUv.x * 32.0 - uTime * 2.2) * cos(vUv.y * 22.0 + uTime * 11.5) * 0.5 + 0.5;
          float streaks = smoothstep(0.32, 0.88, flow1 * 0.55 + flow2 * 0.65);
          float crestFoam = smoothstep(0.76, 1.0, vUv.y);
          float splashFoam = smoothstep(0.24, 0.0, vUv.y);
          float edgeFade = smoothstep(0.0, 0.14, vUv.x) * smoothstep(1.0, 0.86, vUv.x);
          vec3 waterCol = mix(vec3(0.22, 0.72, 0.78), vec3(0.12, 0.36, 0.46), uNight * 0.65);
          vec3 foamCol = mix(vec3(0.92, 0.98, 1.0), vec3(0.68, 0.80, 0.90), uNight * 0.6);
          vec3 col = mix(waterCol, foamCol, clamp(streaks * 0.62 + crestFoam * 0.75 + splashFoam * 0.85, 0.0, 1.0));
          float alpha = edgeFade * (0.72 + streaks * 0.22 + splashFoam * 0.18);
          gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.95));
        }`,
    }),
  )
  const wfMesh = new THREE.Mesh(wfGeo, wfMat)
  wfMesh.position.set(wfPos.x, (WATER_Y + wfTopY) * 0.5 - 0.1, wfPos.z - 1.55)
  root.add(wfMesh)

  // 1F. Stacked Timber Log Piles & Fluttering Wind Banner (giant background mountains removed per user request!)
  for (const [lx, lz, lyaw] of [[14, -31.5, 0.3], [-19, -33.2, -0.4], [35, 14.5, 1.1]]) {
    const ly = terrainHeight(lx, lz)
    for (let row = 0; row < 2; row++) {
      for (let k = 0; k < 3 - row; k++) {
        const off = (k - (2 - row) * 0.5) * 0.46
        addStatic(
          staticCyls,
          row === 0 ? "#8a5c3c" : "#a06d48",
          lx + Math.cos(lyaw) * off,
          ly + 0.16 + row * 0.38,
          lz - Math.sin(lyaw) * off,
          0.42,
          2.2,
          0.42,
          lyaw,
          Math.PI / 2,
        )
      }
    }
    staticObstacles.push([lx, lz, 1.15])
  }

  // Fluttering wind banner beside the Summit Lookout Tower
  const flagPoleX = lookout.x - 2.9
  const flagPoleZ = lookout.z + 2.4
  const flagPoleY = terrainHeight(flagPoleX, flagPoleZ)
  addStatic(staticCyls, "#526068", flagPoleX, flagPoleY + 2.2, flagPoleZ, 0.1, 4.4, 0.1)
  const flagSegs: THREE.Mesh[] = []
  const flagMat = track(new THREE.MeshStandardMaterial({ color: "#ff6a4d", roughness: 0.85, side: THREE.DoubleSide }))
  for (let i = 0; i < 4; i++) {
    const seg = new THREE.Mesh(boxGeo, flagMat)
    seg.scale.set(0.42, 0.56, 0.04)
    seg.position.set(flagPoleX + 0.24 + i * 0.4, flagPoleY + 4.05, flagPoleZ)
    root.add(seg)
    flagSegs.push(seg)
  }

  // Retroreflective cat's-eye studs flush on highway edges (skipping ALL branch road junctions!)
  const studPositions: Array<[number, number, number]> = []
  for (let i = 4; i < HIGHWAY_POINTS.length - 6; i += 10) {
    const p = HIGHWAY_POINTS[i]
    if (Math.abs(p.x) <= 16.5 && Math.abs(p.z) <= 13.5) continue
    const nxt = HIGHWAY_POINTS[(i + 1) % HIGHWAY_POINTS.length]
    const h = Math.atan2(nxt.x - p.x, nxt.z - p.z)
    for (const side of [-1, 1]) {
      const sx = p.x + side * 2.52 * Math.cos(h)
      const sz = p.z - side * 2.52 * Math.sin(h)
      let inBranch = false
      for (const br of BRANCH_ROADS) {
        for (let k = 0; k < br.points.length; k += 2) {
          const bp = br.points[k]
          if (Math.hypot(sx - bp.x, sz - bp.z) < br.halfWidth + 2.4) { inBranch = true; break }
        }
        if (inBranch) break
      }
      if (inBranch) continue
      studPositions.push([sx, driveHeight(sx, sz) + 0.045, sz])
    }
  }
  const studMat = track(new THREE.MeshBasicMaterial({ color: "#ffd57a" }))
  const studMesh = track(new THREE.InstancedMesh(boxGeo, studMat, Math.max(1, studPositions.length)))
  studPositions.forEach(([x, y, z], idx) => {
    dummy.position.set(x, y, z)
    dummy.rotation.set(0, 0, 0)
    dummy.scale.set(0.12, 0.032, 0.12)
    dummy.updateMatrix()
    studMesh.setMatrixAt(idx, dummy.matrix)
  })
  studMesh.instanceMatrix.needsUpdate = true
  root.add(studMesh)

  // ---------- 1G. WEST GRANITE DRIVE-THROUGH CAVE (ON 100% LEVEL DRY WESTERN RIDGE!) ----------
  const cave = { x: -64, z: 4.5 }
  const canyonRoad = BRANCH_ROADS.find((b) => b.id === "canyon")
  const caveRoofEntries: StaticEntry[] = []
  const cavePoints: Array<{ x: number; y: number; z: number; yaw: number }> = []
  if (canyonRoad) {
    const pts = canyonRoad.points
    for (let i = 1; i < pts.length - 1; i += 2) {
      const p = pts[i]
      if (p.x > -57.2 || p.x < -70.8) continue
      const prev = pts[i - 1]
      const nxt = pts[i + 1]
      const yaw = Math.atan2(nxt.x - prev.x, nxt.z - prev.z)
      cavePoints.push({ x: p.x, y: driveHeight(p.x, p.z), z: p.z, yaw })
    }
  }
  const caveRockPalette = ["#6a6875", "#7a7785", "#5c5968", "#878390"]
  for (let i = 0; i < cavePoints.length; i++) {
    const cp = cavePoints[i]
    const rightX = Math.cos(cp.yaw)
    const rightZ = -Math.sin(cp.yaw)
    const isPortal = i === 0 || i === cavePoints.length - 1
    const colA = caveRockPalette[i % caveRockPalette.length]
    const colB = caveRockPalette[(i + 2) % caveRockPalette.length]

    // Left & right granite side walls deeply grounded into the flat ridge (leaving wide 4.5 m clear driving passage!)
    for (const side of [-1, 1]) {
      const wx = cp.x + rightX * side * 2.95
      const wz = cp.z + rightZ * side * 2.95
      const sideGroundY = Math.min(cp.y, terrainHeight(wx, wz)) - 1.5
      const wallTopY = cp.y + 3.85
      const wallH = wallTopY - sideGroundY
      addStatic(staticBoxes, colA, wx, (sideGroundY + wallTopY) * 0.5, wz, 1.55, wallH, isPortal ? 2.15 : 1.95, cp.yaw)
      const ox = wx + rightX * side * 0.95
      const oz = wz + rightZ * side * 0.95
      const outerGroundY = Math.min(sideGroundY, terrainHeight(ox, oz) - 1.4)
      const outerH = cp.y + 3.6 - outerGroundY
      addStatic(staticCones, colB, ox, outerGroundY + outerH * 0.5, oz, 2.8, outerH, 2.6, cp.yaw + side)
      staticObstacles.push([wx, wz, 0.62])
    }

    // Upper granite arch ribs seated flush atop the left/right rock walls + grassy ridge cap
    addStatic(caveRoofEntries, colA, cp.x, cp.y + 4.2, cp.z, 7.2, 1.1, 2.05, cp.yaw)
    addStatic(caveRoofEntries, colB, cp.x + rightX * 1.1, cp.y + 4.85, cp.z + rightZ * 1.1, 4.4, 0.95, 2.0, cp.yaw + 0.12)
    addStatic(caveRoofEntries, "#5d8258", cp.x - rightX * 0.6, cp.y + 5.1, cp.z - rightZ * 0.6, 5.2, 0.58, 1.95, cp.yaw)

    // Wall-mounted iron bracket lanterns & ground-rooted glowing crystals (ZERO floating!)
    if (i % 2 === 1) {
      const lx = cp.x + rightX * 2.12
      const lz = cp.z + rightZ * 2.12
      addStatic(staticBoxes, "#3b353e", cp.x + rightX * 2.38, cp.y + 2.55, cp.z + rightZ * 2.38, 0.6, 0.1, 0.1, cp.yaw)
      addStatic(staticGlows, "#ffd484", lx, cp.y + 2.38, lz, 0.24, 0.34, 0.24, cp.yaw)
      const cx = cp.x - rightX * 2.25
      const cz = cp.z - rightZ * 2.25
      const crysY = Math.min(cp.y, terrainHeight(cx, cz))
      addStatic(staticGlows, "#b694ff", cx, crysY + 0.4, cz, 0.26, 0.9, 0.26, cp.yaw + 0.4, 0.14, -0.22)
      addStatic(staticGlows, "#7fe3e8", cx + rightX * 0.14, crysY + 0.28, cz + rightZ * 0.14, 0.2, 0.64, 0.2, cp.yaw - 0.3, -0.12, 0.26)
    }
    if (isPortal) {
      for (const side of [-1, 1]) {
        const px = cp.x + rightX * side * 2.18
        const pz = cp.z + rightZ * side * 2.18
        addStatic(staticBoxes, "#3b353e", cp.x + rightX * side * 2.45, cp.y + 2.35, cp.z + rightZ * side * 2.45, 0.6, 0.12, 0.12, cp.yaw)
        addStatic(staticGlows, "#ffcf73", px, cp.y + 2.18, pz, 0.28, 0.38, 0.28, cp.yaw)
      }
    }
  }
  const matCaveRoof = track(
    new THREE.MeshStandardMaterial({
      color: "#ffffff",
      roughness: 0.92,
      flatShading: true,
      transparent: true,
      opacity: 1,
    }),
  )
  let caveRoofMesh: THREE.InstancedMesh | null = null
  if (caveRoofEntries.length) {
    caveRoofMesh = track(new THREE.InstancedMesh(boxGeo, matCaveRoof, caveRoofEntries.length))
    for (let i = 0; i < caveRoofEntries.length; i++) {
      caveRoofMesh.setMatrixAt(i, caveRoofEntries[i].matrix)
      caveRoofMesh.setColorAt(i, caveRoofEntries[i].color)
    }
    caveRoofMesh.castShadow = true
    caveRoofMesh.receiveShadow = true
    caveRoofMesh.instanceMatrix.needsUpdate = true
    if (caveRoofMesh.instanceColor) caveRoofMesh.instanceColor.needsUpdate = true
    root.add(caveRoofMesh)
  }
  const caveLight = new THREE.PointLight("#ffbe6b", 7, 16, 1.6)
  caveLight.position.set(cave.x, driveHeight(cave.x, cave.z) + 2.9, cave.z)
  caveLight.visible = false
  root.add(caveLight)

  // ---------- 1H. LIVELY COUNTRYSIDE TOWN SQUARE (CAFE, FOUNTAIN, MARKET, COTTAGES, WINDMILL) ----------
  const town = { x: 59.5, z: 14.5 }
  const townFountainPos = { x: 60.5, z: 8.8 }
  const cafePos = { x: 52.5, z: 7.6 }
  const cafeY = terrainHeight(cafePos.x, cafePos.z)
  const fountainY = terrainHeight(townFountainPos.x, townFountainPos.z)

  // Cobblestone pedestrian plaza aprons seated flush on the 100% level Town Square plateau (y = 2.4!)
  groundedPlinth("#cfc4b2", 58.6, fountainY + 0.04, 8.2, 13.5, 6.2, -0.22)
  groundedPlinth("#d4c8b6", 57.5, terrainHeight(57.5, 21.0) + 0.04, 21.0, 12.2, 5.4, -0.24)

  // Tiered stone fountain at north town plaza
  addStatic(staticCyls, "#a89f94", townFountainPos.x, fountainY + 0.22, townFountainPos.z, 3.0, 0.85, 3.0)
  addStatic(staticCyls, "#67cad6", townFountainPos.x, fountainY + 0.56, townFountainPos.z, 2.52, 0.24, 2.52)
  addStatic(staticCyls, "#b8afa3", townFountainPos.x, fountainY + 1.15, townFountainPos.z, 0.56, 1.45, 0.56)
  addStatic(staticCyls, "#cfc6b8", townFountainPos.x, fountainY + 1.5, townFountainPos.z, 1.45, 0.24, 1.45)
  staticObstacles.push([townFountainPos.x, townFountainPos.z, 1.6])

  // Cozy Village Cafe / Bakery with deep grounded stone plinth, striped awning, glowing windows, chimney & sidewalk tables
  const cafeYaw = -0.26
  groundedPlinth("#8e8276", cafePos.x, cafeY + 0.14, cafePos.z, 4.9, 3.9, cafeYaw)
  addStatic(staticBoxes, "#fff0d8", cafePos.x, cafeY + 1.45, cafePos.z, 4.6, 2.9, 3.6, cafeYaw)
  addStatic(staticCones, "#c95b45", cafePos.x, cafeY + 3.65, cafePos.z, 6.4, 1.85, 5.2, cafeYaw + Math.PI / 4)
  addStatic(staticBoxes, "#8e6248", cafePos.x - 1.35, cafeY + 4.1, cafePos.z - 0.6, 0.58, 1.35, 0.58, cafeYaw) // chimney
  addStatic(staticGlows, "#ffe194", cafePos.x + 0.35, cafeY + 1.35, cafePos.z + 1.8, 2.4, 0.92, 0.12, cafeYaw) // shop window
  // Striped awning slabs
  for (let s = -2; s <= 2; s++) {
    const ox = Math.cos(cafeYaw) * s * 0.72
    const oz = -Math.sin(cafeYaw) * s * 0.72
    addStatic(
      staticBoxes,
      s % 2 === 0 ? "#e8634a" : "#fff5e4",
      cafePos.x + ox + Math.sin(cafeYaw) * 2.1,
      cafeY + 2.25,
      cafePos.z + oz + Math.cos(cafeYaw) * 2.1,
      0.72,
      0.12,
      1.15,
      cafeYaw,
      0.24,
    )
  }
  staticObstacles.push([cafePos.x, cafePos.z, 2.55])
  // Two sidewalk cafe tables with parasols tucked well onto the pedestrian apron (strictly clear of cobble street!)
  for (const [tx, tz, pCol] of [[52.4, 9.4, "#ff7b59"], [55.2, 9.6, "#54b8c8"]] as const) {
    const ty = terrainHeight(tx, tz)
    addStatic(staticCyls, "#8c5c3e", tx, ty + 0.34, tz, 0.14, 0.86, 0.14)
    addStatic(staticCyls, "#f5e3c6", tx, ty + 0.78, tz, 0.92, 0.1, 0.92)
    addStatic(staticCyls, "#704d38", tx, ty + 1.45, tz, 0.08, 1.35, 0.08)
    addStatic(staticCones, pCol, tx, ty + 2.18, tz, 1.75, 0.45, 1.75)
    staticObstacles.push([tx, tz, 0.52])
  }

  // Warm cozy porch lights tucked directly underneath the Cafe awning eave (ZERO floating lights over the road!)
  for (let s = -2; s <= 2; s++) {
    const ox = Math.cos(cafeYaw) * s * 0.82
    const oz = -Math.sin(cafeYaw) * s * 0.82
    addStatic(
      staticGlows,
      s % 2 === 0 ? "#ffd97d" : "#ffac6b",
      cafePos.x + ox + Math.sin(cafeYaw) * 2.25,
      cafeY + 2.02,
      cafePos.z + oz + Math.cos(cafeYaw) * 2.25,
      0.16,
      0.16,
      0.16,
      cafeYaw,
    )
  }

  // Two Colorful Farmers' Market Stalls (every corner post grounded individually into soil!)
  const stalls: Array<{ x: number; z: number; yaw: number; roofA: string; roofB: string; crateCol: string }> = [
    { x: 66.8, z: 10.8, yaw: -0.32, roofA: "#5bb59a", roofB: "#fff4e0", crateCol: "#e67e45" },
    { x: 55.5, z: 19.8, yaw: Math.PI - 0.26, roofA: "#f4b942", roofB: "#fff4e0", crateCol: "#e8647a" },
  ]
  for (const st of stalls) {
    const sy = terrainHeight(st.x, st.z)
    for (const px of [-1.2, 1.2]) {
      for (const pz of [-0.75, 0.75]) {
        const rx = st.x + px * Math.cos(st.yaw) + pz * Math.sin(st.yaw)
        const rz = st.z - px * Math.sin(st.yaw) + pz * Math.cos(st.yaw)
        const postBot = Math.min(sy, terrainHeight(rx, rz)) - 0.45
        const postTop = sy + 2.3
        addStatic(staticCyls, "#7d553a", rx, (postBot + postTop) * 0.5, rz, 0.12, postTop - postBot, 0.12)
      }
    }
    addStatic(staticBoxes, "#8e7f72", st.x, sy - 0.06, st.z, 2.6, 0.55, 1.35, st.yaw)
    addStatic(staticBoxes, "#b87c4c", st.x, sy + 0.55, st.z, 2.5, 0.95, 1.25, st.yaw)
    addStatic(staticBoxes, st.crateCol, st.x - 0.5, sy + 1.16, st.z, 0.65, 0.34, 0.65, st.yaw + 0.1)
    addStatic(staticBoxes, "#79b859", st.x + 0.55, sy + 1.16, st.z, 0.65, 0.34, 0.65, st.yaw - 0.15)
    addStatic(staticBoxes, st.roofA, st.x, sy + 2.35, st.z, 2.85, 0.18, 1.95, st.yaw, 0.16)
    addStatic(staticBoxes, st.roofB, st.x, sy + 2.45, st.z, 1.25, 0.16, 1.96, st.yaw, 0.16)
    staticObstacles.push([st.x, st.z, 1.55])
  }

  // Two Cozy Town Cottages on dry ground with grounded stone plinths & glowing windows
  const townHouses: Array<{ x: number; z: number; yaw: number; wall: string; roof: string }> = [
    { x: 65.2, z: 23.0, yaw: Math.PI - 0.3, wall: "#fae5d3", roof: "#c95b45" },
    { x: 48.8, z: 17.8, yaw: Math.PI - 0.25, wall: "#ddecf2", roof: "#5b738f" },
  ]
  for (const h of townHouses) {
    const hy = terrainHeight(h.x, h.z)
    groundedPlinth("#8e8276", h.x, hy + 0.14, h.z, 4.1, 3.7, h.yaw)
    addStatic(staticBoxes, h.wall, h.x, hy + 1.35, h.z, 3.8, 2.7, 3.4, h.yaw)
    addStatic(staticCones, h.roof, h.x, hy + 3.45, h.z, 5.4, 1.85, 5.0, h.yaw + Math.PI / 4)
    addStatic(staticGlows, "#ffe196", h.x + Math.sin(h.yaw) * 1.72, hy + 1.35, h.z + Math.cos(h.yaw) * 1.72, 1.45, 0.85, 0.1, h.yaw)
    staticObstacles.push([h.x, h.z, 2.3])
  }

  // Town streetlamps (safely off the cobble street!) & white picket fence border along town edge
  const townLampLight = new THREE.PointLight("#ffc473", 0, 18, 1.6)
  townLampLight.position.set(townFountainPos.x, fountainY + 3.6, townFountainPos.z + 1.5)
  townLampLight.visible = false
  root.add(townLampLight)
  for (const [lx, lz] of [[57.4, 9.8], [63.5, 10.6], [51.8, 16.8], [62.2, 20.2]]) {
    const ly = terrainHeight(lx, lz)
    addStatic(staticCyls, "#3f2e3a", lx, ly + 1.35, lz, 0.12, 3.15, 0.12)
    addStatic(staticGlows, "#ffe296", lx, ly + 2.95, lz, 0.34, 0.42, 0.34)
    staticObstacles.push([lx, lz, 0.2])
  }
  for (let i = 0; i < 6; i++) {
    const fx = 44.5 + i * 1.15
    const fz = 16.8 + i * 0.22
    const fy = terrainHeight(fx, fz)
    addStatic(staticBoxes, "#f7efe4", fx, fy + 0.42, fz, 0.14, 1.05, 0.14)
    if (i < 5) addStatic(staticBoxes, "#f7efe4", fx + 0.56, fy + 0.56, fz + 0.11, 1.15, 0.12, 0.08, -0.19)
  }

  // Hilltop Rotating Windmill seated on the 100% level overlook pad (84.5, 31.0)
  const windmillPos = { x: 84.5, z: 31.0 }
  const wmY = terrainHeight(windmillPos.x, windmillPos.z)
  groundedPlinth("#8e8276", windmillPos.x, wmY + 0.15, windmillPos.z, 3.8, 3.8)
  addStatic(staticCyls, "#f7e9d3", windmillPos.x, wmY + 3.1, windmillPos.z, 3.2, 6.2, 3.2)
  addStatic(staticCones, "#c45742", windmillPos.x, wmY + 7.1, windmillPos.z, 3.9, 2.1, 3.9)
  addStatic(staticGlows, "#ffe196", windmillPos.x, wmY + 1.7, windmillPos.z - 1.58, 0.8, 1.1, 0.1)
  staticObstacles.push([windmillPos.x, windmillPos.z, 1.9])
  const windmillBlades = new THREE.Group()
  windmillBlades.position.set(windmillPos.x, wmY + 5.7, windmillPos.z - 1.72)
  const sailWoodMat = track(new THREE.MeshStandardMaterial({ color: "#8c5c3a", roughness: 0.88, flatShading: true }))
  const sailClothMat = track(new THREE.MeshStandardMaterial({ color: "#fff5e4", roughness: 0.9, flatShading: true }))
  for (let i = 0; i < 4; i++) {
    const arm = new THREE.Group()
    arm.rotation.z = (i * Math.PI) / 2
    const spar = new THREE.Mesh(boxGeo, sailWoodMat)
    spar.scale.set(0.16, 4.1, 0.12)
    spar.position.y = 2.05
    const cloth = new THREE.Mesh(boxGeo, sailClothMat)
    cloth.scale.set(0.72, 3.2, 0.05)
    cloth.position.set(0.38, 2.35, 0.04)
    arm.add(spar, cloth)
    windmillBlades.add(arm)
  }
  root.add(windmillBlades)

  // 4 Cheerful Strolling Townspeople around Town Square sidewalks
  interface TownWalker {
    group: THREE.Group
    leftLeg: THREE.Mesh
    rightLeg: THREE.Mesh
    cx: number
    cz: number
    rx: number
    rz: number
    speed: number
    phase: number
  }
  // 4 Cheerful Strolling Townspeople staying strictly on dry pedestrian plazas (≥ 5.5 m clear of road!)
  const walkerPalette = ["#e8634a", "#4fa3b8", "#e8a838", "#7c67b8"]
  const walkerPaths: Array<[number, number, number, number, number]> = [
    [60.5, 7.2, 1.7, 0.9, 0.42],
    [56.4, 7.6, 1.4, 0.85, -0.36],
    [56.8, 22.0, 2.0, 0.95, 0.38],
    [62.2, 22.2, 1.5, 0.9, -0.44],
  ]
  const townsfolk: TownWalker[] = walkerPaths.map(([cx, cz, rx, rz, spd], idx) => {
    const g = new THREE.Group()
    const coatMat = track(new THREE.MeshStandardMaterial({ color: walkerPalette[idx], roughness: 0.85, flatShading: true }))
    const headMat = track(new THREE.MeshStandardMaterial({ color: "#f6cfa8", roughness: 0.85, flatShading: true }))
    const legMat = track(new THREE.MeshStandardMaterial({ color: "#3d2c3c", roughness: 0.9, flatShading: true }))
    const torso = new THREE.Mesh(boxGeo, coatMat)
    torso.scale.set(0.36, 0.56, 0.24)
    torso.position.y = 0.72
    const head = new THREE.Mesh(puffGeo, headMat)
    head.scale.setScalar(0.34)
    head.position.y = 1.18
    const leftLeg = new THREE.Mesh(boxGeo, legMat)
    leftLeg.scale.set(0.12, 0.44, 0.14)
    leftLeg.position.set(-0.09, 0.22, 0)
    const rightLeg = new THREE.Mesh(boxGeo, legMat)
    rightLeg.scale.set(0.12, 0.44, 0.14)
    rightLeg.position.set(0.09, 0.22, 0)
    g.add(torso, head, leftLeg, rightLeg)
    root.add(g)
    return { group: g, leftLeg, rightLeg, cx, cz, rx, rz, speed: spd, phase: idx * 1.55 }
  })

  // ---------- 1I. SOUTH MEADOW FARMSTEAD (RED BARN, SILO, HAY BALES & GRAZING COWS) ----------
  const farm = { x: 9.0, z: 47.8 }
  const farmY = terrainHeight(farm.x, farm.z)
  // Iconic Red Barn facing North toward South Meadow Lane with deep grounded stone foundation
  groundedPlinth("#8c8276", farm.x, farmY + 0.15, farm.z, 5.5, 4.5)
  addStatic(staticBoxes, "#bf4338", farm.x, farmY + 1.85, farm.z, 5.2, 3.7, 4.2)
  addStatic(staticCones, "#4e4652", farm.x, farmY + 4.55, farm.z, 7.2, 2.1, 6.2, Math.PI / 4)
  addStatic(staticBoxes, "#fff3df", farm.x, farmY + 1.15, farm.z - 2.12, 1.8, 2.2, 0.08) // barn door frame
  addStatic(staticBoxes, "#bf4338", farm.x, farmY + 1.15, farm.z - 2.14, 1.52, 1.92, 0.08)
  addStatic(staticBoxes, "#fff3df", farm.x, farmY + 1.15, farm.z - 2.16, 1.72, 0.14, 0.08, 0, 0, 0.72) // X brace
  addStatic(staticBoxes, "#fff3df", farm.x, farmY + 1.15, farm.z - 2.16, 1.72, 0.14, 0.08, 0, 0, -0.72)
  addStatic(staticGlows, "#ffe196", farm.x, farmY + 2.85, farm.z - 2.13, 0.75, 0.75, 0.08) // hayloft glow
  staticObstacles.push([farm.x, farm.z, 2.85])
  // Tall Cream & Red-Domed Grain Silo
  const siloX = 13.2
  const siloZ = 48.2
  const siloY = terrainHeight(siloX, siloZ)
  addStatic(staticCyls, "#efe1c8", siloX, siloY + 3.0, siloZ, 2.35, 6.0, 2.35)
  addStatic(staticCones, "#bf4338", siloX, siloY + 6.75, siloZ, 2.55, 1.65, 2.55)
  staticObstacles.push([siloX, siloZ, 1.35])
  // Rolled Golden Hay Bales
  for (const [hx, hz, hyaw] of [[3.8, 46.8, 0.4], [4.9, 48.2, -0.6], [15.4, 46.0, 0.9], [16.3, 47.4, 0.1]]) {
    const hy = terrainHeight(hx, hz)
    addStatic(staticCyls, "#e4b853", hx, hy + 0.56, hz, 1.12, 1.15, 1.12, hyaw, Math.PI / 2)
    staticObstacles.push([hx, hz, 0.65])
  }
  // Split-rail wooden pasture fence (posts deeply rooted into soil so zero gaps on uneven grass!)
  for (let i = 0; i <= 4; i++) {
    const fx = 0.6 + i * 1.4
    const fy = terrainHeight(fx, 44.5)
    addStatic(staticBoxes, "#8c6142", fx, fy + 0.35, 44.5, 0.14, 1.35, 0.14)
    if (i < 4) {
      addStatic(staticBoxes, "#9f704e", fx + 0.7, fy + 0.75, 44.5, 1.4, 0.1, 0.08)
      addStatic(staticBoxes, "#9f704e", fx + 0.7, fy + 0.42, 44.5, 1.4, 0.1, 0.08)
    }
  }
  // 3 Animated Grazing Spotted Cows in South Meadow Pasture
  interface CowAgent {
    group: THREE.Group
    head: THREE.Group
    phase: number
  }
  const cowWhiteMat = track(new THREE.MeshStandardMaterial({ color: "#faf3e8", roughness: 0.9, flatShading: true }))
  const cowSpotMat = track(new THREE.MeshStandardMaterial({ color: "#3d2f33", roughness: 0.9, flatShading: true }))
  const cowSpots: Array<[number, number, number]> = [
    [2.6, 46.8, 0.5],
    [4.2, 49.4, -1.2],
    [1.8, 49.0, 1.9],
  ]
  const cows: CowAgent[] = cowSpots.map(([cx, cz, cyaw], idx) => {
    const g = new THREE.Group()
    const body = new THREE.Mesh(boxGeo, cowWhiteMat)
    body.scale.set(0.68, 0.58, 1.18)
    body.position.y = 0.72
    const spot = new THREE.Mesh(boxGeo, cowSpotMat)
    spot.scale.set(0.7, 0.34, 0.48)
    spot.position.set(0, 0.78, -0.05)
    g.add(body, spot)
    for (const lx of [-0.22, 0.22]) {
      for (const lz of [-0.42, 0.42]) {
        const leg = new THREE.Mesh(boxGeo, cowSpotMat)
        leg.scale.set(0.13, 0.48, 0.13)
        leg.position.set(lx, 0.24, lz)
        g.add(leg)
      }
    }
    const head = new THREE.Group()
    head.position.set(0, 0.86, 0.62)
    const snout = new THREE.Mesh(boxGeo, cowWhiteMat)
    snout.scale.set(0.38, 0.34, 0.42)
    snout.position.set(0, 0, 0.16)
    head.add(snout)
    g.add(head)
    g.position.set(cx, terrainHeight(cx, cz), cz)
    g.rotation.y = cyaw
    root.add(g)
    return { group: g, head, phase: idx * 2.1 }
  })

  // ---------- 1J. SMALL STORYTELLING DETAILS (RIVER LILY PADS & DAYTIME BUTTERFLIES) ----------
  // Floating river lily pads & pastel lotus blossoms on calm central river water (clear of bridges & ford)
  for (const [lx, loff] of [[-16.5, 1.6], [-14.8, 2.2], [-4.5, -2.0], [-2.8, -1.5], [4.2, 1.8], [6.0, 2.3], [14.6, -1.9]]) {
    const lz = nearestRiver(lx, -20) + loff
    addStatic(staticCyls, "#5aa366", lx, WATER_Y + 0.03, lz, 0.78, 0.05, 0.78, lx)
    addStatic(staticCones, "#f7a8b8", lx + 0.08, WATER_Y + 0.14, lz - 0.06, 0.26, 0.22, 0.26)
  }

  // ---------- 2. INTERACTIVE DIEGETIC ROADSIDE STATIONS (SAFELY OFF-ROAD IN OPEN PULLOUT BAYS!) ----------
  const stations: Array<{ id: Exclude<StationKind, "none">; x: number; z: number; radius: number; label: string; ringColor: string }> = [
    { id: "wash", x: 31.5, z: 3.2, radius: 2.9, label: "River Wash Canopy", ringColor: "#58c4dd" },
    { id: "garage", x: -32.5, z: 2.8, radius: 2.9, label: "Tire & Tune Ramp", ringColor: "#ffc21f" },
    { id: "trial", x: 23.5, z: 16.0, radius: 2.8, label: "Circuit Time Trial", ringColor: "#ff6a4d" },
  ]
  const washPos = stations[0]
  const trialPos = stations[2]
  for (const st of stations) {
    const sy = driveHeight(st.x, st.z)
    // Pad outline ring
    const ringMat = track(new THREE.MeshBasicMaterial({ color: st.ringColor, transparent: true, opacity: 0.72, depthWrite: false }))
    const pad = new THREE.Mesh(ringGeo, ringMat)
    pad.position.set(st.x, sy + 0.06, st.z)
    pad.scale.setScalar(st.radius * 2.15)
    root.add(pad)
    if (st.id === "wash") {
      // Cute blue-roofed wooden wash canopy (in open east pullout bay, never blocking highway!)
      for (const sx of [-2.2, 2.2]) {
        for (const sz of [-1.55, 1.55]) {
          addStatic(staticCyls, "#8c6142", st.x + sx, sy + 1.35, st.z + sz, 0.2, 3.2, 0.2)
          staticObstacles.push([st.x + sx, st.z + sz, 0.22])
        }
      }
      addStatic(staticBoxes, "#56b4d3", st.x, sy + 3.05, st.z, 5.2, 0.34, 3.9)
      addStatic(staticGlows, "#e4f8ff", st.x, sy + 2.82, st.z, 3.5, 0.12, 0.22)
    } else if (st.id === "garage") {
      // Cute amber-roofed tune canopy + tool bench (in open west meadow bay, never blocking highway!)
      for (const sx of [-2.2, 2.2]) {
        for (const sz of [-1.55, 1.55]) {
          addStatic(staticCyls, "#6e5140", st.x + sx, sy + 1.35, st.z + sz, 0.2, 3.2, 0.2)
          staticObstacles.push([st.x + sx, st.z + sz, 0.22])
        }
      }
      addStatic(staticBoxes, "#e89e3c", st.x, sy + 3.05, st.z, 5.2, 0.34, 3.9)
      addStatic(staticBoxes, "#d9534f", st.x - 1.7, sy + 0.45, st.z - 1.25, 0.9, 1.05, 0.6)
    } else {
      // Trailhead signpost arch (safely off-road south-east clearing!)
      addStatic(staticCyls, "#7d5438", st.x - 2.0, sy + 1.3, st.z, 0.2, 3.1, 0.2)
      addStatic(staticCyls, "#7d5438", st.x + 2.0, sy + 1.3, st.z, 0.2, 3.1, 0.2)
      addStatic(staticBoxes, "#ff6a4d", st.x, sy + 2.65, st.z, 4.6, 0.42, 0.28)
      staticObstacles.push([st.x - 2.0, st.z, 0.22], [st.x + 2.0, st.z, 0.22])
    }
  }

  // Bake static landmark InstancedMeshes (4 draw calls for all landmarks!)
  function bakeStatic(entries: StaticEntry[], geo: THREE.BufferGeometry, mat: THREE.Material, shadows: boolean) {
    if (!entries.length) return
    const mesh = track(new THREE.InstancedMesh(geo, mat, entries.length))
    for (let i = 0; i < entries.length; i++) {
      mesh.setMatrixAt(i, entries[i].matrix)
      mesh.setColorAt(i, entries[i].color)
    }
    mesh.castShadow = shadows
    mesh.receiveShadow = true
    mesh.instanceMatrix.needsUpdate = true
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
    root.add(mesh)
  }
  bakeStatic(staticBoxes, boxGeo, matSolid, true)
  bakeStatic(staticCyls, cylGeo, matSolid, true)
  bakeStatic(staticCones, coneGeo, matSolid, true)
  bakeStatic(staticGlows, boxGeo, matGlow, false)

  // ---------- 3. CARTOON AI TRAFFIC ON HIGHWAY LOOP ----------
  const trafficLoop = buildTrafficLoop()
  interface TrafficAgent {
    group: THREE.Group
    brakeLightMat: THREE.MeshBasicMaterial
    headLightMat: THREE.MeshBasicMaterial
    wheels: THREE.Mesh[]
    idx: number
    speed: number
    maxSpeed: number
    lane: number
    x: number
    z: number
    yaw: number
    blockedTimer: number
    lastBrakeState: number
    lastHeadState: number
  }
  const trafficConfigs = [
    { name: "timber", color: "#4e7c59", roof: "#fff1d4", maxSpeed: 4.8, len: 2.35, startFrac: 0.14, logs: true },
    { name: "camper", color: "#6ab3a8", roof: "#fff4de", maxSpeed: 5.4, len: 2.15, startFrac: 0.40, logs: false },
    { name: "pickup", color: "#d96b43", roof: "#f7dcb8", maxSpeed: 5.9, len: 1.85, startFrac: 0.67, logs: false },
    { name: "ranger", color: "#5f8c6c", roof: "#f2e7d0", maxSpeed: 5.6, len: 1.9, startFrac: 0.86, logs: false },
  ] as const
  const trafficAgents: TrafficAgent[] = trafficConfigs.map((cfg) => {
    const g = new THREE.Group()
    const bodyMat = track(new THREE.MeshStandardMaterial({ color: cfg.color, roughness: 0.82, flatShading: true }))
    const roofMat = track(new THREE.MeshStandardMaterial({ color: cfg.roof, roughness: 0.84, flatShading: true }))
    const darkMat = track(new THREE.MeshStandardMaterial({ color: "#2b1d2d", roughness: 0.88, flatShading: true }))
    const brakeLightMat = track(new THREE.MeshBasicMaterial({ color: "#881b1b" }))
    const headLightMat = track(new THREE.MeshBasicMaterial({ color: "#fff0c2" }))

    const chassis = new THREE.Mesh(boxGeo, bodyMat)
    chassis.scale.set(1.06, 0.42, cfg.len)
    chassis.position.set(0, 0.44, 0)
    chassis.castShadow = chassis.receiveShadow = true
    g.add(chassis)

    const cab = new THREE.Mesh(boxGeo, roofMat)
    cab.scale.set(0.92, 0.44, cfg.logs ? 0.78 : cfg.len * 0.56)
    cab.position.set(0, 0.84, cfg.logs ? cfg.len * 0.24 : -0.1)
    cab.castShadow = true
    g.add(cab)

    if (cfg.logs) {
      const logMat = track(new THREE.MeshStandardMaterial({ color: "#8c5d3c", roughness: 0.9, flatShading: true }))
      for (const [lx, ly] of [[-0.24, 0.78], [0.24, 0.78], [0, 1.0]]) {
        const log = new THREE.Mesh(cylGeo, logMat)
        log.scale.set(0.28, 1.35, 0.28)
        log.rotation.x = Math.PI / 2
        log.position.set(lx, ly, -0.45)
        log.castShadow = true
        g.add(log)
      }
    }

    for (const sx of [-0.34, 0.34]) {
      const hl = new THREE.Mesh(boxGeo, headLightMat)
      hl.scale.set(0.18, 0.11, 0.06)
      hl.position.set(sx, 0.46, cfg.len * 0.5 + 0.02)
      const bl = new THREE.Mesh(boxGeo, brakeLightMat)
      bl.scale.set(0.18, 0.11, 0.06)
      bl.position.set(sx, 0.46, -cfg.len * 0.5 - 0.02)
      g.add(hl, bl)
    }

    const wheels: THREE.Mesh[] = []
    for (const wx of [-0.54, 0.54]) {
      for (const wz of [cfg.len * 0.31, -cfg.len * 0.31]) {
        const wh = new THREE.Mesh(cylGeo, darkMat)
        wh.rotation.z = Math.PI / 2
        wh.scale.set(0.46, 0.22, 0.46)
        wh.position.set(wx, 0.23, wz)
        wh.castShadow = true
        g.add(wh)
        wheels.push(wh)
      }
    }

    const startIdx = Math.floor(cfg.startFrac * trafficLoop.length)
    const p = trafficLoop[startIdx]
    const nxt = trafficLoop[(startIdx + 1) % trafficLoop.length]
    g.position.set(p.x, driveHeight(p.x, p.z), p.z)
    root.add(g)

    return {
      group: g,
      brakeLightMat,
      headLightMat,
      wheels,
      idx: startIdx,
      speed: cfg.maxSpeed * 0.7,
      maxSpeed: cfg.maxSpeed,
      lane: 1.05,
      x: p.x,
      z: p.z,
      yaw: Math.atan2(nxt.x - p.x, nxt.z - p.z),
      blockedTimer: 0,
      lastBrakeState: -1,
      lastHeadState: -1,
    }
  })
  const trafficObstacles: number[][] = trafficAgents.map(() => [0, 0, 0.95])

  // ---------- 4. AERIAL & VALLEY RECREATION (PARAGLIDERS, BALLOONS WITH RIGGING, KAYAKER) ----------
  const ropeMat = track(new THREE.MeshBasicMaterial({ color: "#4b3e48" }))
  const paragliders: Array<{ group: THREE.Group; phase: number; cx: number; cz: number; alt: number }> = []
  const gliderColors = ["#ff6b57", "#ffc21f", "#4cc3d9"]
  for (let i = 0; i < 3; i++) {
    const g = new THREE.Group()
    const canopyMat = track(new THREE.MeshStandardMaterial({ color: gliderColors[i], roughness: 0.8, flatShading: true }))
    const wing = new THREE.Mesh(boxGeo, canopyMat)
    wing.scale.set(2.8, 0.22, 0.95)
    wing.position.y = 1.25
    const pilot = new THREE.Mesh(boxGeo, matSolid)
    pilot.scale.set(0.32, 0.52, 0.32)
    // Suspension risers connecting canopy to pilot
    for (const rx of [-0.55, 0.55]) {
      const riser = new THREE.Mesh(cylGeo, ropeMat)
      riser.scale.set(0.03, 1.32, 0.03)
      riser.position.set(rx * 0.55, 0.64, 0)
      riser.rotation.z = rx > 0 ? 0.36 : -0.36
      g.add(riser)
    }
    g.add(wing, pilot)
    root.add(g)
    paragliders.push({ group: g, phase: i * 2.1, cx: -6 + i * 16, cz: -42 + (i % 2) * 8, alt: 16 + i * 2.5 })
  }

  const balloons: Array<{ group: THREE.Group; phase: number; cx: number; cz: number; alt: number }> = []
  const balloonColors = ["#f4845f", "#8ecae6"]
  for (let i = 0; i < 2; i++) {
    const g = new THREE.Group()
    const envMat = track(new THREE.MeshStandardMaterial({ color: balloonColors[i], roughness: 0.78, flatShading: true }))
    const basketMat = track(new THREE.MeshStandardMaterial({ color: "#8d6242", roughness: 0.9, flatShading: true }))
    const env = new THREE.Mesh(puffGeo, envMat)
    env.scale.set(3.2, 3.8, 3.2)
    env.position.y = 2.8
    const basket = new THREE.Mesh(boxGeo, basketMat)
    basket.scale.set(0.85, 0.75, 0.85)
    // 4 suspension ropes connecting wicker basket to balloon envelope
    for (const sx of [-0.34, 0.34]) {
      for (const sz of [-0.34, 0.34]) {
        const rope = new THREE.Mesh(cylGeo, ropeMat)
        rope.scale.set(0.035, 1.35, 0.035)
        rope.position.set(sx, 0.85, sz)
        g.add(rope)
      }
    }
    g.add(env, basket)
    root.add(g)
    balloons.push({ group: g, phase: i * 3.14, cx: i === 0 ? -48 : 52, cz: i === 0 ? -56 : -44, alt: 21 + i * 3.5 })
  }

  // River Kayaker gliding strictly within the open central turquoise river lagoon (x in [-16, 16], clear of bridges & roads!)
  const riderMat = track(new THREE.MeshStandardMaterial({ color: "#3d85c6", roughness: 0.85, flatShading: true }))
  const kayaker = new THREE.Group()
  const kayakMat = track(new THREE.MeshStandardMaterial({ color: "#ff9f43", roughness: 0.75, flatShading: true }))
  const kayakHull = new THREE.Mesh(boxGeo, kayakMat)
  kayakHull.scale.set(0.62, 0.24, 2.05)
  const paddler = new THREE.Mesh(boxGeo, riderMat)
  paddler.scale.set(0.36, 0.56, 0.34)
  paddler.position.y = 0.38
  const paddle = new THREE.Mesh(boxGeo, matSolid)
  paddle.scale.set(1.65, 0.07, 0.14)
  paddle.position.set(0, 0.46, 0.2)
  kayaker.add(kayakHull, paddler, paddle)
  root.add(kayaker)

  // ---------- 5. REACTIVE BOIDS SONG-BIRD FLOCKS (PERCHED -> HORN/PROXIMITY SCATTER!) ----------
  const BIRD_COUNT = 24
  const birdGeo = track(new THREE.BufferGeometry())
  birdGeo.setAttribute(
    "position",
    new THREE.Float32BufferAttribute(
      [0, 0, 0.22, -0.42, 0.12, -0.06, 0, 0, -0.14, 0, 0, 0.22, 0, 0, -0.14, 0.42, 0.12, -0.06],
      3,
    ),
  )
  birdGeo.computeVertexNormals()
  const birdMesh = track(new THREE.InstancedMesh(birdGeo, matWing, BIRD_COUNT))
  birdMesh.frustumCulled = false
  root.add(birdMesh)

  const perchCenters: Array<[number, number]> = [
    [26.8, -11.2],
    [-26.8, -11.2],
    [46.5, 16.5],
  ]
  const birdHomeX = new Float32Array(BIRD_COUNT)
  const birdHomeY = new Float32Array(BIRD_COUNT)
  const birdHomeZ = new Float32Array(BIRD_COUNT)
  const birdX = new Float32Array(BIRD_COUNT)
  const birdY = new Float32Array(BIRD_COUNT)
  const birdZ = new Float32Array(BIRD_COUNT)
  const birdVx = new Float32Array(BIRD_COUNT)
  const birdVy = new Float32Array(BIRD_COUNT)
  const birdVz = new Float32Array(BIRD_COUNT)
  const birdState = new Uint8Array(BIRD_COUNT) // 0=perched, 1=scattering
  const birdTimer = new Float32Array(BIRD_COUNT)
  const birdPalette = ["#5e6472", "#d96b43", "#4c8fa6", "#7a5c58"]
  for (let i = 0; i < BIRD_COUNT; i++) {
    const [cx, cz] = perchCenters[Math.floor(i / 8)]
    const a = (i % 8) * 0.78
    const r = 0.6 + (i % 3) * 0.45
    const bx = cx + Math.cos(a) * r
    const bz = cz + Math.sin(a) * r
    const by = driveHeight(bx, bz) + 0.55 + (i % 2) * 0.25
    birdHomeX[i] = birdX[i] = bx
    birdHomeY[i] = birdY[i] = by
    birdHomeZ[i] = birdZ[i] = bz
    birdMesh.setColorAt(i, tmpColor.set(birdPalette[i % birdPalette.length]))
  }
  if (birdMesh.instanceColor) birdMesh.instanceColor.needsUpdate = true

  function scatterBirdsNear(x: number, z: number, radius: number): boolean {
    let any = false
    for (let i = 0; i < BIRD_COUNT; i++) {
      if (birdState[i] !== 0) continue
      const dx = birdX[i] - x
      const dz = birdZ[i] - z
      const d = Math.hypot(dx, dz)
      if (d <= radius) {
        birdState[i] = 1
        birdTimer[i] = 11 + (i % 5) * 1.4
        const inv = 1 / Math.max(0.2, d)
        birdVx[i] = dx * inv * 4.5 + Math.cos(i * 1.7) * 1.6
        birdVy[i] = 3.2 + (i % 4) * 0.55
        birdVz[i] = dz * inv * 4.5 + Math.sin(i * 1.7) * 1.6
        any = true
      }
    }
    return any
  }

  // ---------- 6. WILD FOREST DEER (GRAZE -> ALERT -> FLEE) ----------
  interface DeerAgent {
    group: THREE.Group
    head: THREE.Group
    homeX: number
    homeZ: number
    x: number
    z: number
    yaw: number
    mode: 0 | 1 | 2 // 0 graze, 1 alert, 2 flee
  }
  const deerHomes: Array<[number, number]> = [
    [-12, -31.5],
    [13.5, -31.5],
    [35, -28],
    [-35, 16],
  ]
  const deerMat = track(new THREE.MeshStandardMaterial({ color: "#b67c4f", roughness: 0.9, flatShading: true }))
  const deerLegMat = track(new THREE.MeshStandardMaterial({ color: "#7a5136", roughness: 0.9, flatShading: true }))
  const deers: DeerAgent[] = deerHomes.map(([hx, hz]) => {
    const g = new THREE.Group()
    const body = new THREE.Mesh(boxGeo, deerMat)
    body.scale.set(0.46, 0.44, 0.92)
    body.position.y = 0.72
    g.add(body)
    for (const lx of [-0.15, 0.15]) {
      for (const lz of [-0.32, 0.32]) {
        const leg = new THREE.Mesh(boxGeo, deerLegMat)
        leg.scale.set(0.09, 0.56, 0.09)
        leg.position.set(lx, 0.28, lz)
        g.add(leg)
      }
    }
    const head = new THREE.Group()
    head.position.set(0, 0.96, 0.44)
    const neck = new THREE.Mesh(boxGeo, deerMat)
    neck.scale.set(0.18, 0.42, 0.2)
    neck.position.set(0, 0.16, 0.04)
    const snout = new THREE.Mesh(boxGeo, deerMat)
    snout.scale.set(0.2, 0.18, 0.32)
    snout.position.set(0, 0.36, 0.16)
    head.add(neck, snout)
    g.add(head)
    g.position.set(hx, terrainHeight(hx, hz), hz)
    root.add(g)
    return { group: g, head, homeX: hx, homeZ: hz, x: hx, z: hz, yaw: hx * 0.2, mode: 0 }
  })

  // ---------- 7. NOCTURNAL FIREFLIES, DAYTIME BUTTERFLIES, FALLING LEAVES & FISH RIPPLES ----------
  // Dedicated zero-GC 72-leaf fluttering falling-leaves canopy system ("daun gugur") with cached groundY (ZERO terrainHeight calls/frame!)
  const FALLING_LEAVES = 72
  const leafDropGeo = track(new THREE.BufferGeometry())
  leafDropGeo.setAttribute(
    "position",
    new THREE.Float32BufferAttribute(
      [
        0, 0, -0.22, -0.15, 0.03, -0.02, 0, 0.045, 0.01,
        0, 0, -0.22, 0, 0.045, 0.01, 0.15, 0.03, -0.02,
        -0.15, 0.03, -0.02, 0, 0.005, 0.24, 0, 0.045, 0.01,
        0, 0.045, 0.01, 0, 0.005, 0.24, 0.15, 0.03, -0.02,
      ],
      3,
    ),
  )
  leafDropGeo.computeVertexNormals()
  const fallingLeafMesh = track(new THREE.InstancedMesh(leafDropGeo, matWing, FALLING_LEAVES))
  fallingLeafMesh.frustumCulled = false
  root.add(fallingLeafMesh)

  const flOriginX = new Float32Array(FALLING_LEAVES)
  const flOriginZ = new Float32Array(FALLING_LEAVES)
  const flGroundY = new Float32Array(FALLING_LEAVES)
  const flX = new Float32Array(FALLING_LEAVES)
  const flY = new Float32Array(FALLING_LEAVES)
  const flZ = new Float32Array(FALLING_LEAVES)
  const flPhase = new Float32Array(FALLING_LEAVES)
  const flSpeed = new Float32Array(FALLING_LEAVES)
  const flBoostY = new Float32Array(FALLING_LEAVES)
  const leafZones: Array<[number, number, number]> = [
    [-11.6, -6.4, 3.2], // Courtyard coral tree
    [-7.8, -9.6, 3.0],  // Courtyard ochre tree
    [9.6, -8.8, 3.2],   // Courtyard ochre tree
    [12.4, -3.2, 2.8],  // Courtyard coral tree
    [-13.2, 3.2, 3.0],  // Courtyard ochre tree
    [13.0, 4.6, 3.0],   // Courtyard coral tree
    [54, 14, 14.0],     // East Town autumn & meadow trees
    [66, 18, 12.0],     // East Town cottages
    [8, 43, 12.0],      // South Meadow farm
    [-28, 14, 12.0],    // West meadow edge
    [10, -38, 14.0],    // North summit pines/birches
    [-46, 2.5, 12.0],   // West rocky ridge entrance
  ]
  const flPalette = ["#ff784f", "#f29d38", "#e8b948", "#d95d44", "#7da859", "#c97438"]
  for (let i = 0; i < FALLING_LEAVES; i++) {
    const [zx, zz, zr] = leafZones[i % leafZones.length]
    const a = i * 2.399
    const r = ((i * 19) % 100) / 100 * zr
    const ox = zx + Math.cos(a) * r
    const oz = zz + Math.sin(a) * r
    const gy = Math.max(WATER_Y + 0.04, terrainHeight(ox, oz) + 0.04)
    flOriginX[i] = flX[i] = ox
    flOriginZ[i] = flZ[i] = oz
    flGroundY[i] = gy
    flY[i] = gy + 0.2 + ((i * 0.73) % 4.2)
    flPhase[i] = i * 1.43
    flSpeed[i] = 0.55 + (i % 5) * 0.14
    fallingLeafMesh.setColorAt(i, tmpColor.set(flPalette[i % flPalette.length]))
  }
  if (fallingLeafMesh.instanceColor) fallingLeafMesh.instanceColor.needsUpdate = true

  const BUTTERFLY_COUNT = 18
  const butterflyMesh = track(new THREE.InstancedMesh(birdGeo, matWing, BUTTERFLY_COUNT))
  butterflyMesh.frustumCulled = false
  root.add(butterflyMesh)
  const bfBaseX = new Float32Array(BUTTERFLY_COUNT)
  const bfBaseY = new Float32Array(BUTTERFLY_COUNT)
  const bfBaseZ = new Float32Array(BUTTERFLY_COUNT)
  const bfPhase = new Float32Array(BUTTERFLY_COUNT)
  const bfPalette = ["#ffd166", "#ff8fa3", "#7bdff2", "#d8b4f8", "#ffad60"]
  const bfClusters: Array<[number, number]> = [
    [59, 9],
    [55, 19],
    [8, 44],
    [-12, 30],
    [12, 12],
    [-10, 14],
  ]
  for (let i = 0; i < BUTTERFLY_COUNT; i++) {
    const [bx, bz] = bfClusters[i % bfClusters.length]
    const cx = bx + Math.sin(i * 2.1) * 5.2
    const cz = bz + Math.cos(i * 1.7) * 4.5
    bfBaseX[i] = cx
    bfBaseZ[i] = cz
    bfBaseY[i] = terrainHeight(cx, cz) + 0.85
    bfPhase[i] = i * 1.91
    butterflyMesh.setColorAt(i, tmpColor.set(bfPalette[i % bfPalette.length]))
  }
  if (butterflyMesh.instanceColor) butterflyMesh.instanceColor.needsUpdate = true

  const FIREFLY_COUNT = 36
  const fireflyMat = track(new THREE.MeshBasicMaterial({ color: "#ffe77a", transparent: true, opacity: 0.9 }))
  const fireflyMesh = track(new THREE.InstancedMesh(puffGeo, fireflyMat, FIREFLY_COUNT))
  fireflyMesh.frustumCulled = false
  fireflyMesh.visible = false
  root.add(fireflyMesh)
  const ffBaseX = new Float32Array(FIREFLY_COUNT)
  const ffBaseY = new Float32Array(FIREFLY_COUNT)
  const ffBaseZ = new Float32Array(FIREFLY_COUNT)
  const ffPhase = new Float32Array(FIREFLY_COUNT)
  for (let i = 0; i < FIREFLY_COUNT; i++) {
    const x = -42 + ((i * 29.7) % 84)
    const z = nearestRiver(x, -20) + Math.sin(i * 2.3) * 11
    ffBaseX[i] = x
    ffBaseZ[i] = z
    ffBaseY[i] = Math.max(WATER_Y + 0.5, terrainHeight(x, z)) + 0.65
    ffPhase[i] = i * 1.37
  }

  const RIPPLE_COUNT = 5
  const rippleMat = track(new THREE.MeshBasicMaterial({ color: "#d4f7f2", transparent: true, opacity: 0.55, depthWrite: false }))
  const rippleMeshes: THREE.Mesh[] = []
  const rippleX = new Float32Array(RIPPLE_COUNT)
  const rippleZ = new Float32Array(RIPPLE_COUNT)
  const ripplePhase = new Float32Array(RIPPLE_COUNT)
  for (let i = 0; i < RIPPLE_COUNT; i++) {
    const rm = new THREE.Mesh(ringGeo, rippleMat)
    rippleX[i] = -32 + i * 16
    rippleZ[i] = nearestRiver(rippleX[i], -20)
    ripplePhase[i] = i * 0.2
    rm.position.set(rippleX[i], WATER_Y + 0.04, rippleZ[i])
    root.add(rm)
    rippleMeshes.push(rm)
  }

  // ---------- 8. ZERO-GC POOLED PARTICLE SYSTEM (DUST, SPRAY, LEAVES, EXHAUST, BACKFIRE, MIST, CHIMNEYS) ----------
  const PARTICLE_CAP = 240
  const pActive = new Uint8Array(PARTICLE_CAP)
  const pX = new Float32Array(PARTICLE_CAP)
  const pY = new Float32Array(PARTICLE_CAP)
  const pZ = new Float32Array(PARTICLE_CAP)
  const pVx = new Float32Array(PARTICLE_CAP)
  const pVy = new Float32Array(PARTICLE_CAP)
  const pVz = new Float32Array(PARTICLE_CAP)
  const pAge = new Float32Array(PARTICLE_CAP)
  const pLife = new Float32Array(PARTICLE_CAP)
  const pSize = new Float32Array(PARTICLE_CAP)
  const pGrav = new Float32Array(PARTICLE_CAP)
  let pCursor = 0

  const particleMat = track(new THREE.MeshBasicMaterial({ color: "#ffffff", transparent: true, opacity: 0.78, depthWrite: false }))
  const particleMesh = track(new THREE.InstancedMesh(puffGeo, particleMat, PARTICLE_CAP))
  particleMesh.frustumCulled = false
  particleMesh.count = 0
  particleMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
  particleMesh.setColorAt(0, tmpColor.set("#ffffff"))
  if (particleMesh.instanceColor) particleMesh.instanceColor.setUsage(THREE.DynamicDrawUsage)
  root.add(particleMesh)

  const pColors = new Float32Array(PARTICLE_CAP * 3)
  function emitParticle(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    size: number,
    life: number,
    grav: number,
    hex: string,
  ) {
    const i = pCursor
    pCursor = (pCursor + 1) % PARTICLE_CAP
    pActive[i] = 1
    pX[i] = x
    pY[i] = y
    pZ[i] = z
    pVx[i] = vx
    pVy[i] = vy
    pVz[i] = vz
    pAge[i] = 0
    pLife[i] = life
    pSize[i] = size
    pGrav[i] = grav
    tmpColor.set(hex)
    pColors[i * 3] = tmpColor.r
    pColors[i * 3 + 1] = tmpColor.g
    pColors[i * 3 + 2] = tmpColor.b
  }

  // ---------- 9. PERSISTENT RING-BUFFERED TIRE SKID MARKS & MUD/SNOW RUTS ----------
  const TRACK_SEGS = 220
  const trackPositions = new Float32Array(TRACK_SEGS * 4 * 3)
  const trackColors = new Float32Array(TRACK_SEGS * 4 * 3)
  const trackIndices = new Uint16Array(TRACK_SEGS * 6)
  for (let i = 0; i < TRACK_SEGS; i++) {
    const v = i * 4
    const o = i * 6
    trackIndices[o] = v
    trackIndices[o + 1] = v + 2
    trackIndices[o + 2] = v + 1
    trackIndices[o + 3] = v + 1
    trackIndices[o + 4] = v + 2
    trackIndices[o + 5] = v + 3
  }
  const trackGeo = track(new THREE.BufferGeometry())
  const trackPosAttr = new THREE.BufferAttribute(trackPositions, 3).setUsage(THREE.DynamicDrawUsage)
  const trackColAttr = new THREE.BufferAttribute(trackColors, 3).setUsage(THREE.DynamicDrawUsage)
  trackGeo.setAttribute("position", trackPosAttr)
  trackGeo.setAttribute("color", trackColAttr)
  trackGeo.setIndex(new THREE.BufferAttribute(trackIndices, 1))
  const trackMat = track(
    new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.45,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    }),
  )
  const trackMesh = new THREE.Mesh(trackGeo, trackMat)
  trackMesh.frustumCulled = false
  trackMesh.renderOrder = 1
  root.add(trackMesh)

  const prevWheelX = new Float32Array(2)
  const prevWheelY = new Float32Array(2)
  const prevWheelZ = new Float32Array(2)
  const prevRightX = new Float32Array(2)
  const prevRightZ = new Float32Array(2)
  const hasPrevWheel = new Uint8Array(2)
  let trackCursor = 0

  // Interactive station & mission state
  let washTimer = 0
  let trialActive = false
  let trialSeconds = 0
  let trialCheckpoint = 0 // 0=start -> 1=summit(6,-40) -> 2=west bridge(-24,-20) -> finish(20.5,12.2)
  let emitAccum = 0
  let mistAccum = 0
  let ambientAccum = 0
  let bridgeCreakCooldown = 0
  let animClock = 0

  return {
    staticObstacles,
    stations,
    lookout,
    cave,
    town,
    farm,
    triggerHorn(carX: number, carZ: number): boolean {
      return scatterBirdsNear(carX, carZ, 18)
    },
    triggerBackfire(x: number, y: number, z: number, yaw: number) {
      const sin = Math.sin(yaw)
      const cos = Math.cos(yaw)
      emitParticle(x - sin * 1.05, y + 0.34, z - cos * 1.05, -sin * 2.2, 0.5, -cos * 2.2, 0.24, 0.22, 0, "#ff8b3d")
      emitParticle(x - sin * 1.12, y + 0.38, z - cos * 1.12, -sin * 1.6, 0.7, -cos * 1.6, 0.18, 0.35, -0.4, "#ffe27a")
    },
    startWash() {
      washTimer = 3.2
    },
    toggleTrial(): "started" | "cancelled" {
      if (trialActive) {
        trialActive = false
        trialSeconds = 0
        trialCheckpoint = 0
        return "cancelled"
      }
      trialActive = true
      trialSeconds = 0
      trialCheckpoint = 0
      return "started"
    },
    update(inp: LivingWorldFrameInput): LivingWorldEvents {
      const simDt = inp.frozen ? 0 : Math.min(0.05, inp.dt)
      if (!inp.reduced && !inp.frozen) animClock += simDt

      let birdsStartled = false
      let trafficHonk = false
      let bridgeCreak = false
      let trialFinishedSec: number | null = null

      // 1. Animate landmarks, flowing GLSL waterfall shader, windmills, townsfolk & cows
      wfUniforms.uTime.value = animClock
      wfUniforms.uNight.value = inp.night
      anemometer.rotation.y += simDt * (2.5 + inp.wind * 5)
      towerBeacon.visible = inp.night > 0.3 && Math.sin(animClock * 4.5) > 0.35
      millWheel.rotation.z -= simDt * 1.15
      windmillBlades.rotation.z -= simDt * (0.75 + inp.wind * 1.35)
      boat.position.y = WATER_Y + 0.08 + Math.sin(animClock * 2.1) * 0.05
      boat.rotation.z = Math.sin(animClock * 1.6) * 0.07
      const townDistSq = (inp.carX - town.x) ** 2 + (inp.carZ - town.z) ** 2
      townLampLight.intensity = inp.night * 9.5
      townLampLight.visible = inp.night > 0.08 && townDistSq < 46 * 46
      for (let i = 0; i < flagSegs.length; i++) {
        flagSegs[i].position.z = flagPoleZ + Math.sin(animClock * (4.5 + inp.wind * 4) - i * 0.85) * (0.04 + i * 0.05) * (0.6 + inp.wind)
      }

      // Distance-gated townspeople & grazing cows (zero per-frame CPU work when far away!)
      if (townDistSq < 62 * 62) {
        for (let i = 0; i < townsfolk.length; i++) {
          const w = townsfolk[i]
          const a = animClock * w.speed + w.phase
          const wx = w.cx + Math.cos(a) * w.rx
          const wz = w.cz + Math.sin(a) * w.rz
          const vx = -Math.sin(a) * w.rx * w.speed
          const vz = Math.cos(a) * w.rz * w.speed
          const stride = Math.sin(animClock * 6.5 + w.phase)
          w.group.position.set(wx, fountainY + Math.abs(stride) * 0.04, wz)
          w.group.rotation.y = Math.atan2(vx, vz)
          w.leftLeg.rotation.x = stride * 0.45
          w.rightLeg.rotation.x = -stride * 0.45
        }
      }

      if ((inp.carX - farm.x) ** 2 + (inp.carZ - farm.z) ** 2 < 52 * 52) {
        for (let i = 0; i < cows.length; i++) {
          const c = cows[i]
          c.head.rotation.x = 0.25 + Math.sin(animClock * 1.15 + c.phase) * 0.28
          c.head.rotation.y = Math.sin(animClock * 0.55 + c.phase) * 0.16
        }
      }

      // Compute Granite Cave enclosure (drives acoustic echo reverb, auto-headlights, and light visibility culling!)
      let caveDistSq = Infinity
      if ((inp.carX - cave.x) ** 2 + (inp.carZ - cave.z) ** 2 < 32 * 32) {
        for (let i = 0; i < cavePoints.length; i++) {
          const dx = inp.carX - cavePoints[i].x
          const dz = inp.carZ - cavePoints[i].z
          const d2 = dx * dx + dz * dz
          if (d2 < caveDistSq) caveDistSq = d2
        }
      }
      const caveEnclosure = cavePoints.length && caveDistSq < 100 ? clamp(1 - (Math.sqrt(caveDistSq) - 2.6) / 3.4, 0, 1) : 0
      const targetRoofAlpha = (inp.elevatedCam ?? true) && caveEnclosure > 0.15 ? 0.26 : 1.0
      matCaveRoof.opacity += (targetRoofAlpha - matCaveRoof.opacity) * Math.min(1, simDt * 8 + 0.12)
      caveLight.visible = caveDistSq < 18 * 18
      if (caveLight.visible) caveLight.intensity = 6.5 + Math.sin(animClock * 5.2) * 0.9 + caveEnclosure * 3.5

      // Retroreflective studs flare brightly at dusk/night or rain when car headlights point toward them
      const studBright = inp.headlightsOn ? 0.55 + inp.night * 0.85 : 0.25
      studMat.color.setRGB(studBright, studBright * 0.85, studBright * 0.48)

      // 2. Update Thematic AI Traffic on highway loop (curvature speed + forward player/traffic sensing!)
      for (let i = 0; i < trafficAgents.length; i++) {
        const ag = trafficAgents[i]
        const n = trafficLoop.length
        const pNow = trafficLoop[ag.idx]
        const pNext = trafficLoop[(ag.idx + 3) % n]
        const pAhead = trafficLoop[(ag.idx + 8) % n]

        // Estimate curvature from consecutive tangents
        const dx1 = pNext.x - pNow.x
        const dz1 = pNext.z - pNow.z
        const dx2 = pAhead.x - pNext.x
        const dz2 = pAhead.z - pNext.z
        const len1 = Math.max(0.001, Math.hypot(dx1, dz1))
        const len2 = Math.max(0.001, Math.hypot(dx2, dz2))
        const cross = Math.abs((dx1 * dz2 - dz1 * dx2) / (len1 * len2))
        let targetSpeed = ag.maxSpeed * clamp(1 - cross * 1.1, 0.42, 1)

        // Forward sensor fan checking player car & other traffic
        const fwdX = Math.sin(ag.yaw)
        const fwdZ = Math.cos(ag.yaw)
        let blocked = false

        const toCarX = inp.carX - ag.x
        const toCarZ = inp.carZ - ag.z
        const carFwd = toCarX * fwdX + toCarZ * fwdZ
        const carLat = Math.abs(toCarX * fwdZ - toCarZ * fwdX)
        if (carFwd > 0.3 && carFwd < 8.5 && carLat < 2.2) {
          targetSpeed = carFwd < 3.4 ? 0 : targetSpeed * clamp((carFwd - 3.4) / 5.1, 0, 1)
          if (carFwd < 4.5) blocked = true
        }
        for (let j = 0; j < trafficAgents.length; j++) {
          if (i === j) continue
          const o = trafficAgents[j]
          const ox = o.x - ag.x
          const oz = o.z - ag.z
          const oFwd = ox * fwdX + oz * fwdZ
          const oLat = Math.abs(ox * fwdZ - oz * fwdX)
          if (oFwd > 0.3 && oFwd < 7.5 && oLat < 1.8) {
            targetSpeed = Math.min(targetSpeed, oFwd < 3.5 ? 0 : o.speed * 0.9)
          }
        }

        if (blocked && simDt > 0) {
          ag.blockedTimer += simDt
          if (ag.blockedTimer > 3.5) {
            ag.blockedTimer = -3.0
            trafficHonk = true
          }
        } else {
          ag.blockedTimer = Math.max(0, ag.blockedTimer - simDt)
        }

        const braking = targetSpeed < ag.speed - 0.3 || targetSpeed < 0.2
        ag.speed += clamp(targetSpeed - ag.speed, -6.5 * simDt, 2.4 * simDt)

        // Offset to right-hand lane
        const tx = pNext.x + (dz1 / len1) * ag.lane
        const tz = pNext.z - (dx1 / len1) * ag.lane
        const steerDx = tx - ag.x
        const steerDz = tz - ag.z
        const distToPt = Math.hypot(steerDx, steerDz)
        if (distToPt < 2.1) {
          ag.idx = (ag.idx + 1) % n
        }
        if (simDt > 0 && ag.speed > 0.02) {
          const desiredYaw = Math.atan2(steerDx, steerDz)
          const diff = Math.atan2(Math.sin(desiredYaw - ag.yaw), Math.cos(desiredYaw - ag.yaw))
          ag.yaw += diff * Math.min(1, simDt * 5.2)
          ag.x += Math.sin(ag.yaw) * ag.speed * simDt
          ag.z += Math.cos(ag.yaw) * ag.speed * simDt
        }

        const gy = driveHeight(ag.x, ag.z)
        surfaceNormal(ag.x, ag.z, tmpNorm)
        const fSlope = -(tmpNorm.x * Math.sin(ag.yaw) + tmpNorm.z * Math.cos(ag.yaw)) / tmpNorm.y
        const rSlope = -(tmpNorm.x * Math.cos(ag.yaw) - tmpNorm.z * Math.sin(ag.yaw)) / tmpNorm.y
        ag.group.position.set(ag.x, gy, ag.z)
        ag.group.rotation.set(-Math.atan(fSlope), ag.yaw, Math.atan(rSlope), "YXZ")
        for (const w of ag.wheels) w.rotation.x += (ag.speed * simDt) / 0.23
        const brakeState = braking ? 2 : inp.night > 0.25 ? 1 : 0
        if (brakeState !== ag.lastBrakeState) {
          ag.lastBrakeState = brakeState
          ag.brakeLightMat.color.set(brakeState === 2 ? "#ff3b30" : brakeState === 1 ? "#b82824" : "#5e1c1a")
        }
        const headState = inp.night > 0.2 || inp.rain > 0.2 || inp.snow > 0.2 ? 1 : 0
        if (headState !== ag.lastHeadState) {
          ag.lastHeadState = headState
          ag.headLightMat.color.set(headState ? "#fff6cc" : "#d9d2be")
        }

        trafficObstacles[i][0] = ag.x
        trafficObstacles[i][1] = ag.z
      }

      // 3. Aerial & Valley Recreation (Paragliders, Balloons, Cyclist, Kayaker)
      for (const pg of paragliders) {
        const a = animClock * 0.24 + pg.phase
        const px = pg.cx + Math.sin(a) * 14
        const pz = pg.cz + Math.sin(a * 2) * 6.5
        const vx = Math.cos(a) * 14
        const vz = Math.cos(a * 2) * 13
        pg.group.position.set(px, pg.alt + Math.sin(a * 1.5) * 1.4, pz)
        pg.group.rotation.set(0, Math.atan2(vx, vz), Math.sin(a) * 0.2, "YXZ")
      }
      for (const bl of balloons) {
        const a = animClock * 0.08 + bl.phase
        bl.group.position.set(bl.cx + Math.sin(a) * 12, bl.alt + Math.sin(a * 2.2) * 1.6, bl.cz + Math.cos(a) * 9)
        bl.group.rotation.y = a * 0.5
      }
      // Keep kayaker gliding serenely inside the open central river lagoon between the bridges (x in [-15.5, 15.5])
      const kayakPhase = animClock * 0.11
      const kx = Math.sin(kayakPhase) * 15.2
      const kDir = Math.cos(kayakPhase) >= 0 ? 1 : -1
      const kz = nearestRiver(kx, -20)
      const kzNext = nearestRiver(kx + kDir * 0.8, -20)
      kayaker.position.set(kx, WATER_Y + 0.04, kz)
      kayaker.rotation.y = Math.atan2(kDir * 0.8, kzNext - kz)
      paddle.rotation.z = Math.sin(animClock * 4.5) * 0.55

      // 4. Reactive Boids Bird Flocks (proximity + horn scatter -> Reynolds Boids)
      if (!inp.frozen && Math.abs(inp.carSpeed) > 2.2) {
        if (scatterBirdsNear(inp.carX, inp.carZ, 9.5)) birdsStartled = true
      }
      for (let i = 0; i < BIRD_COUNT; i++) {
        if (birdState[i] === 1 && simDt > 0) {
          birdTimer[i] -= simDt
          let sepX = 0, sepY = 0, sepZ = 0
          let aliX = 0, aliY = 0, aliZ = 0
          let cohX = 0, cohY = 0, cohZ = 0
          let neighbors = 0
          for (let j = 0; j < BIRD_COUNT; j++) {
            if (i === j || birdState[j] !== 1) continue
            const dx = birdX[j] - birdX[i]
            const dy = birdY[j] - birdY[i]
            const dz = birdZ[j] - birdZ[i]
            const d = Math.hypot(dx, dy, dz)
            if (d < 6.0 && d > 0.01) {
              aliX += birdVx[j]
              aliY += birdVy[j]
              aliZ += birdVz[j]
              cohX += birdX[j]
              cohY += birdY[j]
              cohZ += birdZ[j]
              neighbors++
              if (d < 1.6) {
                sepX -= dx / d
                sepY -= dy / d
                sepZ -= dz / d
              }
            }
          }
          if (neighbors > 0) {
            birdVx[i] += (sepX * 3.5 + (aliX / neighbors - birdVx[i]) * 0.9 + (cohX / neighbors - birdX[i]) * 0.45) * simDt
            birdVy[i] += (sepY * 3.5 + (aliY / neighbors - birdVy[i]) * 0.9 + (cohY / neighbors - birdY[i]) * 0.45) * simDt
            birdVz[i] += (sepZ * 3.5 + (aliZ / neighbors - birdVz[i]) * 0.9 + (cohZ / neighbors - birdZ[i]) * 0.45) * simDt
          }
          if (birdTimer[i] > 4) {
            // Climb & circle gracefully away from car
            const targetAlt = birdHomeY[i] + 8.5 + (i % 3)
            birdVy[i] += (targetAlt - birdY[i]) * 0.55 * simDt
          } else {
            // Glide gently back to perch
            birdVx[i] += (birdHomeX[i] - birdX[i]) * 0.9 * simDt
            birdVy[i] += (birdHomeY[i] - birdY[i]) * 1.1 * simDt
            birdVz[i] += (birdHomeZ[i] - birdZ[i]) * 0.9 * simDt
            if (Math.hypot(birdHomeX[i] - birdX[i], birdHomeY[i] - birdY[i], birdHomeZ[i] - birdZ[i]) < 0.7 || birdTimer[i] <= 0) {
              birdState[i] = 0
              birdX[i] = birdHomeX[i]
              birdY[i] = birdHomeY[i]
              birdZ[i] = birdHomeZ[i]
              birdVx[i] = birdVy[i] = birdVz[i] = 0
            }
          }
          const spd = Math.hypot(birdVx[i], birdVy[i], birdVz[i])
          if (spd > 7.5) {
            const s = 7.5 / spd
            birdVx[i] *= s
            birdVy[i] *= s
            birdVz[i] *= s
          }
          birdX[i] += birdVx[i] * simDt
          birdY[i] += birdVy[i] * simDt
          birdZ[i] += birdVz[i] * simDt
        }
        const flying = birdState[i] === 1
        const flap = flying ? Math.sin(animClock * 18 + i) * 0.45 : 0
        dummy.position.set(birdX[i], birdY[i], birdZ[i])
        dummy.rotation.set(flap * 0.25, flying ? Math.atan2(birdVx[i], birdVz[i]) : i * 0.7, flap, "YXZ")
        dummy.scale.setScalar(flying ? 1.05 : 0.72)
        dummy.updateMatrix()
        birdMesh.setMatrixAt(i, dummy.matrix)
      }
      birdMesh.instanceMatrix.needsUpdate = true

      // 5. Wild Forest Deer (GRAZE -> ALERT -> FLEE)
      for (let i = 0; i < deers.length; i++) {
        const d = deers[i]
        const distToCar = Math.hypot(d.x - inp.carX, d.z - inp.carZ)
        if (distToCar < 9.5) d.mode = 2
        else if (distToCar < 16) d.mode = 1
        else d.mode = 0

        if (simDt > 0) {
          if (d.mode === 2) {
            const fx = d.x - inp.carX
            const fz = d.z - inp.carZ
            const len = Math.max(0.1, Math.hypot(fx, fz))
            const desired = Math.atan2(fx, fz)
            d.yaw += Math.atan2(Math.sin(desired - d.yaw), Math.cos(desired - d.yaw)) * Math.min(1, simDt * 6)
            d.x += (fx / len) * 3.8 * simDt
            d.z += (fz / len) * 3.8 * simDt
            d.head.rotation.set(-0.15, 0, 0)
          } else if (d.mode === 1) {
            const lookYaw = Math.atan2(inp.carX - d.x, inp.carZ - d.z)
            const rel = Math.atan2(Math.sin(lookYaw - d.yaw), Math.cos(lookYaw - d.yaw))
            d.head.rotation.set(-0.1, clamp(rel, -0.9, 0.9), 0)
          } else {
            const hx = d.homeX + Math.sin(animClock * 0.22 + i) * 2.2 - d.x
            const hz = d.homeZ + Math.cos(animClock * 0.19 + i) * 2.2 - d.z
            const distH = Math.hypot(hx, hz)
            if (distH > 0.3) {
              const desired = Math.atan2(hx, hz)
              d.yaw += Math.atan2(Math.sin(desired - d.yaw), Math.cos(desired - d.yaw)) * Math.min(1, simDt * 2.5)
              d.x += (hx / distH) * 0.55 * simDt
              d.z += (hz / distH) * 0.55 * simDt
            }
            d.head.rotation.set(0.35 + Math.sin(animClock * 1.4 + i) * 0.15, 0, 0)
          }
        }
        d.group.position.set(d.x, terrainHeight(d.x, d.z) + (d.mode === 2 ? Math.abs(Math.sin(animClock * 12 + i)) * 0.14 : 0), d.z)
        d.group.rotation.y = d.yaw
      }

      // 6. Fluttering Falling Leaves, Daytime Butterflies, Nocturnal Fireflies & Fish-Jump Ripples (ZERO terrainHeight calls/frame!)
      fallingLeafMesh.visible = !inp.reduced && inp.snow < 0.65
      if (fallingLeafMesh.visible) {
        const carSpd = Math.abs(inp.carSpeed)
        for (let i = 0; i < FALLING_LEAVES; i++) {
          const ph = flPhase[i]
          if (simDt > 0) {
            const groundY = flGroundY[i]
            if (carSpd > 3.2) {
              const dx = flX[i] - inp.carX
              const dz = flZ[i] - inp.carZ
              if (dx * dx + dz * dz < 22) {
                flBoostY[i] = Math.min(2.6, flBoostY[i] + simDt * carSpd * 0.55)
              }
            }
            flBoostY[i] = Math.max(0, flBoostY[i] - simDt * 1.6)
            flX[i] += (0.45 * (0.4 + inp.wind) + Math.sin(animClock * 1.9 + ph) * 0.65) * simDt
            flZ[i] += Math.cos(animClock * 1.5 + ph * 1.3) * 0.45 * simDt
            flY[i] += (flBoostY[i] - flSpeed[i]) * simDt
            if (flY[i] <= groundY) {
              flX[i] = flOriginX[i] + Math.sin(animClock + ph) * 1.2
              flZ[i] = flOriginZ[i] + Math.cos(animClock + ph) * 1.2
              flY[i] = groundY + 3.2 + (i % 4) * 0.65
              flBoostY[i] = 0
            }
          }
          dummy.position.set(flX[i], flY[i], flZ[i])
          dummy.rotation.set(
            Math.sin(animClock * 3.4 + ph) * 0.85,
            animClock * 1.3 + ph,
            Math.cos(animClock * 2.9 + ph) * 0.75,
            "YXZ",
          )
          dummy.scale.setScalar(0.88 + (i % 3) * 0.16)
          dummy.updateMatrix()
          fallingLeafMesh.setMatrixAt(i, dummy.matrix)
        }
        fallingLeafMesh.instanceMatrix.needsUpdate = true
      }

      const showButterflies = inp.night < 0.35 && inp.rain < 0.3 && inp.snow < 0.3 && !inp.reduced
      butterflyMesh.visible = showButterflies
      if (showButterflies) {
        for (let i = 0; i < BUTTERFLY_COUNT; i++) {
          const ph = bfPhase[i]
          const bx = bfBaseX[i] + Math.sin(animClock * 0.95 + ph) * 2.4 + Math.cos(animClock * 1.7 + ph) * 0.7
          const bz = bfBaseZ[i] + Math.cos(animClock * 0.85 + ph) * 2.4
          const by = bfBaseY[i] + Math.sin(animClock * 3.2 + ph) * 0.35
          const flap = Math.sin(animClock * 22 + ph) * 0.55
          dummy.position.set(bx, by, bz)
          dummy.rotation.set(flap * 0.2, Math.atan2(Math.cos(animClock * 0.95 + ph), -Math.sin(animClock * 0.85 + ph)), flap, "YXZ")
          dummy.scale.setScalar(0.42)
          dummy.updateMatrix()
          butterflyMesh.setMatrixAt(i, dummy.matrix)
        }
        butterflyMesh.instanceMatrix.needsUpdate = true
      }

      const showFireflies = inp.night > 0.22 && !inp.reduced
      fireflyMesh.visible = showFireflies
      if (showFireflies) {
        fireflyMat.opacity = clamp((inp.night - 0.22) * 1.25, 0, 0.95)
        for (let i = 0; i < FIREFLY_COUNT; i++) {
          const ph = ffPhase[i]
          const fx = ffBaseX[i] + Math.sin(animClock * 0.7 + ph) * 1.8
          const fz = ffBaseZ[i] + Math.cos(animClock * 0.6 + ph) * 1.8
          const fy = ffBaseY[i] + Math.sin(animClock * 1.5 + ph) * 0.45
          const pulse = 0.06 + 0.08 * Math.max(0, Math.sin(animClock * 3.2 + ph * 2))
          dummy.position.set(fx, fy, fz)
          dummy.rotation.set(0, 0, 0)
          dummy.scale.setScalar(pulse)
          dummy.updateMatrix()
          fireflyMesh.setMatrixAt(i, dummy.matrix)
        }
        fireflyMesh.instanceMatrix.needsUpdate = true
      }

      for (let i = 0; i < RIPPLE_COUNT; i++) {
        const u = (animClock * 0.32 + ripplePhase[i]) % 1
        rippleMeshes[i].scale.setScalar(0.35 + u * 2.2)
        rippleMeshes[i].visible = !inp.reduced && u < 0.85
      }

      // 7. Interactive Stations & Optional Highway Time-Trial
      let activeStation: StationKind = "none"
      let stationPrompt = ""
      for (const st of stations) {
        if (Math.hypot(inp.carX - st.x, inp.carZ - st.z) <= st.radius) {
          activeStation = st.id
          if (st.id === "wash") stationPrompt = "F · Wash mud off car"
          else if (st.id === "garage") stationPrompt = "1 Street · 2 A/T · 3 M/T  |  F Tune & shine"
          else stationPrompt = trialActive ? "F · Cancel Time Trial" : "F · Start Highway Time Trial"
          break
        }
      }

      let washRinsing = false
      if (washTimer > 0 && simDt > 0) {
        if (activeStation === "wash" && Math.abs(inp.carSpeed) < 2.2) {
          washTimer = Math.max(0, washTimer - simDt)
          washRinsing = true
          // Pressurized cartoon wash spray jets
          for (const side of [-1, 1]) {
            emitParticle(
              washPos.x + side * 1.9,
              driveHeight(washPos.x, washPos.z) + 1.5,
              washPos.z + Math.sin(animClock * 14) * 1.1,
              -side * 3.8,
              -1.1,
              Math.cos(animClock * 11) * 0.6,
              0.16,
              0.42,
              4.2,
              "#b8f2ff",
            )
          }
        } else {
          washTimer = 0
        }
      }

      if (trialActive && simDt > 0) {
        trialSeconds += simDt
        if (trialCheckpoint === 0 && Math.hypot(inp.carX - 6, inp.carZ + 40) < 7.5) trialCheckpoint = 1
        else if (trialCheckpoint === 1 && Math.hypot(inp.carX + 24, inp.carZ + 20) < 7.5) trialCheckpoint = 2
        else if (trialCheckpoint === 2 && Math.hypot(inp.carX - trialPos.x, inp.carZ - trialPos.z) < 6.5) {
          trialFinishedSec = trialSeconds
          trialActive = false
          trialSeconds = 0
          trialCheckpoint = 0
        }
      }

      // 8. Bridge Plank Creak trigger on East/West Bridges (x ≈ ±24, z ∈ [-28, -12])
      bridgeCreakCooldown = Math.max(0, bridgeCreakCooldown - simDt)
      const onBridge = Math.abs(Math.abs(inp.carX) - 24) <= 2.9 && inp.carZ >= -28 && inp.carZ <= -12
      if (onBridge && Math.abs(inp.carSpeed) > 1.8 && bridgeCreakCooldown <= 0 && simDt > 0) {
        bridgeCreak = true
        bridgeCreakCooldown = Math.max(0.22, 0.55 - Math.abs(inp.carSpeed) * 0.03)
      }

      // 9. Pooled Vehicle Tactile Particles (dust, gravel, water spray, leaf wake, idle exhaust) + Waterfall mist
      if (!inp.reduced && simDt > 0) {
        const sinY = Math.sin(inp.carYaw)
        const cosY = Math.cos(inp.carYaw)
        const rightX = cosY
        const rightZ = -sinY
        const absSpd = Math.abs(inp.carSpeed)

        emitAccum += simDt * (3 + absSpd * 3.2)
        if (emitAccum >= 1) {
          emitAccum -= 1
          // Gentle idle/cruise exhaust wisp
          emitParticle(
            inp.carX - sinY * 1.0 + rightX * 0.28,
            inp.carY + 0.3,
            inp.carZ - cosY * 1.0 + rightZ * 0.28,
            -sinY * 0.9,
            0.55,
            -cosY * 0.9,
            0.13,
            0.65,
            -0.3,
            "#f5efe6",
          )
          // Rear wheel dust / spray / snow / leaf vortex
          if (absSpd > 1.8) {
            for (const side of [-1, 1]) {
              const wx = inp.carX - sinY * 0.65 + rightX * side * 0.58
              const wz = inp.carZ - cosY * 0.65 + rightZ * side * 0.58
              const wy = driveHeight(wx, wz) + 0.14
              if (inp.waterDepth > 0.05 || inp.puddleWet > 0.25) {
                emitParticle(
                  wx,
                  wy,
                  wz,
                  -sinY * absSpd * 0.22 + rightX * side * 1.8,
                  1.4 + absSpd * 0.18,
                  -cosY * absSpd * 0.22 + rightZ * side * 1.8,
                  0.17,
                  0.52,
                  7.5,
                  "#d4f7f5",
                )
              } else if (inp.snow > 0.35) {
                emitParticle(wx, wy, wz, -sinY * 0.7 + rightX * side * 0.5, 0.9, -cosY * 0.7 + rightZ * side * 0.5, 0.18, 0.55, 2.2, "#f5f8fc")
              } else if (inp.offRoad) {
                emitParticle(wx, wy, wz, -sinY * 0.9 + rightX * side * 0.45, 0.85, -cosY * 0.9 + rightZ * side * 0.45, 0.2, 0.62, 1.5, "#c6a47c")
              } else if (inp.carSlip > 0.32 || inp.handbrake) {
                emitParticle(wx, wy, wz, -sinY * 0.5, 0.75, -cosY * 0.5, 0.22, 0.6, -0.4, "#e2dce6")
              }
            }
            // Swirling autumn dry-leaf vortex in slipstream at higher speed
            if (absSpd > 5.8 && riverDistance(inp.carX, inp.carZ) > 6) {
              emitParticle(
                inp.carX - sinY * 1.2 + rightX * Math.sin(animClock * 11) * 0.7,
                inp.carY + 0.22,
                inp.carZ - cosY * 1.2 + rightZ * Math.sin(animClock * 11) * 0.7,
                -sinY * 1.1 + rightX * Math.cos(animClock * 9) * 1.4,
                1.5,
                -cosY * 1.1 + rightZ * Math.cos(animClock * 9) * 1.4,
                0.13,
                0.85,
                2.6,
                "#d98a3c",
              )
            }
          }
        }

        // Waterfall plunge pool mist
        mistAccum += simDt * 8
        if (mistAccum >= 1) {
          mistAccum -= 1
          emitParticle(
            wfPos.x + Math.sin(animClock * 5) * 0.9,
            WATER_Y + 0.25,
            wfPos.z + 0.35,
            Math.cos(animClock * 4) * 0.5,
            1.1,
            0.7,
            0.34,
            0.95,
            -0.3,
            "#e4fbfa",
          )
        }

        // Cozy Village Cafe chimney smoke wisps & Town Square fountain water droplets
        ambientAccum += simDt * 4.5
        if (ambientAccum >= 1) {
          ambientAccum -= 1
          emitParticle(
            cafePos.x - 1.35 + Math.sin(animClock * 2) * 0.12,
            cafeY + 4.85,
            cafePos.z - 0.6,
            0.25 + inp.wind * 0.4,
            0.85,
            0.12,
            0.22,
            1.8,
            -0.12,
            "#f4ece3",
          )
          if (Math.hypot(inp.carX - townFountainPos.x, inp.carZ - townFountainPos.z) < 55) {
            const ang = animClock * 4.7
            emitParticle(
              townFountainPos.x,
              fountainY + 1.85,
              townFountainPos.z,
              Math.cos(ang) * 0.72,
              1.65,
              Math.sin(ang) * 0.72,
              0.12,
              0.72,
              4.6,
              "#c8f5f8",
            )
          }
        }
      }

      // Advance & pack active particles into InstancedMesh
      let pCount = 0
      for (let i = 0; i < PARTICLE_CAP; i++) {
        if (!pActive[i]) continue
        if (simDt > 0) {
          pAge[i] += simDt
          if (pAge[i] >= pLife[i]) {
            pActive[i] = 0
            continue
          }
          pVy[i] -= pGrav[i] * simDt
          pX[i] += pVx[i] * simDt
          pY[i] += pVy[i] * simDt
          pZ[i] += pVz[i] * simDt
        }
        const tNorm = pAge[i] / pLife[i]
        const s = pSize[i] * (0.65 + tNorm * 0.95) * (1 - tNorm * 0.65)
        dummy.position.set(pX[i], pY[i], pZ[i])
        dummy.rotation.set(tNorm * 2, tNorm * 3, 0)
        dummy.scale.setScalar(Math.max(0.01, s))
        dummy.updateMatrix()
        particleMesh.setMatrixAt(pCount, dummy.matrix)
        tmpColor.setRGB(pColors[i * 3], pColors[i * 3 + 1], pColors[i * 3 + 2])
        particleMesh.setColorAt(pCount, tmpColor)
        pCount++
      }
      particleMesh.count = pCount
      if (pCount > 0) {
        particleMesh.instanceMatrix.needsUpdate = true
        if (particleMesh.instanceColor) particleMesh.instanceColor.needsUpdate = true
      }

      // 10. Persistent Ring-Buffered Tire Tracks (skid marks on drift/handbrake, ruts on mud/grass/snow)
      if (simDt > 0) {
        const shouldMark =
          Math.abs(inp.carSpeed) > 1.2 &&
          inp.waterDepth < 0.08 &&
          (inp.handbrake || inp.carSlip > 0.34 || inp.offRoad || inp.snow > 0.35)
        const sinY = Math.sin(inp.carYaw)
        const cosY = Math.cos(inp.carYaw)
        const rx = cosY
        const rz = -sinY
        let trackDirty = false

        for (let w = 0; w < 2; w++) {
          if (!shouldMark) {
            hasPrevWheel[w] = 0
            continue
          }
          const side = w === 0 ? -0.56 : 0.56
          const wx = inp.carX - sinY * 0.62 + rx * side
          const wz = inp.carZ - cosY * 0.62 + rz * side
          const wy = driveHeight(wx, wz) + 0.065

          if (!hasPrevWheel[w]) {
            prevWheelX[w] = wx
            prevWheelY[w] = wy
            prevWheelZ[w] = wz
            prevRightX[w] = rx
            prevRightZ[w] = rz
            hasPrevWheel[w] = 1
            continue
          }
          const segDist = Math.hypot(wx - prevWheelX[w], wz - prevWheelZ[w])
          if (segDist < 0.28) continue
          if (segDist > 2.5) {
            hasPrevWheel[w] = 0
            continue
          }

          const seg = trackCursor
          trackCursor = (trackCursor + 1) % TRACK_SEGS
          const vBase = seg * 4
          const hw = 0.13
          trackPositions[vBase * 3] = prevWheelX[w] - prevRightX[w] * hw
          trackPositions[vBase * 3 + 1] = prevWheelY[w]
          trackPositions[vBase * 3 + 2] = prevWheelZ[w] - prevRightZ[w] * hw
          trackPositions[(vBase + 1) * 3] = prevWheelX[w] + prevRightX[w] * hw
          trackPositions[(vBase + 1) * 3 + 1] = prevWheelY[w]
          trackPositions[(vBase + 1) * 3 + 2] = prevWheelZ[w] + prevRightZ[w] * hw
          trackPositions[(vBase + 2) * 3] = wx - rx * hw
          trackPositions[(vBase + 2) * 3 + 1] = wy
          trackPositions[(vBase + 2) * 3 + 2] = wz - rz * hw
          trackPositions[(vBase + 3) * 3] = wx + rx * hw
          trackPositions[(vBase + 3) * 3 + 1] = wy
          trackPositions[(vBase + 3) * 3 + 2] = wz + rz * hw

          if (inp.snow > 0.35) tmpColor.set("#9fb5c7")
          else if (inp.offRoad) tmpColor.set("#6e5239")
          else tmpColor.set("#231c28")

          for (let k = 0; k < 4; k++) {
            trackColors[(vBase + k) * 3] = tmpColor.r
            trackColors[(vBase + k) * 3 + 1] = tmpColor.g
            trackColors[(vBase + k) * 3 + 2] = tmpColor.b
          }

          prevWheelX[w] = wx
          prevWheelY[w] = wy
          prevWheelZ[w] = wz
          prevRightX[w] = rx
          prevRightZ[w] = rz
          trackDirty = true
        }
        if (trackDirty) {
          trackPosAttr.needsUpdate = true
          trackColAttr.needsUpdate = true
        }
      }

      // Silence unused scratch vector lint
      void tmpVecA
      void tmpVecB

      return {
        station: activeStation,
        stationPrompt,
        birdsStartled,
        trafficHonk,
        bridgeCreak,
        washRinsing,
        caveEnclosure,
        trialActive,
        trialSeconds,
        trialCheckpoint,
        trialFinishedSec,
        trafficObstacles,
      }
    },
    dispose() {
      scene.remove(root)
      root.clear()
      for (const d of disposables) d.dispose()
      disposables.length = 0
    },
  }
}
