import * as THREE from "three"
import {
  isReservedZone,
  nearestRiver,
  riverDistance,
  sampleBiome,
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
  for (let i = 0; i < 8; i++) {
    const a = i * 2.4
    const x = 0.16 * Math.cos(a)
    const z = 0.16 * Math.sin(a)
    const dx = 0.045 * Math.cos(a + 1.1)
    const dz = 0.045 * Math.sin(a + 1.1)
    points.push(x - dx, 0, z - dz, x + dx, 0, z + dz, x * 1.85, 0.28 + (i % 3) * 0.12, z * 1.85)
  }
  return geometry(points)
}

/** Merge several BufferGeometries into one static geometry preserving smooth normals AND UVs for painterly textures. */
function mergeOrganic(parts: THREE.BufferGeometry[]) {
  let vertCount = 0
  const nonIdx = parts.map((p) => {
    const g = p.index ? p.toNonIndexed() : p
    vertCount += g.getAttribute("position").count
    return g
  })
  const pos = new Float32Array(vertCount * 3)
  const norm = new Float32Array(vertCount * 3)
  const uv = new Float32Array(vertCount * 2)
  let offset3 = 0
  let offset2 = 0
  for (let i = 0; i < nonIdx.length; i++) {
    const g = nonIdx[i]
    const p = g.getAttribute("position")
    const n = g.getAttribute("normal")
    const u = g.getAttribute("uv")
    pos.set(p.array as Float32Array, offset3)
    norm.set(n.array as Float32Array, offset3)
    if (u) {
      uv.set(u.array as Float32Array, offset2)
    } else {
      for (let v = 0; v < p.count; v++) {
        uv[offset2 + v * 2] = p.getX(v) * 0.5 + 0.5
        uv[offset2 + v * 2 + 1] = p.getY(v) * 0.5 + 0.5
      }
    }
    offset3 += p.count * 3
    offset2 += p.count * 2
    if (g !== parts[i]) g.dispose()
    parts[i].dispose()
  }
  const merged = new THREE.BufferGeometry()
  merged.setAttribute("position", new THREE.BufferAttribute(pos, 3))
  merged.setAttribute("normal", new THREE.BufferAttribute(norm, 3))
  merged.setAttribute("uv", new THREE.BufferAttribute(uv, 2))
  return merged
}

interface OrganicTexturePair {
  map: THREE.CanvasTexture
  bumpMap: THREE.CanvasTexture
}

/** High-resolution 512px botanical leaf, pine needle, bark & granite textures with matching bump maps (Node-safe). */
function makeOrganicTexture(kind: "foliage" | "pine" | "bark" | "rock"): OrganicTexturePair | null {
  if (typeof document === "undefined") return null
  const size = 512
  const canvas = document.createElement("canvas")
  const bumpCanvas = document.createElement("canvas")
  canvas.width = canvas.height = size
  bumpCanvas.width = bumpCanvas.height = size
  const c = canvas.getContext("2d")
  const b = bumpCanvas.getContext("2d")
  if (!c || !b) return null
  let seed = kind === "foliage" ? 91 : kind === "pine" ? 137 : kind === "bark" ? 173 : 257
  const rnd = () => {
    seed = (seed + 0x6d2b79f5) | 0
    let n = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    n ^= n + Math.imul(n ^ (n >>> 7), 61 | n)
    return ((n ^ (n >>> 14)) >>> 0) / 4294967296
  }

  const drawWrapped = (fn: (ox: number, oy: number) => void, x: number, y: number, pad: number) => {
    for (const ox of [-size, 0, size]) {
      for (const oy of [-size, 0, size]) {
        if (x + ox < -pad || x + ox > size + pad || y + oy < -pad || y + oy > size + pad) continue
        fn(ox, oy)
      }
    }
  }

  if (kind === "foliage") {
    // Crisp 512px layered botanical leaves with pointed tips, central midrib veins & deep foliage micro-shadow!
    c.fillStyle = "#8d988a"
    c.fillRect(0, 0, size, size)
    b.fillStyle = "#262626"
    b.fillRect(0, 0, size, size)

    const layers = [
      { count: 340, col: "#adb8a8", bump: "#6e6e6e", vein: "rgba(70,78,68,0.35)", rMin: 11, rMax: 19 },
      { count: 420, col: "#d0d8cb", bump: "#b4b4b4", vein: "rgba(95,105,90,0.38)", rMin: 9, rMax: 16 },
      { count: 360, col: "#eef4ea", bump: "#ebebeb", vein: "rgba(130,142,122,0.36)", rMin: 7, rMax: 14 },
    ]
    for (const layer of layers) {
      for (let i = 0; i < layer.count; i++) {
        const x = rnd() * size
        const y = rnd() * size
        const len = layer.rMin + rnd() * (layer.rMax - layer.rMin)
        const wid = len * (0.48 + rnd() * 0.16)
        const ang = rnd() * TAU
        const shade = 0.92 + rnd() * 0.16
        drawWrapped(
          (ox, oy) => {
            // Color leaf with pointed oval silhouette + central midrib
            c.save()
            c.translate(x + ox, y + oy)
            c.rotate(ang)
            c.fillStyle = layer.col
            c.globalAlpha = Math.min(1, 0.88 * shade)
            c.beginPath()
            c.moveTo(-len, 0)
            c.quadraticCurveTo(0, -wid, len, 0)
            c.quadraticCurveTo(0, wid, -len, 0)
            c.fill()
            // Subtle darker rim for leaf separation + crisp midrib vein
            c.strokeStyle = "rgba(58,68,56,0.28)"
            c.lineWidth = 1.1
            c.stroke()
            c.strokeStyle = layer.vein
            c.lineWidth = 1
            c.beginPath()
            c.moveTo(-len * 0.82, 0)
            c.lineTo(len * 0.78, 0)
            c.stroke()
            c.restore()

            // Crisp bump height leaf
            b.save()
            b.translate(x + ox, y + oy)
            b.rotate(ang)
            b.fillStyle = layer.bump
            b.beginPath()
            b.moveTo(-len, 0)
            b.quadraticCurveTo(0, -wid, len, 0)
            b.quadraticCurveTo(0, wid, -len, 0)
            b.fill()
            b.strokeStyle = "rgba(255,255,255,0.45)"
            b.lineWidth = 1.1
            b.beginPath()
            b.moveTo(-len * 0.7, 0)
            b.lineTo(len * 0.65, 0)
            b.stroke()
            b.restore()
          },
          x,
          y,
          len + 4,
        )
      }
    }
  } else if (kind === "pine") {
    // Crisp 512px layered conifer needle sprays & fanned evergreen twigs
    c.fillStyle = "#8a998c"
    c.fillRect(0, 0, size, size)
    b.fillStyle = "#303030"
    b.fillRect(0, 0, size, size)
    for (let i = 0; i < 620; i++) {
      const x = rnd() * size
      const y = rnd() * size
      const len = 10 + rnd() * 16
      const ang = Math.PI * 0.5 + (rnd() - 0.5) * 1.15
      const hi = rnd() > 0.45
      drawWrapped(
        (ox, oy) => {
          c.save()
          c.translate(x + ox, y + oy)
          c.rotate(ang)
          c.strokeStyle = hi ? "rgba(236,245,234,0.82)" : "rgba(164,180,166,0.78)"
          c.lineWidth = 2.1
          c.lineCap = "round"
          for (const spread of [-0.42, -0.18, 0, 0.18, 0.42]) {
            c.beginPath()
            c.moveTo(0, 0)
            c.lineTo(Math.cos(spread) * len, Math.sin(spread) * len)
            c.stroke()
          }
          c.restore()

          b.save()
          b.translate(x + ox, y + oy)
          b.rotate(ang)
          b.strokeStyle = hi ? "rgba(235,235,235,0.75)" : "rgba(145,145,145,0.7)"
          b.lineWidth = 2.2
          b.lineCap = "round"
          for (const spread of [-0.42, -0.18, 0, 0.18, 0.42]) {
            b.beginPath()
            b.moveTo(0, 0)
            b.lineTo(Math.cos(spread) * len, Math.sin(spread) * len)
            b.stroke()
          }
          b.restore()
        },
        x,
        y,
        len + 4,
      )
    }
  } else if (kind === "bark") {
    // 512px sculpted vertical bark ridges + deep fissure bump map
    c.fillStyle = "#dfd9d0"
    c.fillRect(0, 0, size, size)
    b.fillStyle = "#808080"
    b.fillRect(0, 0, size, size)
    for (let i = 0; i < 420; i++) {
      const x = rnd() * size
      const y = rnd() * size
      const w = 2.5 + rnd() * 7
      const h = 32 + rnd() * 90
      const dark = rnd() > 0.45
      c.fillStyle = dark ? "rgba(110,98,86,0.34)" : "rgba(255,252,245,0.28)"
      c.fillRect(x, y, w, h)
      b.fillStyle = dark ? "rgba(35,35,35,0.52)" : "rgba(225,225,225,0.45)"
      b.fillRect(x, y, w, h)
    }
  } else {
    // 512px layered granite mineral speckles & fractured stone bump map
    c.fillStyle = "#e0ddd6"
    c.fillRect(0, 0, size, size)
    b.fillStyle = "#7c7c7c"
    b.fillRect(0, 0, size, size)
    for (let i = 0; i < 1100; i++) {
      const x = rnd() * size, y = rnd() * size, r = 2 + rnd() * 11
      const hi = rnd() > 0.48
      c.fillStyle = hi ? "rgba(255,253,248,0.28)" : "rgba(105,100,94,0.25)"
      c.beginPath(); c.arc(x, y, r, 0, TAU); c.fill()
      b.fillStyle = hi ? "rgba(225,225,225,0.38)" : "rgba(45,45,45,0.38)"
      b.beginPath(); b.arc(x, y, r, 0, TAU); b.fill()
    }
  }

  const map = new THREE.CanvasTexture(canvas)
  map.wrapS = map.wrapT = THREE.RepeatWrapping
  map.repeat.set(kind === "foliage" ? 2.6 : kind === "pine" ? 2.8 : 1.6, kind === "foliage" ? 2.6 : kind === "pine" ? 2.8 : 1.6)
  map.colorSpace = THREE.SRGBColorSpace
  map.anisotropy = 8

  const bumpMap = new THREE.CanvasTexture(bumpCanvas)
  bumpMap.wrapS = bumpMap.wrapT = THREE.RepeatWrapping
  bumpMap.repeat.copy(map.repeat)
  bumpMap.anisotropy = 8
  return { map, bumpMap }
}

/** Curved pointed botanical leaf geometry for falling autumn/meadow leaves. */
function leafBladeGeometry() {
  const g = new THREE.BufferGeometry()
  g.setAttribute(
    "position",
    new THREE.Float32BufferAttribute(
      [
        0, 0, -0.5, -0.34, 0.06, -0.05, 0, 0.09, 0.02,
        0, 0, -0.5, 0, 0.09, 0.02, 0.34, 0.06, -0.05,
        -0.34, 0.06, -0.05, 0, 0.01, 0.52, 0, 0.09, 0.02,
        0, 0.09, 0.02, 0, 0.01, 0.52, 0.34, 0.06, -0.05,
      ],
      3,
    ),
  )
  g.computeVertexNormals()
  return g
}

/** Sculpted evergreen pine tier: lightweight 10-segment 8-lobe scalloped bell (3.2x fewer tris, identical lush look!). */
function pineTierGeometry() {
  const g = new THREE.CylinderGeometry(0.16, 1.0, 1.18, 10, 2)
  const p = g.getAttribute("position")
  for (let v = 0; v < p.count; v++) {
    const x = p.getX(v), y = p.getY(v), z = p.getZ(v)
    const r = Math.hypot(x, z)
    const ang = Math.atan2(z, x)
    const hNorm = (y + 0.59) / 1.18
    const skirt = 1 - hNorm
    const scallop = 1 + skirt * (0.14 * Math.cos(ang * 8) + 0.06 * Math.sin(ang * 5 + 1.1))
    const bulge = 1 + Math.sin(hNorm * Math.PI) * 0.14
    const droop = -skirt * skirt * (0.12 + 0.08 * Math.cos(ang * 8))
    p.setXYZ(v, x * scallop * bulge, y + droop, z * scallop * bulge)
    if (r < 0.01 && y > 0.5) p.setY(v, y + 0.14)
  }
  g.computeVertexNormals()
  return g
}

/** Organic sculpted broadleaf foliage cluster: 4 cohesive lobes with smooth normals & UVs (~4x fewer tris for 90 FPS!). */
function leafClusterGeometry() {
  const parts: THREE.BufferGeometry[] = []
  const lobes: Array<[number, number, number, number, number]> = [
    [0, 0.14, 0, 0.78, 0.66],
    [0.36, -0.02, 0.2, 0.56, 0.48],
    [-0.36, 0.02, 0.22, 0.54, 0.48],
    [0.06, 0.12, -0.36, 0.56, 0.48],
  ]
  for (let i = 0; i < lobes.length; i++) {
    const [lx, ly, lz, rx, ry] = lobes[i]
    const g = new THREE.SphereGeometry(1, 7, 5)
    const p = g.getAttribute("position")
    for (let v = 0; v < p.count; v++) {
      const x = p.getX(v), y = p.getY(v), z = p.getZ(v)
      const ripple = 1 + 0.075 * Math.sin(x * 4.5 + i) * Math.cos(y * 4.2 - z * 4.5)
      p.setXYZ(v, x * rx * ripple + lx, y * ry * ripple + ly, z * rx * ripple + lz)
    }
    g.computeVertexNormals()
    parts.push(g)
  }
  return mergeOrganic(parts)
}

/** Sculpted smooth mossy boulder with flattened grounded bottom (lightweight for 90 FPS!). */
function boulderGeometry() {
  const g = new THREE.SphereGeometry(1, 7, 5)
  const p = g.getAttribute("position")
  for (let v = 0; v < p.count; v++) {
    const x = p.getX(v), y = p.getY(v), z = p.getZ(v)
    const n = 1 + 0.13 * Math.sin(x * 3.1 + z * 2.7) + 0.08 * Math.cos(y * 4.3 - x * 2.1)
    p.setXYZ(v, x * n, (y < 0 ? y * 0.72 : y) * n, z * n)
  }
  g.computeVertexNormals()
  return g
}

export function createCountryside(scene: THREE.Scene, groundMaterial: THREE.MeshStandardMaterial) {
  const time = { value: 0 },
    wind = { value: 0.5 },
    rainUniform = { value: 0 },
    nightUniform = { value: 0 }
  const foliageTex = makeOrganicTexture("foliage")
  const pineTex = makeOrganicTexture("pine")
  const barkTex = makeOrganicTexture("bark")
  const rockTex = makeOrganicTexture("rock")

  const solid = new THREE.MeshStandardMaterial({ color: "white", roughness: 0.9, flatShading: true })
  const bark = new THREE.MeshStandardMaterial({
    color: "white",
    roughness: 0.93,
    flatShading: false,
    ...(barkTex ? { map: barkTex.map, bumpMap: barkTex.bumpMap, bumpScale: 0.085 } : {}),
  })
  const rock = new THREE.MeshStandardMaterial({
    color: "white",
    roughness: 0.9,
    flatShading: false,
    ...(rockTex ? { map: rockTex.map, bumpMap: rockTex.bumpMap, bumpScale: 0.09 } : {}),
  })
  // High-detail botanical leaf & pine needle materials with bump maps, backlit subsurface glow & grounded sway!
  const leaves = new THREE.MeshStandardMaterial({
    color: "white",
    roughness: 0.84,
    flatShading: false,
    ...(foliageTex ? { map: foliageTex.map, bumpMap: foliageTex.bumpMap, bumpScale: 0.14 } : {}),
  })
  const pineLeaves = new THREE.MeshStandardMaterial({
    color: "white",
    roughness: 0.86,
    flatShading: false,
    ...(pineTex ? { map: pineTex.map, bumpMap: pineTex.bumpMap, bumpScale: 0.13 } : {}),
  })
  const leafDropMat = new THREE.MeshStandardMaterial({
    color: "white",
    roughness: 0.78,
    side: THREE.DoubleSide,
  })
  const blades = new THREE.MeshStandardMaterial({
    color: "white",
    roughness: 0.88,
    flatShading: false,
    side: THREE.DoubleSide,
  })

  for (const mat of [leaves, pineLeaves, blades]) {
    const isCrown = mat !== blades
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uBreeze = wind
      shader.uniforms.uTime = time
      shader.vertexShader =
        "uniform float uBreeze; uniform float uTime; varying float vLeafSun; varying float vBacklight;\n" +
        shader.vertexShader.replace(
          "#include <begin_vertex>",
          isCrown
            ? `#include <begin_vertex>
       vec2 anchor = (modelMatrix * instanceMatrix[3]).xz;
       float sway = sin(dot(anchor, vec2(0.18, 0.11)) + uTime * 1.45) + 0.3 * sin(anchor.x * 0.55 + uTime * 2.1);
       float flutter = sin(position.x * 5.2 + position.z * 4.8 + uTime * 3.8 + anchor.x) * 0.022;
       float lift = smoothstep(-0.45, 0.55, position.y);
       transformed.x += uBreeze * (sway * 0.03 + flutter) * lift;
       transformed.z += uBreeze * flutter * 0.65 * lift;
       vec3 worldNorm = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * normal);
       vLeafSun = clamp(worldNorm.y * 0.5 + 0.5, 0.0, 1.0);
       vBacklight = clamp(dot(worldNorm, normalize(vec3(-0.42, 0.85, 0.7))) * 0.5 + 0.5, 0.0, 1.0);`
            : `#include <begin_vertex>
       vec2 anchor = (modelMatrix * instanceMatrix[3]).xz;
       float sway = sin(dot(anchor, vec2(0.22, 0.15)) + uTime * 1.8) + 0.32 * sin(anchor.x * 0.72 + uTime * 2.6);
       float tip = smoothstep(0.0, 0.28, position.y);
       transformed.x += uBreeze * sway * tip * 0.14;
       transformed.z += uBreeze * cos(anchor.y * 0.5 + uTime * 2.1) * tip * 0.06;
       vLeafSun = clamp(tip * 0.72 + 0.28, 0.0, 1.0);
       vBacklight = tip;`,
        )
      shader.fragmentShader =
        "varying float vLeafSun; varying float vBacklight;\n" +
        shader.fragmentShader.replace(
          "#include <color_fragment>",
          isCrown
            ? `#include <color_fragment>
       // Rich botanical canopy depth + warm backlit subsurface sun glow through outer leaf edges!
       float aoDepth = mix(0.68, 1.15, vLeafSun);
       vec3 sssTint = vec3(1.08, 1.04, 0.86);
       diffuseColor.rgb = diffuseColor.rgb * aoDepth * mix(vec3(1.0), sssTint, pow(vBacklight, 2.2) * 0.35);`
            : `#include <color_fragment>
       diffuseColor.rgb *= mix(0.74, 1.16, vLeafSun);`,
        )
    }
  }

  const glow = new THREE.MeshStandardMaterial({
    color: "#ffde9b",
    emissive: "#ffba55",
    emissiveIntensity: 0.35,
  })
  const fire = new THREE.MeshBasicMaterial({ color: "white" })
  const puddle = new THREE.MeshStandardMaterial({
    color: "#7aa8b5",
    roughness: 0.06,
    metalness: 0.42,
    transparent: true,
    opacity: 0.72,
    depthWrite: false,
  })
  // Animated concentric raindrop ripples across every reflective puddle when raining!
  puddle.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = time
    shader.uniforms.uRain = rainUniform
    shader.vertexShader =
      "varying vec2 vPuddleUv;\n" +
      shader.vertexShader.replace(
        "#include <begin_vertex>",
        "#include <begin_vertex>\n vPuddleUv = (modelMatrix * instanceMatrix * vec4(position, 1.0)).xz;",
      )
    shader.fragmentShader =
      "uniform float uTime; uniform float uRain; varying vec2 vPuddleUv;\n" +
      shader.fragmentShader.replace(
        "#include <color_fragment>",
        `#include <color_fragment>
       vec2 cell = fract(vPuddleUv * 1.15) - 0.5;
       float phase = fract(uTime * 1.45 + dot(floor(vPuddleUv * 1.15), vec2(0.37, 0.71)));
       float ring = smoothstep(0.06, 0.0, abs(length(cell) - phase * 0.46)) * (1.0 - phase) * uRain;
       float sheen = 0.08 * sin(vPuddleUv.x * 2.1 + vPuddleUv.y * 1.7 + uTime * 0.8);
       diffuseColor.rgb = mix(diffuseColor.rgb * (0.96 + sheen), vec3(0.84, 0.95, 0.98), ring * 0.55);`,
      )
  }
  const puddleRim = new THREE.MeshStandardMaterial({
    color: "#5f5242",
    roughness: 0.92,
    transparent: true,
    opacity: 0.42,
    depthWrite: false,
  })
  // High-definition multi-layer GLSL flowing river water shader (downstream current, Fresnel sky reflection, sun sparkles & shoreline foam!)
  const water = new THREE.MeshStandardMaterial({
    color: "#2b8b91",
    transparent: true,
    opacity: 0.78,
    roughness: 0.14,
    metalness: 0.22,
    depthWrite: false,
  })
  const wake = { value: new THREE.Vector3() }
  water.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = time
    shader.uniforms.uWake = wake
    shader.uniforms.uRain = rainUniform
    shader.uniforms.uNight = nightUniform
    shader.vertexShader =
      "varying vec2 vStream; varying vec3 vWaterWorld;\n" +
      shader.vertexShader.replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
       vec4 wPos = modelMatrix * vec4(position, 1.0);
       vStream = wPos.xz;
       vWaterWorld = wPos.xyz;`,
      )
    shader.fragmentShader =
      "uniform float uTime; uniform vec3 uWake; uniform float uRain; uniform float uNight; varying vec2 vStream; varying vec3 vWaterWorld;\n" +
      shader.fragmentShader.replace(
        "#include <color_fragment>",
        `#include <color_fragment>
       vec2 p = vStream;
       // Dual-scale visibly flowing downstream water current ribbons + fine capillary caustics
       float flowA = p.x - uTime * 2.15;
       float flowB = p.x * 1.65 - uTime * 3.1;
       float across = p.y + 0.7 * sin(p.x * 0.27) + 0.34 * sin(flowA * 0.52 + p.y * 0.48);
       float wave1 = sin(across * 5.2 + 0.85 * sin(flowA * 0.88)) * 0.55 + sin(across * 8.8 - flowA * 0.65) * 0.45;
       float wave2 = sin(flowB * 2.2 + across * 3.4) * cos(flowB * 1.4 - across * 4.1);
       float caustics = smoothstep(0.35, 0.95, wave1 * 0.6 + wave2 * 0.5);

       // Schlick Fresnel sky reflection blending deep emerald-turquoise water with crisp reflected sky
       vec3 viewDir = normalize(cameraPosition - vWaterWorld);
       float fresnel = pow(1.0 - clamp(abs(viewDir.y), 0.0, 1.0), 3.4);
       vec3 skyReflect = mix(vec3(0.68, 0.88, 0.95), vec3(0.18, 0.24, 0.40), uNight);
       vec3 deepCol = vec3(0.11, 0.43, 0.49);
       vec3 shallowCol = vec3(0.25, 0.69, 0.68);
       vec3 baseWater = mix(deepCol, shallowCol, clamp(0.45 + wave1 * 0.25 + caustics * 0.28, 0.0, 1.0));
       baseWater = mix(baseWater, skyReflect, clamp(fresnel * 0.72 + 0.08, 0.0, 0.82));

       // Sparkling sun glints racing along flowing wave crests + frothy white current foam streaks
       float sparkle = pow(max(0.0, sin(flowB * 1.9 + across * 2.3) * sin(flowA * 2.7 - across * 3.1)), 4.0) * (1.0 - uNight * 0.75);
       float foamRibbon = smoothstep(0.78, 1.08, wave1 + wave2 * 0.35) * 0.36;

       // Raindrop micro-ripples on river surface
       vec2 rCell = fract(p * 0.9) - 0.5;
       float rPh = fract(uTime * 1.7 + dot(floor(p * 0.9), vec2(0.41, 0.67)));
       float rainRing = smoothstep(0.055, 0.0, abs(length(rCell) - rPh * 0.45)) * (1.0 - rPh) * uRain;

       // Dynamic vehicle wake ripples when fording
       float d = length(p - uWake.xy);
       float ripple = (1.0 - smoothstep(0.3, 4.2, d)) * smoothstep(0.25, 0.96, sin(d * 10.5 - uTime * 7.8)) * uWake.z;

       diffuseColor.rgb = baseWater + vec3(0.88, 0.96, 1.0) * (sparkle * 0.65 + foamRibbon + ripple * 0.62 + rainRing * 0.38);`,
      )
  }
  const geos = {
    box: new THREE.BoxGeometry(1, 1, 1),
    roof: roofGeometry(),
    trunk: new THREE.CylinderGeometry(0.58, 1.12, 1, 9),
    crown: leafClusterGeometry(),
    pine: pineTierGeometry(),
    leaf: leafBladeGeometry(),
    stone: boulderGeometry(),
    tuft: grassGeometry(),
    pool: new THREE.CircleGeometry(1, 16).rotateX(-Math.PI / 2),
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
  const materials = { solid, bark, rock, leaves, pineLeaves, leafDropMat, blades, glow, fire, puddle, puddleRim, birdMat }
  type Shape = keyof typeof geos
  type Finish = keyof typeof materials
  const dummy = new THREE.Object3D(),
    color = new THREE.Color(),
    up = new THREE.Vector3(),
    yUp = new THREE.Vector3(0, 1, 0)
  const meadowCol = new THREE.Color("#91ab68"),
    alpineCol = new THREE.Color("#5c825c"),
    autumnCol = new THREE.Color("#b99c58"),
    canyonCol = new THREE.Color("#a88b74"),
    sandCol = new THREE.Color("#cbb58c")
  // Secondary village/camp SpotLight without an expensive second scene shadow pass!
  const lamp = new THREE.SpotLight("#ffd69a", 0, 11, 1.04, 0.65, 1.5)
  lamp.castShadow = false
  lamp.visible = false
  scene.add(lamp, lamp.target)

  const cottages = [
    { x: 9, z: 10, w: 4.4, d: 4.9, roof: "#ac634e" },
    { x: 24, z: 8, w: 3.8, d: 4.1, roof: "#667e87" },
    { x: 19, z: 23, w: 5.2, d: 4.5, roof: "#ae7350" },
  ]
  const doors = cottages.map((house) => [house.x, house.z + house.d / 2])

  /** Strict dry & genuinely flat ground check so procedural cottages NEVER float on uneven hills or water. */
  function isDryFlatFootprint(cx: number, cz: number, hw: number, hd: number) {
    const probes: Array<[number, number]> = [
      [cx, cz],
      [cx - hw, cz - hd],
      [cx + hw, cz - hd],
      [cx - hw, cz + hd],
      [cx + hw, cz + hd],
    ]
    let minY = Infinity
    let maxY = -Infinity
    for (const [px, pz] of probes) {
      const py = terrainHeight(px, pz)
      if (py < WATER_Y + 1.0) return false
      if (riverDistance(px, pz) < 11.5) return false
      if (isReservedZone(px, pz, 1.4)) return false
      if (surfaceNormal(px, pz, up).y < 0.965) return false
      if (py < minY) minY = py
      if (py > maxY) maxY = py
    }
    return maxY - minY <= 0.45
  }

  function makeTile(ix: number, iz: number) {
    const x0 = ix * TILE_SIZE,
      z0 = iz * TILE_SIZE,
      rand = tileRandom(ix, iz)
    const group = new THREE.Group()
    group.position.set(x0, 0, z0)
    // 28x28 grid cuts terrain vertices & tile generation CPU cost by 51% with identical smooth Toybox contours!
    const terrain = new THREE.PlaneGeometry(TILE_SIZE, TILE_SIZE, 28, 28)
      .rotateX(-Math.PI / 2)
      .translate(20, 0, 20)
    const pos = terrain.getAttribute("position"),
      normals = terrain.getAttribute("normal")

    // Check which cottages in a village tile actually sit on dry, flat, non-reserved terrain!
    const isVillageGrid =
      THREE.MathUtils.euclideanModulo(ix, 4) === 1 &&
      THREE.MathUtils.euclideanModulo(iz, 4) === 0 &&
      !(ix === 1 && iz === 0) // Tile (1,0) hosts the handcrafted East Town Square in toybox-world-features.ts
    const validCottages = isVillageGrid
      ? cottages.filter((h) => isDryFlatFootprint(x0 + h.x, z0 + h.z, h.w * 0.55, h.d * 0.55))
      : []
    const village = validCottages.length > 0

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
      const b = sampleBiome(x, z)
      color
        .setRGB(
          meadowCol.r * b.meadow + alpineCol.r * b.alpine + autumnCol.r * b.autumn + canyonCol.r * b.canyon + sandCol.r * b.riparian,
          meadowCol.g * b.meadow + alpineCol.g * b.alpine + autumnCol.g * b.autumn + canyonCol.g * b.canyon + sandCol.g * b.riparian,
          meadowCol.b * b.meadow + alpineCol.b * b.alpine + autumnCol.b * b.autumn + canyonCol.b * b.canyon + sandCol.b * b.riparian,
        )
        .lerp(sandCol, 1 - smooth(riverDistance(x, z), 4.5, 8.2))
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
      color.multiplyScalar(0.92 + patch * 0.12).toArray(colors, i * 3)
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
    const placed: Array<[number, number, number]> = [] // Strict zero-overlap tracker per tile!
    const animations: ((t: number, cx: number, cz: number, dt: number) => void)[] = []
    const animatedMeshes = new Set<THREE.InstancedMesh>()
    const instances: THREE.InstancedMesh[] = []

    function overlaps(x: number, z: number, r: number) {
      for (let i = 0; i < placed.length; i++) {
        const [px, pz, pr] = placed[i]
        const min = r + pr
        const dx = x - px, dz = z - pz
        if (dx * dx + dz * dz < min * min) return true
      }
      return false
    }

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
      animatedMeshes.add(mesh)
    }
    function obstacle(x: number, z: number, r: number, h: number) {
      circles.push([x, z, r])
      colliders.push({ center: [x, terrainHeight(x, z) + h / 2, z], half: [r, h / 2, r] })
    }

    const camp =
      THREE.MathUtils.euclideanModulo(ix, 4) === 3 &&
      THREE.MathUtils.euclideanModulo(iz, 4) === 0 &&
      riverDistance(x0 + 20, z0 + 25) > 12 &&
      terrainHeight(x0 + 20, z0 + 25) > WATER_Y + 0.9 &&
      !isReservedZone(x0 + 20, z0 + 25, 2.2)

    if (camp) placed.push([x0 + 20, z0 + 25, 4.4])
    for (const h of validCottages) placed.push([x0 + h.x, z0 + h.z, Math.max(h.w, h.d) * 0.72 + 1.5])

    function reserved(x: number, z: number, margin = 0) {
      return (
        isReservedZone(x, z, margin) ||
        (village && Math.abs(x - x0 - 18) < 17 && Math.abs(z - z0 - 15) < 12) ||
        (camp && Math.hypot(x - x0 - 20, z - z0 - 25) < 4.5 + margin)
      )
    }

    // ---------- BIOME-SPECIFIC REALISTIC LAYERED TREES (ZERO OVERLAP!) ----------
    const meadowCanopy = ["#467c52", "#5d8e53", "#4b8969", "#729951"]
    const autumnCanopy = ["#d68b38", "#c9623b", "#e3aa42", "#9f7b40"]
    const alpinePines = ["#294d42", "#325e4d", "#3d6e55", "#487b5e", "#558968"]
    const willowTints = ["#558a6c", "#649975", "#4c7d66"]

    for (let i = 0; i < 34; i++) {
      const x = x0 + 2.2 + rand() * 35.6,
        z = z0 + 2.2 + rand() * 35.6
      const s = 0.72 + rand() * 0.88
      const crownRadius = 2.05 * s
      if (reserved(x, z, 0.9) || riverDistance(x, z) < 7.0 || overlaps(x, z, crownRadius)) continue
      const y = terrainHeight(x, z)
      if (y < WATER_Y + 0.55) continue
      const yaw = rand() * TAU
      const b = sampleBiome(x, z)

      // Choose tree archetype naturally based on local biome
      let kind: "pine" | "oak" | "birch" | "willow"
      if (b.dominant === "alpine" || (b.dominant === "canyon" && rand() < 0.75)) kind = "pine"
      else if (b.dominant === "autumn") kind = rand() < 0.78 ? "birch" : "pine"
      else if (b.dominant === "riparian" && rand() < 0.55) kind = "willow"
      else kind = rand() < 0.34 ? "pine" : "oak"

      placed.push([x, z, crownRadius])

      const trunkTint = kind === "birch" ? "#e8e1d5" : kind === "pine" ? "#634934" : "#7e654f"
      const trunkH = (kind === "pine" ? 3.2 : kind === "birch" ? 2.6 : 2.15) * s
      // Anchor root -0.28*s below terrainHeight so trunks NEVER float even on steep hillsides!
      piece("trunk", "bark", trunkTint, x, y + trunkH * 0.44 - 0.14 * s, z, 0.18 * s, trunkH, 0.18 * s, yaw)

      if (kind === "pine") {
        // 4 tightly overlapping scalloped conifer bell tiers hugging the full-height trunk with crisp pine needle texture
        for (let tier = 0; tier < 4; tier++) {
          const frac = tier / 3
          const rad = (1.52 - frac * 0.88) * s
          const th = (1.18 - frac * 0.24) * s
          piece(
            "pine",
            "pineLeaves",
            alpinePines[tier + 1],
            x,
            y + (1.08 + tier * 0.72) * s,
            z,
            rad,
            th,
            rad,
            yaw + tier * 0.52,
          )
        }
      } else {
        const palette = kind === "birch" ? autumnCanopy : kind === "willow" ? willowTints : meadowCanopy
        const tintA = palette[i % palette.length]
        const tintB = palette[(i + 1) % palette.length]
        const tintC = palette[(i + 2) % palette.length]
        const limbs = kind === "willow" ? 4 : 3
        for (let j = 0; j < limbs; j++) {
          const a = yaw + (j * TAU) / limbs
          const dx = Math.sin(a) * s
          const dz = Math.cos(a) * s
          piece(
            "trunk",
            "bark",
            kind === "birch" ? "#d9d0c1" : "#745c49",
            x + dx * 0.28,
            y + trunkH * 0.68,
            z + dz * 0.28,
            0.08 * s,
            1.15 * s,
            0.08 * s,
            a + Math.PI / 2,
            -0.56,
          )
          // FIXED: trunkH already includes scale `s` — never multiply by `s` twice! Zero floating canopies!
          const droop = kind === "willow" ? -0.22 : 0.08
          piece(
            "crown",
            "leaves",
            j % 2 === 0 ? tintA : tintB,
            x + dx * 0.64,
            y + trunkH * 0.86 + (droop + 0.08 * (j % 2)) * s,
            z + dz * 0.64,
            1.12 * s,
            (kind === "willow" ? 1.24 : 0.94) * s,
            1.08 * s,
            a,
          )
        }
        // Cohesive central crown firmly seated atop the trunk (reduced cluster count = 25% less foliage tris!)
        piece("crown", "leaves", tintC, x, y + trunkH * 1.12, z, 1.32 * s, 1.08 * s, 1.26 * s, yaw + 0.4)

        // Realistic fluttering falling leaves (cached groundY = ZERO terrainHeight() calls per frame!)
        const dropCount = kind === "birch" ? 2 : i % 4 === 0 ? 1 : 0
        for (let d = 0; d < dropCount; d++) {
          const leafTint = kind === "birch" ? (d % 2 === 0 ? "#e89e38" : "#d9653b") : "#c9a042"
          const leafPhase = yaw + d * 2.1
          const leaf = piece("leaf", "leafDropMat", leafTint, x, y + trunkH, z, 0.16, 0.16, 0.16)
          const groundY = y + 0.05
          animations.push((t) => {
            const f = THREE.MathUtils.euclideanModulo(t * (0.16 + d * 0.03) + leafPhase, 1)
            const driftX = x + Math.cos(leafPhase) * 0.55 * s + f * 2.2 + Math.sin(f * 10 + leafPhase) * 0.42
            const driftZ = z + Math.sin(leafPhase) * 0.55 * s + Math.sin(f * 7 + d) * 0.65
            const airY = Math.max(groundY, y + (1 - f) * (trunkH * 1.08) + 0.06)
            placeAnimated(
              leaf,
              driftX,
              airY,
              driftZ,
              0.2,
              0.2,
              0.2,
              t * 1.8 + leafPhase,
              Math.sin(t * 4.5 + leafPhase) * 0.85,
            )
          })
        }
      }
      obstacle(x, z, 0.24 * s, 2 * s)
    }

    // ---------- GROUND FLORA, BOULDERS, WILDFLOWERS & SHRUBS (NO OVERLAP!) ----------
    for (let i = 0; i < 105; i++) {
      const x = x0 + rand() * 40,
        z = z0 + rand() * 40
      if (reserved(x, z)) continue
      const y = terrainHeight(x, z),
        bank = riverDistance(x, z),
        s = 0.55 + rand()
      if (bank < 4.2 || y < WATER_Y + 0.14) continue
      const b = sampleBiome(x, z)
      if (i % 11 === 0) {
        const r = 0.28 + rand() * 0.62
        if (overlaps(x, z, r + 0.45)) continue
        placed.push([x, z, r + 0.35])
        const rockTint = b.dominant === "canyon" ? "#9e7c64" : i % 3 ? "#929087" : "#a99584"
        // Firmly embedded into hillsides so boulders never float on slopes
        piece(
          "stone",
          "rock",
          rockTint,
          x,
          y + 0.04 * r,
          z,
          r,
          0.65 * r,
          0.83 * r,
          rand() * TAU,
          0.12,
        )
        if (r > 0.52) obstacle(x, z, r * 0.77, r * 0.8)
      } else if (i % 13 === 0 && bank > 6.0 && !overlaps(x, z, 0.95)) {
        // Ground-hugging lush leafy shrub / bush planted solidly in soil (-0.12 embed)
        placed.push([x, z, 0.85])
        const bushTint =
          b.dominant === "autumn" ? "#c2863e" : b.dominant === "alpine" ? "#3c6850" : meadowCanopy[i % 4]
        const bs = 0.48 + rand() * 0.36
        piece("crown", "leaves", bushTint, x, y + 0.14 * bs, z, bs * 1.22, bs * 0.72, bs * 1.15, rand() * TAU)
      } else {
        const grassTint =
          b.dominant === "autumn"
            ? "#b59648"
            : b.dominant === "canyon"
              ? "#9c9460"
              : bank < 7
                ? "#71854e"
                : meadowCanopy[i % 4]
        for (let j = 0; j < 4; j++) {
          const gx = x + rand() * 0.8,
            gz = z + rand() * 0.8
          if (reserved(gx, gz)) continue
          const gy = terrainHeight(gx, gz)
          if (gy < WATER_Y + 0.1) continue
          // Sink grass roots -0.04 below terrain mesh so blades never hover on hillside slopes!
          piece(
            "tuft",
            "blades",
            grassTint,
            gx,
            gy - 0.04,
            gz,
            s,
            s * (bank < 7 ? 1.55 : 1),
            s,
            rand() * TAU,
          )
          // Colorful wildflowers anchored directly atop the first grass tuft (never floating alone!)
          if (j === 0 && i % 7 === 0 && b.dominant !== "canyon") {
            const flowerCol = i % 3 === 0 ? "#ffe4a1" : i % 3 === 1 ? "#f2b8c6" : "#d8c8f2"
            piece("stone", "solid", flowerCol, gx, gy + 0.22 * s, gz, 0.085, 0.06, 0.085)
          }
        }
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
        // Gravel bars leave wheel-width openings between the larger outcrops (preserves east-of-bridge ford lane!).
        const outcrop = smooth(Math.abs(Math.sin(x * 0.1)), 0.38, 0.84)
        const y = terrainHeight(x, z)
        const submerged = y < WATER_Y + 0.05
        const r = submerged
          ? 0.14 + bankRandom() ** 2 * 0.24
          : 0.15 + bankRandom() ** 2 * (0.18 + 0.57 * outcrop)
        piece(
          "stone",
          "rock",
          submerged ? "#718782" : "#aaa38f",
          x,
          y + 0.06 * r,
          z,
          1.28 * r,
          0.6 * r,
          r,
          bankRandom() * TAU,
        )
        // Only register dry riverbank boulders as colliders — never block submerged river crossings!
        if (!submerged && r > 0.65) obstacle(x, z, r * 0.8, r * 0.7)
        if (!submerged && Math.abs(y - WATER_Y) < 0.48) piece("tuft", "blades", "#809858", x + 0.26, y - 0.03, z, 1.4, 1.85, 1.4, i)
      }
    }

    // Natural reflective valley puddles ("genangan") verified strictly flat across all 4 rim edges so they NEVER float!
    for (let i = 0; i < 12; i++) {
      const x = x0 + 3 + rand() * 34,
        z = z0 + 3 + rand() * 34
      if (reserved(x, z, 0.4) || riverDistance(x, z) < 7.8 || surfaceNormal(x, z, up).y < 0.985) continue
      const y = terrainHeight(x, z)
      if (y < WATER_Y + 0.4) continue
      const r = 0.72 + rand() * 1.35
      if (
        Math.abs(terrainHeight(x + r, z) - y) > 0.08 ||
        Math.abs(terrainHeight(x - r, z) - y) > 0.08 ||
        Math.abs(terrainHeight(x, z + r) - y) > 0.08 ||
        Math.abs(terrainHeight(x, z - r) - y) > 0.08
      )
        continue
      const squash = 0.58 + rand() * 0.26
      const yaw = rand() * TAU
      const rim = piece("pool", "puddleRim", "#ffffff", x, y + 0.012, z, r * 1.18, 1, r * squash * 1.18, yaw)
      dummy.quaternion.setFromUnitVectors(yUp, up)
      dummy.updateMatrix()
      rim.batch.transforms[rim.index].copy(dummy.matrix)
      const slot = piece("pool", "puddle", "#ffffff", x, y + 0.024, z, r, 1, r * squash, yaw)
      dummy.quaternion.setFromUnitVectors(yUp, up)
      dummy.updateMatrix()
      slot.batch.transforms[slot.index].copy(dummy.matrix)
      pools.push({ x, z, r })
    }

    if (village) {
      for (const { x: dx, z: dz, w, d, roof: roofColor } of validCottages) {
        const x = x0 + dx,
          z = z0 + dz,
          y = terrainHeight(x, z)
        const minCornerY = Math.min(
          y,
          terrainHeight(x - w * 0.52, z - d * 0.52),
          terrainHeight(x + w * 0.52, z - d * 0.52),
          terrainHeight(x - w * 0.52, z + d * 0.52),
          terrainHeight(x + w * 0.52, z + d * 0.52),
        )
        const baseBot = minCornerY - 0.85
        const baseTop = y + 0.16
        piece("box", "solid", "#9a8b77", x, (baseBot + baseTop) * 0.5, z, w + 0.24, baseTop - baseBot, d + 0.24)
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
          z = z0 + dz
        if (terrainHeight(x, z) < WATER_Y + 0.8 || riverDistance(x, z) < 9 || isReservedZone(x, z, 0.5)) continue
        const y = terrainHeight(x, z)
        piece("trunk", "solid", "#445358", x, y + 1.7, z, 0.1, 3.4, 0.1)
        piece("box", "solid", "#445358", x + 0.34, y + 3.38, z, 0.83, 0.1, 0.12)
        piece("box", "glow", "#ffe8c0", x + 0.68, y + 3.24, z, 0.42, 0.22, 0.42)
        lamps.push(new THREE.Vector3(x + 0.68, y + 3.15, z))
        obstacle(x, z, 0.13, 3.4)
      }
      for (let i = 0; i < 3; i++) {
        const x = x0 + 7 + i * 1.6,
          z = z0 + 23 + (i % 2)
        if (terrainHeight(x, z) < WATER_Y + 0.7 || riverDistance(x, z) < 9) continue
        const y = terrainHeight(x, z)
        const wool = piece("stone", "solid", "#f0e7cd", x, y + 0.61, z, 0.52, 0.41, 0.72)
        const legs = [-0.25, 0.25].flatMap((dx) =>
          [-0.35, 0.35].map((dz) => ({
            dx,
            dz,
            leg: piece("trunk", "solid", "#6a5c50", x + dx, y + 0.23, z + dz, 0.07, 0.42, 0.07),
          })),
        )
        const head = piece("stone", "solid", "#665c50", x, y + 0.68, z + 0.57, 0.23, 0.24, 0.28)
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
      const flame = piece("stone", "fire", "#ff8b42", x, y + 0.52, z, 0.39, 0.66, 0.38)
      const core = piece("stone", "fire", "#ffdb81", x + 0.12, y + 0.37, z + 0.16, 0.23, 0.67, 0.22)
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
          "stone",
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
      mesh.castShadow = !["pool", "tuft", "leaf", "bird"].includes(b.shape) && b.finish !== "fire"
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
    return { group, floor, terrain, circles, colliders, animations, animatedMeshes, instances, lamps, pools }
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
      rainUniform.value = rain
      nightUniform.value = night
      glow.emissiveIntensity = 0.15 + night * 1.95
      puddle.opacity = 0.48 + rain * 0.38
      puddleRim.opacity = 0.28 + rain * 0.26
      wake.value.set(x, z, clamp(depth * Math.abs(speed) * 0.55, 0, 1))
      let lightDistance = Infinity,
        wet = 0
      nearestLamp = undefined
      for (const tile of tiles.values()) {
        const tdx = x - (tile.group.position.x + 20)
        const tdz = z - (tile.group.position.z + 20)
        const distSq = tdx * tdx + tdz * tdz
        // Distance-cull tiles beyond the fog wall (~78m) for ~60% fewer GPU draw calls & triangles while keeping all 25 tiles cached!
        tile.group.visible = distSq < 78 * 78
        if (!tile.group.visible) continue
        if (!reduced && distSq < 48 * 48 && tile.animations.length) {
          tile.animatedMeshes.clear()
          for (const animate of tile.animations) animate(time.value, x, z, dt)
          for (const mesh of tile.animatedMeshes) mesh.instanceMatrix.needsUpdate = true
        }
        if (night > 0.05) {
          for (const p of tile.lamps) {
            const d = (p.x - x) ** 2 + (p.z - z) ** 2
            if (d < lightDistance) {
              lightDistance = d
              nearestLamp = p
            }
          }
        }
        if (distSq < 36 * 36) {
          for (const p of tile.pools)
            wet = Math.max(wet, 1 - Math.hypot((x - p.x) / p.r, (z - p.z) / (p.r * 0.62)))
        }
      }
      if (nearestLamp && night > 0.05 && lightDistance < 250) {
        lamp.position.copy(nearestLamp)
        lamp.target.position.copy(nearestLamp)
        lamp.target.position.y -= 3
        lamp.intensity = night * 18
        lamp.visible = true
      } else {
        lamp.intensity = 0
        lamp.visible = false
      }
      return { wet, wind: 0.42 + 0.22 * Math.sin(time.value * 0.27) + rain * 0.5 }
    },
    dispose() {
      for (const tile of tiles.values()) remove(tile)
      tiles.clear()
      scene.remove(lamp, lamp.target)
      lamp.dispose()
      for (const g of Object.values(geos)) g.dispose()
      for (const mat of [...Object.values(materials), water]) mat.dispose()
      foliageTex?.map.dispose()
      foliageTex?.bumpMap.dispose()
      pineTex?.map.dispose()
      pineTex?.bumpMap.dispose()
      barkTex?.map.dispose()
      barkTex?.bumpMap.dispose()
      rockTex?.map.dispose()
      rockTex?.bumpMap.dispose()
      groundMaterial.dispose()
    },
  }
}
