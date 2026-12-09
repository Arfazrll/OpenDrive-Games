import * as THREE from "three"
import {
  nearestRiver,
  nearestRoad,
  riverDistance,
  surfaceNormal,
  terrainHeight,
  WATER_Y,
} from "./toybox-landscape.ts"

export const TILE_SIZE = 40
const RADIUS = 2
const TAU = 2 * Math.PI
const clamp = THREE.MathUtils.clamp
const smooth = THREE.MathUtils.smoothstep
type Collider = { center: [number, number, number]; half: [number, number, number] }

/** The same signed tile coordinates always produce the same landscape details. */
export function tileRandom(ix: number, iz: number) {
  let seed = Math.imul(ix + 173, 73856093) ^ Math.imul(iz - 97, 19349663)
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let n = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    n ^= n + Math.imul(n ^ (n >>> 7), 61 | n)
    return ((n ^ (n >>> 14)) >>> 0) / 4294967296
  }
}

function geometry(vertices: number[]) {
  const g = new THREE.BufferGeometry()
  g.setAttribute("position", new THREE.Float32BufferAttribute(vertices, 3))
  g.computeVertexNormals()
  return g
}

function roofGeometry() {
  const gable = new THREE.Shape()
  gable.moveTo(-0.5, 0)
  gable.lineTo(0, 1)
  gable.lineTo(0.5, 0)
  gable.closePath()
  return new THREE.ExtrudeGeometry(gable, { depth: 1, bevelEnabled: false }).translate(0, 0, -0.5)
}

function grassGeometry() {
  const points: number[] = []
  for (let i = 0; i < 7; i++) {
    const a = i * 2.4,
      x = 0.17 * Math.cos(a),
      z = 0.17 * Math.sin(a)
    const dx = 0.05 * Math.cos(a + 1),
      dz = 0.05 * Math.sin(a + 1)
    points.push(x - dx, 0, z - dz, x + dx, 0, z + dz, x * 1.7, 0.28 + (i % 3) * 0.11, z * 1.7)
  }
  return geometry(points)
}

export function createCountryside(scene: THREE.Scene, groundMaterial: THREE.MeshStandardMaterial) {
  const time = { value: 0 },
    wind = { value: 0.5 }
  const solid = new THREE.MeshStandardMaterial({ color: "white", roughness: 0.92, flatShading: true })
  const leaves = solid.clone(),
    blades = solid.clone()
  blades.side = THREE.DoubleSide
  for (const mat of [leaves, blades])
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uBreeze = wind
      shader.uniforms.uTime = time
      shader.vertexShader =
        "uniform float uBreeze; uniform float uTime;\n" +
        shader.vertexShader.replace(
          "#include <begin_vertex>",
          `#include <begin_vertex>
       vec2 anchor = (modelMatrix * instanceMatrix[3]).xz;
       float sway = sin(dot(anchor, vec2(0.18, 0.11)) + uTime*1.6) + 0.32*sin(anchor.x*0.67 + uTime*2.4);
       transformed.x += uBreeze * sway * (position.y + 0.6) * 0.09;`,
        )
    }
  const glow = new THREE.MeshStandardMaterial({
    color: "#ffde9b",
    emissive: "#ffba55",
    emissiveIntensity: 0.35,
  })
  const fire = new THREE.MeshBasicMaterial({ color: "white" })
  const puddle = new THREE.MeshStandardMaterial({
    color: "#84a6ab",
    roughness: 0.12,
    metalness: 0.28,
    transparent: true,
    opacity: 0.6,
    depthWrite: false,
  })
  const water = new THREE.MeshStandardMaterial({
    color: "#3a9193",
    transparent: true,
    opacity: 0.68,
    roughness: 0.24,
    metalness: 0.12,
    depthWrite: false,
  })
  const wake = { value: new THREE.Vector3() }
  water.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = time
    shader.uniforms.uWake = wake
    shader.vertexShader =
      "varying vec2 vStream;\n" +
      shader.vertexShader.replace(
        "#include <begin_vertex>",
        "#include <begin_vertex>\n vStream = (modelMatrix * vec4(position, 1.0)).xz;",
      )
    shader.fragmentShader =
      "uniform float uTime; uniform vec3 uWake; varying vec2 vStream;\n" +
      shader.fragmentShader.replace(
        "#include <color_fragment>",
        `#include <color_fragment>
       vec2 p = vStream;
       float along = p.x - uTime * 0.95;
       float across = p.y + 0.65*sin(p.x*0.29) + 0.32*sin(along*0.57+p.y*0.46);
       float ribbons = sin(across*5.8 + 0.75*sin(along*0.92)) * 0.65 + sin(across*9.1-along*0.55) * 0.35;
       float flow = ribbons + 0.35*sin(along*0.63 + across*0.34);
       float glint = smoothstep(0.66, 1.08, ribbons) * smoothstep(-0.05,0.86,sin(along*1.5+across*1.72));
       float d = length(p - uWake.xy);
       float ripple = (1.0 - smoothstep(0.3, 3.8, d)) * smoothstep(0.3,0.96,sin(d*10.0-uTime*7.0)) * uWake.z;
       diffuseColor.rgb *= 0.91 + flow*0.08;
       diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.63,0.89,0.84), glint*0.31 + ripple*0.55);`,
      )
  }
  const geos = {
    box: new THREE.BoxGeometry(1, 1, 1),
    roof: roofGeometry(),
    trunk: new THREE.CylinderGeometry(0.68, 1, 1, 7),
    crown: new THREE.IcosahedronGeometry(1, 1),
    pine: new THREE.ConeGeometry(1, 1, 8),
    stone: new THREE.DodecahedronGeometry(1),
    tuft: grassGeometry(),
    pool: new THREE.CircleGeometry(1, 14).rotateX(-Math.PI / 2),
    bird: geometry([
      0, 0, 0.24, -0.59, 0.14, -0.08, 0, 0, -0.13, 0, 0, 0.24, 0, 0, -0.13, 0.59, 0.14, -0.08,
    ]),
    water: new THREE.PlaneGeometry(TILE_SIZE, TILE_SIZE).rotateX(-Math.PI / 2),
  }
  const birdMat = solid.clone()
  birdMat.side = THREE.DoubleSide
  birdMat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = time
    shader.vertexShader =
      "uniform float uTime;\n" +
      shader.vertexShader.replace(
        "#include <begin_vertex>",
        "#include <begin_vertex>\n transformed.y += abs(position.x)*sin(uTime*5.0 + instanceMatrix[3].x);",
      )
  }
  const materials = { solid, leaves, blades, glow, fire, puddle, birdMat }
  type Shape = keyof typeof geos
  type Finish = keyof typeof materials
  const dummy = new THREE.Object3D(),
    color = new THREE.Color(),
    up = new THREE.Vector3()
  const low = new THREE.Color("#91a868"),
    hill = new THREE.Color("#658c65"),
    sand = new THREE.Color("#cbb58c")
  const lamp = new THREE.SpotLight("#ffd69a", 0, 11, 1.04, 0.65, 1.5)
  lamp.shadow.mapSize.set(256, 256)
  lamp.shadow.bias = -0.001
  lamp.shadow.camera.near = 0.15
  scene.add(lamp, lamp.target)

  const cottages = [
    { x: 9, z: 10, w: 4.4, d: 4.9, roof: "#ac634e" },
    { x: 24, z: 8, w: 3.8, d: 4.1, roof: "#667e87" },
    { x: 19, z: 23, w: 5.2, d: 4.5, roof: "#ae7350" },
  ]
  const doors = cottages.map((house) => [house.x, house.z + house.d / 2])
  function makeTile(ix: number, iz: number) {
    const x0 = ix * TILE_SIZE,
      z0 = iz * TILE_SIZE,
      rand = tileRandom(ix, iz)
    const group = new THREE.Group()
    group.position.set(x0, 0, z0)
    const terrain = new THREE.PlaneGeometry(TILE_SIZE, TILE_SIZE, 40, 40)
      .rotateX(-Math.PI / 2)
      .translate(20, 0, 20)
    const pos = terrain.getAttribute("position"),
      normals = terrain.getAttribute("normal")
    const village =
      THREE.MathUtils.euclideanModulo(ix, 4) === 1 &&
      THREE.MathUtils.euclideanModulo(iz, 4) === 0 &&
      riverDistance(x0 + 18, z0 + 16) > 20
    const pathColor = new THREE.Color("#c4a582")
    const colors = new Float32Array(pos.count * 3)
    for (let i = 0; i < pos.count; i++) {
      const x = x0 + pos.getX(i),
        z = z0 + pos.getZ(i),
        y = terrainHeight(x, z)
      pos.setY(i, y - 0.035)
      up.set(
        terrainHeight(x - 0.25, z) - terrainHeight(x + 0.25, z),
        0.5,
        terrainHeight(x, z - 0.25) - terrainHeight(x, z + 0.25),
      ).normalize()
      normals.setXYZ(i, up.x, up.y, up.z)
      const patch =
        0.52 + 0.23 * Math.sin(x * 0.21 + Math.sin(z * 0.12)) + 0.19 * Math.cos(z * 0.4 + x * 0.16)
      color
        .copy(low)
        .lerp(hill, clamp(patch * 0.65 + y * 0.035, 0, 1))
        .lerp(sand, 1 - smooth(riverDistance(x, z), 4.5, 8.2))
      if (village) {
        const localX = x - x0,
          localZ = z - z0
        const laneZ = 8 + 8 * smooth(localX, 0, 14) + Math.sin(localX * 0.2)
        const lane = 1 - smooth(Math.abs(localZ - laneZ), 1.2, 2.4)
        let path = lane * smooth(localX, 0, 2) * (1 - smooth(localX, 30, 39))
        for (const [doorX, doorZ] of doors) {
          const along =
            smooth(localZ, Math.min(doorZ, laneZ) - 1, Math.min(doorZ, laneZ)) *
            (1 - smooth(localZ, Math.max(doorZ, laneZ), Math.max(doorZ, laneZ) + 1))
          path = Math.max(path, along * (1 - smooth(Math.abs(localX - doorX), 0.4, 1.3)))
        }
        color.lerp(pathColor, path * (0.77 + 0.17 * patch))
      }
      color.multiplyScalar(0.92 + patch * 0.11).toArray(colors, i * 3)
    }
    terrain.setAttribute("color", new THREE.BufferAttribute(colors, 3))
    const floor = new THREE.Mesh(terrain, groundMaterial)
    floor.receiveShadow = true
    group.add(floor)
    if (riverDistance(x0 + 20, z0 + 20) < 39) {
      const surface = new THREE.Mesh(geos.water, water)
      surface.position.set(20, WATER_Y, 20)
      surface.receiveShadow = true
      surface.renderOrder = 2
      group.add(surface)
    }
    type Batch = {
      shape: Shape
      finish: Finish
      transforms: THREE.Matrix4[]
      colors: THREE.Color[]
      mesh?: THREE.InstancedMesh
    }
    const batches = new Map<string, Batch>()
    const circles: number[][] = [],
      colliders: Collider[] = [],
      lamps: THREE.Vector3[] = []
    const pools: { x: number; z: number; r: number }[] = []
    const animations: ((t: number, cx: number, cz: number, dt: number) => void)[] = []
    const instances: THREE.InstancedMesh[] = []
    function piece(
      shape: Shape,
      finish: Finish,
      tint: string,
      x: number,
      y: number,
      z: number,
      sx: number,
      sy: number,
      sz: number,
      yaw = 0,
      roll = 0,
    ) {
      const key = shape + "/" + finish
      let batch = batches.get(key)
      if (!batch) {
        batch = { shape, finish, transforms: [], colors: [] }
        batches.set(key, batch)
      }
      dummy.position.set(x - x0, y, z - z0)
      dummy.scale.set(sx, sy, sz)
      dummy.rotation.set(0, yaw, roll, "YXZ")
      dummy.updateMatrix()
      const index = batch.transforms.push(dummy.matrix.clone()) - 1
      batch.colors.push(new THREE.Color(tint))
      return { batch, index }
    }
    function placeAnimated(
      slot: ReturnType<typeof piece>,
      x: number,
      y: number,
      z: number,
      sx: number,
      sy: number,
      sz: number,
      yaw = 0,
      roll = 0,
    ) {
      const mesh = slot.batch.mesh
      if (!mesh) return
      dummy.position.set(x - x0, y, z - z0)
      dummy.scale.set(sx, sy, sz)
      dummy.rotation.set(0, yaw, roll, "YXZ")
      dummy.updateMatrix()
      mesh.setMatrixAt(slot.index, dummy.matrix)
      mesh.instanceMatrix.needsUpdate = true
    }
    function obstacle(x: number, z: number, r: number, h: number) {
      circles.push([x, z, r])
      colliders.push({ center: [x, terrainHeight(x, z) + h / 2, z], half: [r, h / 2, r] })
    }
    const camp =
      THREE.MathUtils.euclideanModulo(ix, 4) === 3 &&
      THREE.MathUtils.euclideanModulo(iz, 4) === 0 &&
      riverDistance(x0 + 20, z0 + 25) > 12
    function reserved(x: number, z: number) {
      return (
        (Math.abs(x) < 16.3 && Math.abs(z) < 13.3) ||
        (village && Math.abs(x - x0 - 18) < 17 && Math.abs(z - z0 - 15) < 12) ||
        (camp && Math.hypot(x - x0 - 20, z - z0 - 25) < 4.3) ||
        (Math.abs(x) < 46 && z > -44 && z < 17 && nearestRoad(x, z).distanceSq < 13)
      )
    }
    const canopy = ["#467c52", "#739447", "#4b8969", "#949e58"]
    for (let i = 0; i < 27; i++) {
      const x = x0 + 1.8 + rand() * 36.4,
        z = z0 + 1.8 + rand() * 36.4
      if (reserved(x, z) || riverDistance(x, z) < 6.7) continue
      const y = terrainHeight(x, z),
        s = 0.7 + rand() * 0.95,
        yaw = rand() * TAU,
        pine = rand() < 0.36
      piece(
        "trunk",
        "solid",
        pine ? "#654d37" : "#8b7962",
        x,
        y + 1.1 * s,
        z,
        0.18 * s,
        2.2 * s,
        0.18 * s,
        yaw,
      )
      if (pine) {
        for (let j = 0; j < 3; j++)
          piece(
            "pine",
            "leaves",
            ["#345f50", "#407557", "#54835e"][j],
            x,
            y + (1.65 + j * 0.77) * s,
            z,
            (1.38 - j * 0.26) * s,
            (2.15 - j * 0.23) * s,
            (1.28 - j * 0.24) * s,
            yaw + j * 0.35,
          )
      } else {
        const tint = canopy[i % canopy.length]
        for (let j = 0; j < 3; j++) {
          const a = yaw + j * 2.09,
            dx = Math.sin(a) * s,
            dz = Math.cos(a) * s
          piece(
            "trunk",
            "solid",
            "#786351",
            x + dx * 0.36,
            y + 1.79 * s,
            z + dz * 0.36,
            0.085 * s,
            1.3 * s,
            0.085 * s,
            a + Math.PI / 2,
            -0.66,
          )
          piece(
            "crown",
            "leaves",
            tint,
            x + dx * 0.8,
            y + (2.45 + 0.13 * j) * s,
            z + dz * 0.8,
            1.18 * s,
            0.98 * s,
            1.15 * s,
            a,
          )
        }
        piece("crown", "leaves", canopy[(i + 1) % 4], x, y + 3.24 * s, z, 1.12 * s, 1.08 * s, 1.17 * s, yaw)
        if (i % 5 === 0) {
          const leaf = piece("stone", "leaves", "#c99242", x, y + 2 * s, z, 0.07, 0.018, 0.04)
          animations.push((t) => {
            const f = THREE.MathUtils.euclideanModulo(t * 0.21 + yaw, 1)
            placeAnimated(
              leaf,
              x + 0.35 * s + f * 1.7 + Math.sin(f * 9 + yaw) * 0.28,
              y + (1 - f) * 2.8 * s + 0.05,
              z + Math.sin(f * 6) * 0.45,
              0.105,
              0.022,
              0.075,
              t * 1.7,
              f * 6,
            )
          })
        }
      }
      obstacle(x, z, 0.24 * s, 2 * s)
    }
    for (let i = 0; i < 105; i++) {
      const x = x0 + rand() * 40,
        z = z0 + rand() * 40
      if (reserved(x, z)) continue
      const y = terrainHeight(x, z),
        bank = riverDistance(x, z),
        s = 0.55 + rand()
      if (bank < 4 || y < WATER_Y + 0.08) continue
      if (i % 11 === 0) {
        const r = 0.28 + rand() * 0.67
        piece(
          "stone",
          "solid",
          i % 3 ? "#929087" : "#a99584",
          x,
          y + 0.13 * r,
          z,
          r,
          0.67 * r,
          0.83 * r,
          rand() * TAU,
          0.15,
        )
        if (r > 0.52) obstacle(x, z, r * 0.77, r * 0.8)
      } else {
        for (let j = 0; j < 4; j++) {
          const gx = x + rand() * 0.8,
            gz = z + rand() * 0.8
          piece(
            "tuft",
            "blades",
            bank < 7 ? "#71854e" : canopy[(i + j) % 4],
            gx,
            terrainHeight(gx, gz),
            gz,
            s,
            s * (bank < 7 ? 1.65 : 1),
            s,
            rand() * TAU,
          )
        }
        if (i % 8 === 0)
          piece("crown", "solid", i % 3 ? "#ffe4a1" : "#cfbbc9", x, y + 0.29 * s, z, 0.09, 0.07, 0.09)
      }
    }
    // Place riverbed details relative to the current so gravel bands follow each bend.
    const localRiver = nearestRiver(x0 + TILE_SIZE / 2, z0 + TILE_SIZE / 2)
    if (Math.abs(localRiver - z0 - TILE_SIZE / 2) < TILE_SIZE) {
      const bankRandom = tileRandom(ix ^ 381, iz)
      for (let i = 0; i < 32; i++) {
        const x = x0 + bankRandom() * TILE_SIZE
        const z = nearestRiver(x, localRiver) + (i % 2 ? 1 : -1) * (2 + bankRandom() * 5)
        if (z < z0 || z >= z0 + TILE_SIZE || reserved(x, z)) continue
        // Gravel bars leave wheel-width openings between the larger outcrops.
        const outcrop = smooth(Math.abs(Math.sin(x * 0.1)), 0.38, 0.84)
        const y = terrainHeight(x, z)
        const r = 0.15 + bankRandom() ** 2 * (0.18 + 0.57 * outcrop)
        piece(
          "stone",
          "solid",
          y < WATER_Y ? "#718782" : "#aaa38f",
          x,
          y + 0.18 * r,
          z,
          1.28 * r,
          0.63 * r,
          r,
          bankRandom() * TAU,
        )
        if (r > 0.65) obstacle(x, z, r * 0.8, r * 0.7)
        if (Math.abs(y - WATER_Y) < 0.48) piece("tuft", "blades", "#809858", x + 0.26, y, z, 1.5, 2, 1.5, i)
      }
    }
    for (let i = 0; i < 6; i++) {
      const x = x0 + 3 + rand() * 34,
        z = z0 + 3 + rand() * 34
      if (reserved(x, z) || riverDistance(x, z) < 8 || surfaceNormal(x, z, up).y < 0.989) continue
      const r = 0.6 + rand() * 1.2
      const slot = piece(
        "pool",
        "puddle",
        "#ffffff",
        x,
        terrainHeight(x, z) + 0.025,
        z,
        r,
        1,
        r * 0.62,
        rand(),
      )
      dummy.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), up)
      dummy.updateMatrix()
      slot.batch.transforms[slot.index].copy(dummy.matrix)
      pools.push({ x, z, r })
    }
    if (village) {
      for (const { x: dx, z: dz, w, d, roof: roofColor } of cottages) {
        const x = x0 + dx,
          z = z0 + dz,
          y = terrainHeight(x, z)
        piece("box", "solid", "#9a8b77", x, y - 0.12, z, w + 0.2, 1.05, d + 0.2)
        piece("box", "solid", "#ead7ad", x, y + 1.38, z, w, 2.65, d)
        piece("roof", "solid", roofColor, x, y + 2.67, z, w + 0.65, 1.48, d + 0.7)
        piece("box", "solid", "#987b65", x + w * 0.22, y + 3.75, z - 0.8, 0.55, 1.3, 0.57)
        const front = z + d / 2 + 0.02
        piece("box", "solid", "#755749", x, y + 0.83, front, 0.79, 1.7, 0.09)
        for (const side of [-1, 1]) {
          piece("box", "solid", "#785d48", x + side * w * 0.32, y + 1.48, front, 1.02, 1.05, 0.11)
          piece("box", "glow", "#ffe2a5", x + side * w * 0.32, y + 1.48, front + 0.065, 0.76, 0.77, 0.04)
          piece("box", "solid", "#786553", x + side * w * 0.32, y + 1.48, front + 0.1, 0.07, 0.81, 0.04)
        }
        colliders.push({ center: [x, y + 1.5, z], half: [w / 2, 1.6, d / 2] })
        for (const side of [-1, 1]) {
          for (let a = -w / 2 + 0.25; a < w / 2; a += 0.55)
            circles.push([x + a, front - (d * (side + 1)) / 2, 0.26])
          for (let a = -d / 2; a <= d / 2; a += 0.55) circles.push([x + (side * w) / 2, z + a, 0.26])
        }
      }
      for (const [dx, dz] of [
        [5, 15],
        [29, 14],
        [12, 21],
      ]) {
        const x = x0 + dx,
          z = z0 + dz,
          y = terrainHeight(x, z)
        piece("trunk", "solid", "#445358", x, y + 1.7, z, 0.1, 3.4, 0.1)
        piece("box", "solid", "#445358", x + 0.34, y + 3.38, z, 0.83, 0.1, 0.12)
        piece("box", "glow", "#ffe8c0", x + 0.68, y + 3.24, z, 0.42, 0.22, 0.42)
        lamps.push(new THREE.Vector3(x + 0.68, y + 3.15, z))
        obstacle(x, z, 0.13, 3.4)
      }
      // A diamond warning sign with a raised bend symbol, readable from the road.
      const x = x0 + 2.3,
        z = z0 + 7,
        y = terrainHeight(x, z)
      piece("box", "solid", "#646663", x, y + 0.85, z, 0.12, 1.7, 0.12)
      piece("box", "solid", "#efbe55", x, y + 1.75, z, 0.93, 0.93, 0.1, -0.35, Math.PI / 4)
      piece("box", "solid", "#493f37", x, y + 1.72, z + 0.07, 0.12, 0.48, 0.06, -0.35, -0.38)
      piece("box", "solid", "#493f37", x + 0.11, y + 1.89, z + 0.07, 0.12, 0.31, 0.07, -0.35, 0.48)
      obstacle(x, z, 0.13, 1.8)
      for (let i = 0; i < 3; i++) {
        const x = x0 + 7 + i * 1.6,
          z = z0 + 23 + (i % 2),
          y = terrainHeight(x, z)
        const wool = piece("crown", "solid", "#f0e7cd", x, y + 0.61, z, 0.52, 0.41, 0.72)
        const legs = [-0.25, 0.25].flatMap((dx) =>
          [-0.35, 0.35].map((dz) => ({
            dx,
            dz,
            leg: piece("trunk", "solid", "#6a5c50", x + dx, y + 0.23, z + dz, 0.07, 0.42, 0.07),
          })),
        )
        const head = piece("crown", "solid", "#665c50", x, y + 0.68, z + 0.57, 0.23, 0.24, 0.28)
        let gx = x,
          gz = z,
          yaw = 0
        animations.push((t, cx, cz, dt) => {
          const distance = Math.hypot(gx - cx, gz - cz)
          const fleeing = distance < 3.8
          const dx = fleeing ? gx - cx : x + 1.2 * Math.sin(t * 0.17 + i) - gx
          const dz = fleeing ? gz - cz : z + Math.cos(t * 0.13 + i) - gz
          const travel = Math.hypot(dx, dz)
          const step = Math.min(travel, (fleeing ? 2.5 : 0.37) * Math.min(dt, 0.1))
          if (travel > 0.08) {
            const turn = Math.atan2(dx, dz) - yaw
            yaw += Math.atan2(Math.sin(turn), Math.cos(turn)) * (1 - Math.exp(-5 * dt))
            gx += (dx / travel) * step
            gz += (dz / travel) * step
          }
          const floor = terrainHeight(gx, gz),
            sin = Math.sin(yaw),
            cos = Math.cos(yaw)
          const gait = Math.sin(t * (fleeing ? 9 : 3) + i) * Math.min(travel, 1)
          placeAnimated(wool, gx, floor + 0.61 + Math.abs(gait) * 0.025, gz, 0.52, 0.41, 0.72, yaw)
          for (const { dx, dz, leg } of legs) {
            const stride = dz + Math.sign(dx * dz) * gait * 0.1
            placeAnimated(
              leg,
              gx + dx * cos + stride * sin,
              floor + 0.23,
              gz - dx * sin + stride * cos,
              0.07,
              0.42,
              0.07,
              yaw,
            )
          }
          const headY = fleeing ? 0.79 : 0.6 + 0.11 * Math.sin(t * 0.9 + i)
          placeAnimated(head, gx + 0.57 * sin, floor + headY, gz + 0.57 * cos, 0.23, 0.24, 0.28, yaw)
        })
      }
    }
    if (camp) {
      const x = x0 + 20,
        z = z0 + 25,
        y = terrainHeight(x, z)
      for (let i = 0; i < 10; i++) {
        const a = (i * TAU) / 10,
          gx = x + 0.78 * Math.cos(a),
          gz = z + 0.78 * Math.sin(a)
        piece("stone", "solid", "#8c867d", gx, terrainHeight(gx, gz) + 0.09, gz, 0.24, 0.18, 0.21, a)
      }
      for (const a of [-0.7, 0.7]) piece("box", "solid", "#634534", x, y + 0.14, z, 0.24, 0.23, 1.35, a)
      const flame = piece("crown", "fire", "#ff8b42", x, y + 0.52, z, 0.39, 0.66, 0.38)
      const core = piece("pine", "fire", "#ffdb81", x + 0.12, y + 0.37, z + 0.16, 0.23, 0.67, 0.22)
      animations.push((t) => {
        placeAnimated(
          flame,
          x + 0.05 * Math.sin(5 * t),
          y + 0.49,
          z,
          0.36,
          0.53 + 0.1 * Math.sin(7 * t),
          0.34,
        )
        placeAnimated(core, x + 0.12, y + 0.4, z + 0.16, 0.24, 0.69 + 0.12 * Math.sin(9 * t), 0.22)
      })
      lamps.push(new THREE.Vector3(x, y + 0.78, z))
      for (const side of [-1, 1])
        piece("box", "solid", "#8b6141", x + side * 1.9, y + 0.25, z, 0.46, 0.45, 1.98, 0.12 * side)
    }
    const river = nearestRiver(x0 + 20, z0 + 20)
    if (river >= z0 && river < z0 + 40) {
      for (let i = 0; i < 6; i++) {
        const x = x0 + 4 + rand() * 32,
          phase = rand() * TAU,
          tint = i % 3 ? "#495f57" : "#b48756"
        const fish = piece(
          "crown",
          "solid",
          tint,
          x,
          WATER_Y - 0.31,
          nearestRiver(x, river),
          0.32,
          0.085,
          0.11,
        )
        const tail = piece("stone", "solid", tint, x - 0.32, WATER_Y - 0.31, river, 0.13, 0.12, 0.045)
        animations.push((t, cx, cz) => {
          const a = t * 0.35 + phase,
            gx = x + 2.1 * Math.sin(a),
            gz = nearestRiver(gx, river) + 0.82 * Math.cos(a + phase)
          const flee = Math.max(0, 1 - Math.hypot(gx - cx, gz - cz) / 4)
          const y = WATER_Y - 0.3 - 0.4 * flee,
            yaw = Math.atan2(0.82 * Math.sin(a + phase), 2.1 * Math.cos(a))
          placeAnimated(fish, gx, y, gz, 0.32, 0.085, 0.11, yaw)
          placeAnimated(
            tail,
            gx - 0.33 * Math.cos(yaw),
            y,
            gz + 0.33 * Math.sin(yaw),
            0.13,
            0.12,
            0.045,
            yaw + 0.34 * Math.sin(t * 7 + phase),
          )
        })
      }
    }
    if ((ix + iz) % 3 === 0)
      for (let i = 0; i < 3; i++) {
        const x = x0 + 18 + i,
          z = z0 + 24 + i,
          base = terrainHeight(x, z) + 5.8 + i * 0.4
        const bird = piece("bird", "birdMat", "#645c56", x, base, z, 1, 1, 1)
        animations.push((t) => {
          const a = t * 0.22 + i * 0.15
          placeAnimated(
            bird,
            x + 5 * Math.sin(a),
            base + 0.35 * Math.cos(a * 2),
            z + 4 * Math.cos(a),
            1,
            1,
            1,
            Math.atan2(5 * Math.cos(a), -4 * Math.sin(a)),
          )
        })
      }
    for (const b of batches.values()) {
      const mesh = new THREE.InstancedMesh(geos[b.shape], materials[b.finish], b.transforms.length)
      b.transforms.forEach((m, i) => {
        mesh.setMatrixAt(i, m)
        mesh.setColorAt(i, b.colors[i])
      })
      mesh.castShadow = !["pool", "tuft"].includes(b.shape) && b.finish !== "fire"
      mesh.receiveShadow = true
      mesh.computeBoundingSphere()
      if (mesh.boundingSphere) mesh.boundingSphere.radius += 6
      b.mesh = mesh
      b.transforms.length = 0
      b.colors.length = 0
      group.add(mesh)
      instances.push(mesh)
    }
    scene.add(group)
    return { group, floor, terrain, circles, colliders, animations, instances, lamps, pools }
  }
  const tiles = new Map<string, ReturnType<typeof makeTile>>()
  const floors: THREE.Mesh[] = []
  const queue: [number, number][] = []
  let lastX = Infinity,
    lastZ = Infinity,
    revision = 0,
    nearestLamp: THREE.Vector3 | undefined
  function remove(tile: ReturnType<typeof makeTile>) {
    scene.remove(tile.group)
    tile.terrain.dispose()
    for (const mesh of tile.instances) mesh.dispose()
    floors.splice(floors.indexOf(tile.floor), 1)
  }
  function stream(x: number, z: number) {
    const ix = Math.floor(x / TILE_SIZE),
      iz = Math.floor(z / TILE_SIZE)
    const first = tiles.size === 0
    if (ix !== lastX || iz !== lastZ) {
      lastX = ix
      lastZ = iz
      queue.length = 0
      for (const [key, tile] of tiles) {
        if (
          Math.abs(tile.group.position.x / TILE_SIZE - ix) > RADIUS ||
          Math.abs(tile.group.position.z / TILE_SIZE - iz) > RADIUS
        ) {
          remove(tile)
          tiles.delete(key)
          revision++
        }
      }
      for (let dx = -RADIUS; dx <= RADIUS; dx++)
        for (let dz = -RADIUS; dz <= RADIUS; dz++) {
          if (!tiles.has(ix + dx + "," + (iz + dz))) queue.push([ix + dx, iz + dz])
        }
      queue.sort(
        (a, b) =>
          Math.hypot((a[0] + 0.5) * TILE_SIZE - x, (a[1] + 0.5) * TILE_SIZE - z) -
          Math.hypot((b[0] + 0.5) * TILE_SIZE - x, (b[1] + 0.5) * TILE_SIZE - z),
      )
    }
    const budget = first ? 9 : 1
    for (let i = 0; i < budget && queue.length; i++) {
      const [tx, tz] = queue.shift()!
      const tile = makeTile(tx, tz)
      tiles.set(tx + "," + tz, tile)
      floors.push(tile.floor)
      revision++
    }
  }
  return {
    stream,
    floors,
    get count() {
      return tiles.size
    },
    get revision() {
      return revision
    },
    get pending() {
      return queue.length > 0
    },
    colliders: () => Array.from(tiles.values()).flatMap((tile) => tile.colliders),
    near(x: number, z: number, visit: (circles: number[][]) => void) {
      for (const tile of tiles.values()) {
        if (Math.abs(x - tile.group.position.x - 20) < 25 && Math.abs(z - tile.group.position.z - 20) < 25)
          visit(tile.circles)
      }
    },
    update(
      dt: number,
      x: number,
      z: number,
      depth: number,
      speed: number,
      rain: number,
      night: number,
      reduced: boolean,
    ) {
      if (!reduced) time.value += dt
      wind.value = reduced ? 0 : 0.42 + 0.22 * Math.sin(time.value * 0.27) + rain * 0.5
      glow.emissiveIntensity = 0.15 + night * 1.95
      puddle.opacity = 0.4 + rain * 0.4
      wake.value.set(x, z, clamp(depth * Math.abs(speed) * 0.55, 0, 1))
      let lightDistance = Infinity,
        wet = 0
      nearestLamp = undefined
      for (const tile of tiles.values()) {
        if (Math.abs(x - tile.group.position.x - 20) > 52 || Math.abs(z - tile.group.position.z - 20) > 52)
          continue
        if (!reduced) for (const animate of tile.animations) animate(time.value, x, z, dt)
        for (const p of tile.lamps) {
          const d = (p.x - x) ** 2 + (p.z - z) ** 2
          if (d < lightDistance) {
            lightDistance = d
            nearestLamp = p
          }
        }
        for (const p of tile.pools)
          wet = Math.max(wet, 1 - Math.hypot((x - p.x) / p.r, (z - p.z) / (p.r * 0.62)))
      }
      if (nearestLamp) {
        lamp.position.copy(nearestLamp)
        lamp.target.position.copy(nearestLamp)
        lamp.target.position.y -= 3
      }
      lamp.intensity = lightDistance < 250 ? night * 18 : 0
      lamp.castShadow = lamp.intensity > 1.5
      return { wet, wind: 0.42 + 0.22 * Math.sin(time.value * 0.27) + rain * 0.5 }
    },
    dispose() {
      for (const tile of tiles.values()) remove(tile)
      tiles.clear()
      scene.remove(lamp, lamp.target)
      lamp.dispose()
      for (const g of Object.values(geos)) g.dispose()
      for (const mat of [...Object.values(materials), water]) mat.dispose()
      groundMaterial.dispose()
    },
  }
}
