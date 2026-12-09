import * as THREE from "three"

const BRIDGE_X = 24
const ROAD_HALF = 2.6
export const WATER_Y = -0.85
const smooth = THREE.MathUtils.smoothstep
export const STREAM_SPACING = 144

export function riverZ(x: number, channel = 0) {
  const outer = smooth(Math.abs(x) + Math.abs(channel) * 100, 36, 85)
  return channel * STREAM_SPACING - 20 + 1.8 * Math.sin(Math.PI * x / BRIDGE_X)
    + outer * (8 * Math.sin(x * 0.033 + channel) + 3 * Math.sin(x * 0.077))
}
export function nearestRiver(x: number, z: number) {
  const channel = Math.round((z - riverZ(x)) / STREAM_SPACING)
  return riverZ(x, channel)
}
export const riverDistance = (x: number, z: number) => Math.abs(z - nearestRiver(x, z))
const onDeck = (x: number, z: number) => Math.abs(Math.abs(x) - BRIDGE_X) <= ROAD_HALF + 0.26 && z >= -28 && z <= -12
const deckHeight = (z: number) => 0.75 * Math.sin(Math.PI * (z + 28) / 16) ** 2

/** Both the mesh and its contact surface use this height field. The courtyard stays level. */
export function terrainHeight(x: number, z: number) {
  if (Math.abs(x) <= 16 && Math.abs(z) <= 13) return 0
  const bank = riverDistance(x, z)
  const flanks = smooth(Math.abs(x), 16, 42) * (2 + 0.85 * Math.cos(z * 0.12 + x * 0.06)) * smooth(bank, 7, 25)
  const plateau = smooth(-z, 25, 48) * (5.7 + 1.4 * Math.cos(x * 0.1))
  const meadow = smooth(z, 13, 38) * (3.7 + 1.6 * Math.sin(x * 0.1))
  const outer = smooth(Math.max(Math.abs(x), Math.abs(z)), 40, 85)
  const ridges = 7 + 3.8 * Math.sin(x * 0.034 + Math.sin(z * 0.049)) + 2.6 * Math.cos(z * 0.061 - x * 0.015)
  const land = THREE.MathUtils.lerp(flanks + plateau + meadow, ridges * smooth(bank, 5, 30), outer)
  return land - 2.5 * (1 - smooth(bank, 1.5, 8.4))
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
  return dst.set(driveHeight(x - 0.1, z) - driveHeight(x + 0.1, z), 0.2,
    driveHeight(x, z - 0.1) - driveHeight(x, z + 0.1)).normalize()
}

export function crossingWaypoints(x: number, z: number, tx: number, tz: number) {
  // Prefer the bridges for local taps between dry banks. Distant wilderness and river taps are direct.
  if (Math.max(Math.abs(x), Math.abs(tx)) > 46 || Math.max(Math.abs(z), Math.abs(tz)) > 58 || waterDepth(tx, tz) > 0 || waterDepth(x, z) > 0) return []
  const side = Math.sign(z - riverZ(x))
  if (side === Math.sign(tz - riverZ(tx)) || onDeck(x, z) || onDeck(tx, tz)) return []
  const distance = (bx: number) => Math.hypot(x - bx, z - (-20 + side * 9)) + Math.hypot(tx - bx, tz - (-20 - side * 9))
  const bx = distance(BRIDGE_X) < distance(-BRIDGE_X) ? BRIDGE_X : -BRIDGE_X
  return [{ x: bx, z: -20 + side * 9 }, { x: bx, z: -20 - side * 9 }]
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

export function nearestRoad(x: number, z: number) {
  let index = 0, distanceSq = Infinity
  for (let i = 0; i < circuit.length; i++) {
    const p = circuit[i]
    const d = (x - p.x) ** 2 + (z - p.z) ** 2
    if (d < distanceSq) { distanceSq = d; index = i }
  }
  return { index, distanceSq }
}

export const roadTarget = (index: number, ahead = 6) => circuit[(index + ahead) % circuit.length]

function strip(points: THREE.Vector3[], left: number, right: number, lift: number, dashed = false) {
  const vertices: number[] = [], indices: number[] = []
  const lanes = Math.max(1, Math.ceil((right - left) / 0.7))
  points.forEach((p, i) => {
    const a = points[Math.max(0, i - 1)], b = points[Math.min(points.length - 1, i + 1)]
    const len = Math.hypot(b.x - a.x, b.z - a.z)
    for (let lane = 0; lane <= lanes; lane++) {
      const offset = THREE.MathUtils.lerp(left, right, lane / lanes)
      const x = p.x - offset * (b.z - a.z) / len, z = p.z + offset * (b.x - a.x) / len
      vertices.push(x, driveHeight(x, z) + lift, z)
      if (i > 0 && lane > 0 && (!dashed || i % 8 < 4)) {
        const j = i * (lanes + 1) + lane
        indices.push(j - lanes - 2, j - lanes - 1, j - 1, j - lanes - 1, j, j - 1)
      }
    }
  })
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(vertices, 3))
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
  const grass = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.94 })
  const shoulder = material("#bc9978"), asphalt = material("#45475a"), paint = material("#fff1cc")
  add(strip(highway, -ROAD_HALF - 0.23, ROAD_HALF + 0.23, 0.015), shoulder)
  const roadMesh = add(strip(highway, -ROAD_HALF, ROAD_HALF, 0.04), asphalt)
  add(strip(highway, -0.065, 0.065, 0.058, true), paint)
  for (const side of [-1, 1]) add(strip(highway, side * 2.32 - 0.045, side * 2.32 + 0.045, 0.058), paint)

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
          beam(new THREE.Vector3(edge, y + level, z), new THREE.Vector3(edge, nextY + level, z + 2),
            0.19, thickness, level > 0 ? rail : iron)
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
  // Painted guideposts make the road edges visible on snowy evenings.
  for (let i = 5; i < highway.length - 1; i += 17) {
    const p = highway[i], next = highway[i + 1]
    const heading = Math.atan2(next.x - p.x, next.z - p.z)
    if (riverDistance(p.x, p.z) < 9) continue
    for (const side of [-1, 1]) {
      const x = p.x + side * 3.12 * Math.cos(heading), z = p.z - side * 3.12 * Math.sin(heading)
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

  return { roadMesh, asphalt, grass, colliders, instances: structures }
}
