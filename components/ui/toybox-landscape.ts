import * as THREE from "three"

export const WORLD_RX = 58
export const WORLD_RZ = 54
const BRIDGE_X = 24
const ROAD_HALF = 2.6
const WATER_Y = -0.85
const smooth = THREE.MathUtils.smoothstep

export const riverZ = (x: number) => -20 + 1.8 * Math.sin(Math.PI * x / BRIDGE_X)
const riverDistance = (x: number, z: number) => Math.abs(z - riverZ(x))
const onDeck = (x: number, z: number) => Math.abs(Math.abs(x) - BRIDGE_X) <= ROAD_HALF + 0.26 && z >= -28 && z <= -12
const deckHeight = (z: number) => 0.75 * Math.sin(Math.PI * (z + 28) / 16) ** 2

/** Both the mesh and its contact surface use this height field. The courtyard stays level. */
export function terrainHeight(x: number, z: number) {
  if (Math.abs(x) <= 16 && Math.abs(z) <= 13) return 0
  const bank = riverDistance(x, z)
  const flanks = smooth(Math.abs(x), 16, 42) * (2 + 0.85 * Math.cos(z * 0.12 + x * 0.06)) * smooth(bank, 7, 25)
  const plateau = smooth(-z, 25, 48) * (5.7 + 1.4 * Math.cos(x * 0.1))
  const meadow = smooth(z, 13, 38) * (3.7 + 1.6 * Math.sin(x * 0.1))
  return flanks + plateau + meadow - 2.5 * (1 - smooth(bank, 2.2, 6.4))
}

export function driveHeight(x: number, z: number) {
  return onDeck(x, z) ? Math.max(terrainHeight(x, z), deckHeight(z)) : terrainHeight(x, z)
}

export function waterLevel(x: number, z: number) {
  return riverDistance(x, z) < 6.4 && terrainHeight(x, z) < WATER_Y ? WATER_Y : undefined
}

export function surfaceNormal(x: number, z: number, dst: THREE.Vector3) {
  return dst.set(driveHeight(x - 0.1, z) - driveHeight(x + 0.1, z), 0.2,
    driveHeight(x, z - 0.1) - driveHeight(x, z + 0.1)).normalize()
}

export function riverBlocksCar(x: number, z: number) {
  if (riverDistance(x, z) >= 5.1) return false
  return Math.abs(Math.abs(x) - BRIDGE_X) > ROAD_HALF - 0.75
}

export function crossingWaypoints(x: number, z: number, tx: number, tz: number) {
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

export function createLandscape(scene: THREE.Scene, random: () => number, obstacles: number[][]) {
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
  const grass = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true })
  const terrain = new THREE.PlaneGeometry(176, 176, 176, 176).rotateX(-Math.PI / 2)
  const ground = terrain.getAttribute("position")
  const colors: number[] = []
  const low = new THREE.Color("#a4a360"), high = new THREE.Color("#739773"), sand = new THREE.Color("#d4ac78")
  const color = new THREE.Color()
  for (let i = 0; i < ground.count; i++) {
    const x = ground.getX(i), z = ground.getZ(i), y = terrainHeight(x, z)
    ground.setY(i, y - 0.035)
    color.copy(low).lerp(high, smooth(y, 1, 8)).lerp(sand, 1 - smooth(riverDistance(x, z), 4, 8))
    color.multiplyScalar(0.96 + random() * 0.065)
    colors.push(color.r, color.g, color.b)
  }
  terrain.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3))
  terrain.computeVertexNormals()
  const terrainMesh = add(terrain, grass)
  const shoulder = material("#bc9978"), asphalt = material("#45475a"), paint = material("#fff1cc")
  add(strip(highway, -ROAD_HALF - 0.23, ROAD_HALF + 0.23, 0.015), shoulder)
  const roadMesh = add(strip(highway, -ROAD_HALF, ROAD_HALF, 0.04), asphalt)
  add(strip(highway, -0.065, 0.065, 0.058, true), paint)
  for (const side of [-1, 1]) add(strip(highway, side * 2.32 - 0.045, side * 2.32 + 0.045, 0.058), paint)

  const waterMat = new THREE.MeshStandardMaterial({ color: "#427a9b", roughness: 0.28, metalness: 0.12 })
  const riverTime = { value: 0 }
  waterMat.onBeforeCompile = shader => {
    shader.uniforms.uRiverTime = riverTime
    shader.vertexShader = "varying vec2 vRiver;\n" + shader.vertexShader.replace("#include <begin_vertex>",
      "#include <begin_vertex>\n vRiver = position.xz;")
    shader.fragmentShader = "uniform float uRiverTime; varying vec2 vRiver;\n" + shader.fragmentShader.replace("#include <color_fragment>",
      `#include <color_fragment>
       float current = sin(vRiver.y * 4.0 + sin(vRiver.x * 0.8 - uRiverTime)) * sin(vRiver.x * 1.7 - uRiverTime * 1.3);
       diffuseColor.rgb *= 0.96 + current * 0.13;`)
  }
  const water = add(new THREE.PlaneGeometry(176, 15).rotateX(-Math.PI / 2), waterMat)
  water.position.set(0, WATER_Y, -20)
  const foam = material("#a9dce0")
  const spans = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 0.018, 0.06), foam, 160)
  const dummy = new THREE.Object3D()
  for (let i = 0; i < spans.count; i++) {
    const x = (random() - 0.5) * 164
    dummy.position.set(x, WATER_Y + 0.024, riverZ(x) + (random() - 0.5) * 5.8)
    dummy.scale.set(0.4 + random() * 1.5, 1, 0.7 + random())
    dummy.rotation.set(0, 0.13 * Math.cos(x * 0.12), 0)
    dummy.updateMatrix()
    spans.setMatrixAt(i, dummy.matrix)
  }
  scene.add(spans)

  const stones = new THREE.InstancedMesh(new THREE.DodecahedronGeometry(1), material("#ffffff"), 110)
  for (let i = 0; i < stones.count; i++) {
    let x = (random() - 0.5) * 148
    if (Math.abs(Math.abs(x) - BRIDGE_X) < 3.5) x += 7
    const z = riverZ(x) + (i % 2 ? 1 : -1) * (2.4 + random() * 3.1)
    const size = 0.23 + random() * 0.68
    dummy.position.set(x, Math.max(terrainHeight(x, z), WATER_Y - 0.24), z)
    dummy.rotation.set(0.16 * random(), random() * Math.PI * 2, 0.17 * random())
    dummy.scale.set(size * 1.4, size * 0.64, size)
    dummy.updateMatrix()
    stones.setMatrixAt(i, dummy.matrix)
    stones.setColorAt(i, color.set(i % 3 ? "#a9a59c" : "#c4b4a8"))
    if (size > 0.45 && !riverBlocksCar(x, z)) upright(x, z, size * 0.85, size * 0.65)
  }
  stones.castShadow = stones.receiveShadow = true
  scene.add(stones)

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

  // Batch the outlying forest into three draw calls. Trunks have matching car obstacles.
  const trees: THREE.Vector3[] = []
  for (let i = 0; i < 420; i++) {
    const x = (random() - 0.5) * 151, z = (random() - 0.5) * 151
    if ((Math.abs(x) < 17 && Math.abs(z) < 14) || riverDistance(x, z) < 6.6 || nearestRoad(x, z).distanceSq < 22) continue
    trees.push(new THREE.Vector3(x, terrainHeight(x, z), z))
  }
  const forest = [
    new THREE.InstancedMesh(new THREE.CylinderGeometry(0.14, 0.24, 1.8, 6), material("#724736"), trees.length),
    new THREE.InstancedMesh(new THREE.ConeGeometry(1.26, 2.4, 7), material("#ffffff"), trees.length),
    new THREE.InstancedMesh(new THREE.ConeGeometry(0.94, 2.1, 7), material("#ffffff"), trees.length),
  ]
  const foliage = ["#39826f", "#56865c", "#779757", "#a69553"]
  trees.forEach((p, i) => {
    const scale = 0.75 + random() * 0.85, yaw = random() * Math.PI
    const tone = color.set(foliage[i % foliage.length])
    forest.forEach((mesh, layer) => {
      dummy.position.copy(p)
      dummy.position.y += [0.85, 2, 3.05][layer] * scale
      dummy.rotation.set(0, yaw + layer * 0.5, 0)
      dummy.scale.setScalar(scale)
      dummy.updateMatrix()
      mesh.setMatrixAt(i, dummy.matrix)
      if (layer > 0) mesh.setColorAt(i, tone)
    })
    if ((p.x / WORLD_RX) ** 2 + (p.z / WORLD_RZ) ** 2 <= 1.05) upright(p.x, p.z, 0.24 * scale, 1.7 * scale)
  })
  for (const mesh of forest) { mesh.castShadow = mesh.receiveShadow = true; scene.add(mesh) }
  return { terrainMesh, roadMesh, asphalt, grass, riverTime, colliders, instances: [spans, stones, ...structures, ...forest] }
}
