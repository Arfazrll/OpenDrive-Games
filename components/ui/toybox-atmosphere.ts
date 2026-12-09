import * as THREE from "three"

export type Weather = "Clear" | "Rain" | "Snow"
const PHASE_SECONDS = 32
const phases = [
  { name: "Morning", sky: "#f4b49b", sun: "#ffd6a8", ambient: "#c4b1ff", power: 2.7, fill: 1.25, dir: [-0.6, 0.9, 0.7], lamps: 0.08 },
  { name: "Daytime", sky: "#a9d9e9", sun: "#fff4d7", ambient: "#e0f1ff", power: 3.0, fill: 1.6, dir: [-0.1, 1.6, 0.25], lamps: 0 },
  { name: "Evening", sky: "#eaa68e", sun: "#ffaf76", ambient: "#b5a6d6", power: 2.1, fill: 1.05, dir: [0.85, 0.6, -0.2], lamps: 0.48 },
  { name: "Night", sky: "#232d50", sun: "#acbcff", ambient: "#8f9ad8", power: 0.67, fill: 0.64, dir: [0.25, 1, -0.6], lamps: 1 },
].map(p => ({ ...p, sky: new THREE.Color(p.sky), sun: new THREE.Color(p.sun),
  ambient: new THREE.Color(p.ambient), dir: new THREE.Vector3(...p.dir).normalize() }))

export function createClimate(random = Math.random) {
  const duration = () => 20 + random() * 25
  const remaining: Weather[] = ["Rain", "Snow"]
  const state = {
    seconds: 0, weather: "Clear" as Weather, remaining: duration(), rain: 0, snow: 0,
    get phase() { return phases[Math.floor(this.seconds / PHASE_SECONDS)].name },
    get grip() { return 1 - this.rain * 0.26 - this.snow * 0.49 },
    advance(dt: number) {
      this.seconds = (this.seconds + dt) % (PHASE_SECONDS * phases.length)
      while (dt > 0) {
        const step = Math.min(dt, this.remaining)
        const blend = 1 - Math.exp(-step / 2.2)
        this.rain += (Number(this.weather === "Rain") - this.rain) * blend
        this.snow += (Number(this.weather === "Snow") - this.snow) * blend
        dt -= step
        this.remaining -= step
        if (this.remaining > 0) break
        if (!remaining.length) remaining.push("Clear", "Rain", "Snow")
        const choices = remaining.filter(w => w !== this.weather)
        this.weather = choices[Math.floor(random() * choices.length)]
        remaining.splice(remaining.indexOf(this.weather), 1)
        this.remaining = duration()
      }
    },
  }
  return state
}

/** A recycling volume of world-space drops and flakes follows the playable area. */
function precipitation(scene: THREE.Scene, count: number, snow: boolean, random: () => number) {
  const positions = new Float32Array(count * (snow ? 3 : 6))
  const seeds = Float32Array.from({ length: count * 3 }, random)
  const geometry = new THREE.BufferGeometry()
  const attribute = new THREE.BufferAttribute(positions, 3).setUsage(THREE.DynamicDrawUsage)
  geometry.setAttribute("position", attribute)
  const material = snow
    ? new THREE.PointsMaterial({ color: "#fff7ef", size: 0.095, transparent: true, depthWrite: false })
    : new THREE.LineBasicMaterial({ color: "#c1e4ff", transparent: true, depthWrite: false })
  if (snow) material.onBeforeCompile = shader => {
    shader.fragmentShader = shader.fragmentShader.replace("#include <alphatest_fragment>",
      "diffuseColor.a *= 1.0 - smoothstep(0.27, 0.5, length(gl_PointCoord - 0.5));")
  }
  const particles = snow ? new THREE.Points(geometry, material) : new THREE.LineSegments(geometry, material)
  particles.frustumCulled = false
  particles.visible = false
  scene.add(particles)
  return (time: number, opacity: number, x: number, y: number, z: number) => {
    particles.visible = opacity > 0.015
    if (!particles.visible) return
    material.opacity = opacity * (snow ? 0.94 : 0.64)
    const mod = THREE.MathUtils.euclideanModulo
    for (let i = 0; i < count; i++) {
      const j = i * 3, phase = seeds[j + 1] * 6.28
      const drift = snow ? 0.7 * time + Math.sin(time + phase) * 0.6 : 2.1 * time
      const px = x + mod(seeds[j] * 40 + drift - x, 40) - 20
      const pz = z + mod(seeds[j + 2] * 40 + (snow ? 0.4 * Math.cos(time + phase) : 0) - z, 40) - 20
      const py = y - 4 + mod(seeds[j + 1] * 20 - time * (snow ? 1.35 : 14) - y, 20)
      const k = snow ? j : j * 2
      positions[k] = px; positions[k + 1] = py; positions[k + 2] = pz
      if (!snow) { positions[k + 3] = px - 0.09; positions[k + 4] = py + 0.66; positions[k + 5] = pz }
    }
    attribute.needsUpdate = true
  }
}

type Lighting = {
  sun: THREE.DirectionalLight
  hemisphere: THREE.HemisphereLight
  sunDirection: THREE.Vector3
  lanterns: THREE.PointLight[]
  car: THREE.Group
  pavers: THREE.MeshStandardMaterial
  asphalt: THREE.MeshStandardMaterial
  grass: THREE.MeshStandardMaterial
}

export function createAtmosphere(scene: THREE.Scene, lights: Lighting, random: () => number) {
  const rain = precipitation(scene, 690, false, random)
  const snow = precipitation(scene, 820, true, random)
  const headlights = new THREE.SpotLight("#ffe5b3", 0, 15, 0.49, 0.65, 1.35)
  headlights.position.set(0, 0.59, 0.85)
  headlights.target.position.set(0, 0.03, 7)
  lights.car.add(headlights, headlights.target)
  const overcast = new THREE.Color("#8091a4"), pale = new THREE.Color("#dce5ef")
  const chalk = new THREE.Color("#eee7df"), clearPavers = lights.pavers.color.clone(), clearRoad = lights.asphalt.color.clone()
  const snowCover = { value: 0 }
  lights.grass.onBeforeCompile = shader => {
    shader.uniforms.uSnowCover = snowCover
    shader.fragmentShader = "uniform float uSnowCover;\n" + shader.fragmentShader.replace("#include <color_fragment>",
      "#include <color_fragment>\n diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.80, 0.85, 0.9), uSnowCover);")
  }
  let time = 0
  return (state: ReturnType<typeof createClimate>, dt: number, reduced: boolean, cameraDistance: number) => {
    time += dt
    const clock = state.seconds / PHASE_SECONDS
    const phase = Math.floor(clock), blend = THREE.MathUtils.smoothstep(clock % 1, 0.55, 1)
    const a = phases[phase], b = phases[(phase + 1) % phases.length]
    const { sun, hemisphere, sunDirection, lanterns, pavers, asphalt, car } = lights
    const clouds = state.rain * 0.68 + state.snow * 0.52
    const lamps = THREE.MathUtils.lerp(a.lamps, b.lamps, blend)
    const sky = scene.background as THREE.Color, fog = scene.fog as THREE.Fog
    sky.copy(a.sky).lerp(b.sky, blend).lerp(overcast, clouds * (1 - 0.55 * lamps))
    fog.color.copy(sky)
    fog.near = cameraDistance * (1.2 - clouds * 0.35)
    fog.far = cameraDistance * (3.4 - clouds * 1.3) + 22
    sunDirection.copy(a.dir).lerp(b.dir, blend).normalize()
    sun.color.copy(a.sun).lerp(b.sun, blend).lerp(pale, clouds)
    sun.intensity = THREE.MathUtils.lerp(a.power, b.power, blend) * (1 - 0.57 * clouds)
    hemisphere.color.copy(a.ambient).lerp(b.ambient, blend).lerp(pale, clouds * 0.65)
    hemisphere.intensity = THREE.MathUtils.lerp(a.fill, b.fill, blend)
    for (const light of lanterns) light.intensity = 3 + 19 * lamps + 4 * clouds
    headlights.intensity = 27 * lamps + 10 * clouds
    pavers.color.copy(clearPavers).multiplyScalar(1 - state.rain * 0.29).lerp(chalk, state.snow * 0.7)
    asphalt.color.copy(clearRoad).multiplyScalar(1 - state.rain * 0.36).lerp(chalk, state.snow * 0.57)
    pavers.roughness = 0.95 - 0.57 * state.rain
    asphalt.roughness = 0.91 - 0.64 * state.rain
    snowCover.value = state.snow * 0.85
    rain(time, reduced ? 0 : state.rain, car.position.x, car.position.y, car.position.z)
    snow(time, reduced ? 0 : state.snow, car.position.x, car.position.y, car.position.z)
    return Math.min(1, lamps + 0.2 * clouds)
  }
}
