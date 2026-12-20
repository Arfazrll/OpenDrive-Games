import * as THREE from "three"

export type Weather = "Clear" | "Rain" | "Snow" | "Fog" | "Storm"
export type DayPhase = "Morning" | "Daytime" | "Evening" | "Night"
export const DAY_PHASES: readonly DayPhase[] = ["Morning", "Daytime", "Evening", "Night"]
export const WEATHER_MODES: readonly Weather[] = ["Clear", "Rain", "Snow", "Fog", "Storm"]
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
    seconds: 0,
    weather: "Clear" as Weather,
    remaining: duration(),
    rain: 0,
    snow: 0,
    fog: 0,
    storm: 0,
    autoWeather: true,
    timeScale: 1,
    get phase() { return phases[Math.floor(this.seconds / PHASE_SECONDS)].name as DayPhase },
    get grip() { return Math.max(0.45, 1 - this.rain * 0.26 - this.snow * 0.49 - this.storm * 0.08) },
    setPhase(index: number) {
      const i = ((Math.floor(index) % phases.length) + phases.length) % phases.length
      this.seconds = i * PHASE_SECONDS + 1
    },
    setWeather(next: Weather, lockAuto = true) {
      this.weather = next
      this.remaining = duration()
      if (lockAuto) this.autoWeather = false
    },
    advance(dt: number) {
      this.seconds = (this.seconds + dt * this.timeScale) % (PHASE_SECONDS * phases.length)
      while (dt > 0) {
        const step = this.autoWeather ? Math.min(dt, this.remaining) : dt
        const blend = 1 - Math.exp(-step / 2.2)
        const targetRain = Number(this.weather === "Rain" || this.weather === "Storm")
        const targetSnow = Number(this.weather === "Snow")
        const targetFog = Number(this.weather === "Fog")
        const targetStorm = Number(this.weather === "Storm")
        this.rain += (targetRain - this.rain) * blend
        this.snow += (targetSnow - this.snow) * blend
        this.fog += (targetFog - this.fog) * blend
        this.storm += (targetStorm - this.storm) * blend
        dt -= step
        if (!this.autoWeather) break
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
  cobble?: THREE.MeshStandardMaterial
  grass: THREE.MeshStandardMaterial
}

/** A wrapping field of cloud banks. Each bank shares one moving center across its billows. */
function createClouds(scene: THREE.Scene, lights: Lighting, random: () => number) {
  const rows = 8, span = 320, billows = 8
  const geometry = new THREE.InstancedBufferGeometry()
  const sphere = new THREE.SphereGeometry(1, 12, 8)
  geometry.setIndex(sphere.index)
  geometry.setAttribute("position", sphere.attributes.position)
  const centers = new THREE.InstancedBufferAttribute(new Float32Array(rows * rows * 4), 4, false, billows)
  geometry.setAttribute("centerSize", centers.setUsage(THREE.DynamicDrawUsage))
  const shapes: number[] = []
  const banks = Array.from({ length: rows * rows }, (_, i) => {
    const x = (i % rows + random() * 0.8) * span / rows
    const z = (Math.floor(i / rows) + random() * 0.8) * span / rows
    const angle = random() * Math.PI
    const c = Math.cos(angle), s = Math.sin(angle)
    shapes.push(0, 0.42, 0, 1.05) // crown
    for (let j = 0; j < billows - 1; j++) {
      const a = (j + random() * 0.4) * Math.PI * 2 / (billows - 1)
      const dx = Math.cos(a) * 1.38, dz = Math.sin(a) * 0.78
      const r = 0.45 + random() * 0.55
      shapes.push(c * dx - s * dz, r * 0.72 - 0.53, s * dx + c * dz, r)
    }
    return { x, z, height: 16 + random() * 13, size: 5 + random() * 6, density: random() }
  })
  geometry.setAttribute("billow", new THREE.InstancedBufferAttribute(new Float32Array(shapes), 4))

  const top = new THREE.Color(), base = new THREE.Color()
  const uniforms = {
    sky: { value: scene.background }, sunDir: { value: lights.sunDirection },
    highlight: { value: top }, shade: { value: base }, thickness: { value: 1 },
  }
  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: `
      attribute vec4 centerSize, billow;
      uniform vec3 sky, sunDir, highlight, shade;
      uniform float thickness;
      varying vec3 vColor;
      void main() {
        vec3 local = billow.xyz + position * billow.w;
        // Broaden low storm clouds without letting their bases cross the horizon.
        float height = min(centerSize.w * thickness, centerSize.y * 0.62);
        vec3 p = centerSize.xyz + local * vec3(centerSize.w, height, centerSize.w);
        float light = clamp(0.49 + local.y * 0.32 + dot(position, sunDir) * 0.32, 0.0, 1.0);
        float haze = smoothstep(65.0, 160.0, length(centerSize.xz));
        vColor = mix(mix(shade, highlight, light), sky, haze);
        // Keep the sky behind terrain at any camera zoom, preserving depth between billows.
        vec3 view = mat3(viewMatrix) * p;
        gl_Position = projectionMatrix * vec4(view, 1.0);
        gl_Position.z = gl_Position.w * (0.999 + length(p) * 0.000004);
      }`,
    fragmentShader: `
      varying vec3 vColor;
      void main() {
        gl_FragColor = vec4(vColor, 1.0);
        #include <colorspace_fragment>
      }`,
    transparent: true,
  })
  const mesh = new THREE.Mesh(geometry, material)
  mesh.name = "Clouds"
  mesh.frustumCulled = false
  mesh.renderOrder = -1 // after stars, before rain and snow
  // Skip all billows when even the top of the overhead view points at the ground.
  const topRay = new THREE.Vector3()
  mesh.onBeforeRender = (_, __, camera) => {
    topRay.set(0, 1, 0).applyMatrix4(camera.projectionMatrixInverse).transformDirection(camera.matrixWorld)
    geometry.instanceCount = topRay.y > 0 ? banks.length * billows : 0
  }
  scene.add(mesh)

  const white = new THREE.Color("#fffdf4"), silver = new THREE.Color("#c5c6de")
  const rainTop = new THREE.Color("#a1afc6"), rainBase = new THREE.Color("#4e5c79")
  const stormTop = new THREE.Color("#7887ac"), stormBase = new THREE.Color("#273250")
  const mist = new THREE.Color("#e1e9ed"), moonlight = new THREE.Color("#7182b5")
  let wind = 0
  return (state: ReturnType<typeof createClimate>, dt: number, night: number, lightning: number) => {
    const { rain, snow, fog, storm } = state
    const { sun, car, sunDirection } = lights
    const cover = rain * 0.8 + snow * 0.7 + fog * 0.6 + storm * 0.2
    wind += dt * (0.85 + rain * 1.4 + storm * 2.6 - snow * 0.35 - fog * 0.62)
    uniforms.thickness.value = 0.74 - snow * 0.27 - fog * 0.55 + storm * 0.17
    const sky = scene.background as THREE.Color
    top.copy(white).lerp(sun.color, 0.26).lerp(moonlight, night ** 2).lerp(rainTop, rain).lerp(stormTop, storm)
    base.copy(silver).lerp(sky, 0.22).lerp(mist, snow * 0.5).lerp(rainBase, rain).lerp(stormBase, storm)
    top.multiplyScalar(1 - night * rain * 0.68).lerp(mist, fog).lerp(sky, fog * 0.32).lerp(white, lightning)
    base.multiplyScalar(1 - night * 0.9).lerp(sky, night * 0.34 + fog * 0.55).lerp(mist, fog * 0.44).lerp(silver, lightning)

    // Scale down parallax so the sky moves more slowly than nearby scenery.
    const wrap = THREE.MathUtils.euclideanModulo
    let shadow = 0
    for (let i = 0; i < banks.length; i++) {
      const b = banks[i]
      const x = wrap(b.x + wind - car.position.x * 0.32, span) - span / 2
      const z = wrap(b.z + wind * 0.28 - car.position.z * 0.32, span) - span / 2
      const y = b.height * (1 - cover * 0.14 - fog * 0.32)
      const size = b.size * (0.4 + b.density * 0.51 + cover * 0.94)
      const fade = 1 - THREE.MathUtils.smoothstep(x * x + z * z, 140 ** 2, (span / 2) ** 2)
      centers.setXYZW(i, x, y, z, size * fade)
      // Soften the direct light as a bank crosses the sun over the driving area.
      const dx = x - y * sunDirection.x / sunDirection.y
      const dz = z - y * sunDirection.z / sunDirection.y
      shadow = Math.max(shadow, 1 - THREE.MathUtils.smoothstep(dx * dx + dz * dz, 0, 6 * size * size))
    }
    centers.needsUpdate = true
    sun.intensity *= 1 - 0.23 * shadow * (1 - cover) * (1 - night)
  }
}

export function createAtmosphere(scene: THREE.Scene, lights: Lighting, random: () => number, onThunder?: () => void) {
  const rain = precipitation(scene, 460, false, random)
  const snow = precipitation(scene, 520, true, random)
  // Soft pastel twilight starfield visible during night
  const starCount = 240
  const starPos = new Float32Array(starCount * 3)
  for (let i = 0; i < starCount; i++) {
    const theta = random() * Math.PI * 2
    const phi = 0.25 + random() * 1.15
    const r = 135
    starPos[i * 3] = Math.cos(theta) * Math.cos(phi) * r
    starPos[i * 3 + 1] = Math.sin(phi) * r
    starPos[i * 3 + 2] = Math.sin(theta) * Math.cos(phi) * r
  }
  const starGeo = new THREE.BufferGeometry()
  starGeo.setAttribute("position", new THREE.BufferAttribute(starPos, 3))
  const starMat = new THREE.PointsMaterial({ color: "#fff7df", size: 0.75, transparent: true, opacity: 0, depthWrite: false, fog: false })
  const stars = new THREE.Points(starGeo, starMat)
  stars.frustumCulled = false
  stars.renderOrder = -2
  scene.add(stars)
  const updateClouds = createClouds(scene, lights, random)

  const headlights = new THREE.SpotLight("#ffe5b3", 0, 15, 0.49, 0.65, 1.35)
  headlights.position.set(0, 0.59, 0.85)
  headlights.target.position.set(0, 0.03, 7)
  lights.car.add(headlights, headlights.target)
  const overcast = new THREE.Color("#8091a4"), pale = new THREE.Color("#dce5ef"), fogMist = new THREE.Color("#cfdbe0"), stormSky = new THREE.Color("#3b4963")
  const chalk = new THREE.Color("#eee7df"), clearPavers = lights.pavers.color.clone(), clearRoad = lights.asphalt.color.clone()
  const clearCobble = lights.cobble?.color.clone()
  const snowCover = { value: 0 }
  const rainWet = { value: 0 }
  // Unified 4K terrain shader: world-space slope-aware granite cliff strata, micro-dappled meadow depth, wet rain darkening & sparkling snow!
  lights.grass.onBeforeCompile = (shader) => {
    shader.uniforms.uSnowCover = snowCover
    shader.uniforms.uRainWet = rainWet
    shader.vertexShader =
      "varying vec3 vTerrWorld; varying vec3 vTerrNorm;\n" +
      shader.vertexShader.replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
       vTerrWorld = (modelMatrix * vec4(position, 1.0)).xyz;
       vTerrNorm = normalize(mat3(modelMatrix) * normal);`,
      )
    shader.fragmentShader =
      "uniform float uSnowCover; uniform float uRainWet; varying vec3 vTerrWorld; varying vec3 vTerrNorm;\n" +
      shader.fragmentShader.replace(
        "#include <color_fragment>",
        `#include <color_fragment>
       // World-space stratified alpine cliff rock on steep slopes (eliminates UV stretch on canyon & mountain walls!)
       float slope = 1.0 - clamp(vTerrNorm.y, 0.0, 1.0);
       float cliffMask = smoothstep(0.11, 0.34, slope);
       float strata = 0.5 + 0.32 * sin(vTerrWorld.y * 2.6 + sin(vTerrWorld.x * 0.35 + vTerrWorld.z * 0.35) * 1.4)
                    + 0.18 * cos((vTerrWorld.x - vTerrWorld.z) * 1.15);
       vec3 cliffCol = mix(vec3(0.42, 0.41, 0.45), vec3(0.62, 0.59, 0.55), strata);
       diffuseColor.rgb = mix(diffuseColor.rgb, cliffCol, cliffMask * 0.85);
       // Subtle high-frequency meadow botanical micro-contrast for crisp 4K-like depth
       float micro = 0.96 + 0.04 * sin(vTerrWorld.x * 3.8 + sin(vTerrWorld.z * 3.1)) * cos(vTerrWorld.z * 4.2);
       diffuseColor.rgb *= micro * (1.0 - uRainWet * 0.22);
       // Alpine summit frost + weather snow cover with fine sunlit sparkle
       float summitFrost = smoothstep(11.5, 16.5, vTerrWorld.y) * (1.0 - cliffMask * 0.55);
       float snowAmt = clamp(max(uSnowCover, summitFrost * 0.85), 0.0, 0.92);
       float glint = smoothstep(0.92, 1.0, sin(vTerrWorld.x * 19.0) * cos(vTerrWorld.z * 21.0 + vTerrWorld.y * 13.0)) * snowAmt;
       diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.84, 0.88, 0.93), snowAmt) + vec3(0.14) * glint;`,
      )
  }
  let time = 0, lightning = 0, nextBolt = 6, thunderDelay = 0
  return (state: ReturnType<typeof createClimate>, dt: number, reduced: boolean, cameraDistance: number, highBeams = false) => {
    time += dt
    const clock = state.seconds / PHASE_SECONDS
    const phase = Math.floor(clock), blend = THREE.MathUtils.smoothstep(clock % 1, 0.55, 1)
    const a = phases[phase], b = phases[(phase + 1) % phases.length]
    const { sun, hemisphere, sunDirection, lanterns, pavers, asphalt, car } = lights
    const clouds = Math.min(1, state.rain * 0.68 + state.snow * 0.52 + state.fog * 0.45 + state.storm * 0.35)
    const lamps = THREE.MathUtils.lerp(a.lamps, b.lamps, blend)
    // Storm lightning & speed-of-sound delayed thunder
    if (state.storm > 0.35 && !reduced && dt > 0) {
      nextBolt -= dt
      if (nextBolt <= 0) {
        lightning = 1
        nextBolt = 5 + random() * 7
        thunderDelay = 0.65 + random() * 1.4
      }
      if (thunderDelay > 0) {
        thunderDelay -= dt
        if (thunderDelay <= 0) onThunder?.()
      }
    }
    lightning *= Math.exp(-dt * 7.5)

    const sky = scene.background as THREE.Color, fog = scene.fog as THREE.Fog
    sky.copy(a.sky).lerp(b.sky, blend).lerp(overcast, clouds * (1 - 0.55 * lamps))
      .lerp(fogMist, state.fog * 0.55)
      .lerp(stormSky, state.storm * 0.48)
    if (lightning > 0.05) sky.lerp(pale, lightning * 0.72)
    fog.color.copy(sky)
    fog.near = cameraDistance * (1.2 - clouds * 0.35 - state.fog * 0.62)
    fog.far = cameraDistance * (3.4 - clouds * 1.3 - state.fog * 1.45) + 22
    sunDirection.copy(a.dir).lerp(b.dir, blend).normalize()
    sun.color.copy(a.sun).lerp(b.sun, blend).lerp(pale, Math.min(1, clouds + lightning * 0.8))
    sun.intensity = THREE.MathUtils.lerp(a.power, b.power, blend) * (1 - 0.57 * clouds) + lightning * 2.6
    updateClouds(state, reduced ? 0 : dt, lamps, lightning)
    hemisphere.color.copy(a.ambient).lerp(b.ambient, blend).lerp(pale, clouds * 0.65)
    hemisphere.intensity = THREE.MathUtils.lerp(a.fill, b.fill, blend) + lightning * 0.9
    stars.position.set(car.position.x, 0, car.position.z)
    starMat.opacity = Math.max(0, (lamps - 0.35) * 1.35 * (1 - clouds * 0.85))
    stars.visible = starMat.opacity > 0.02

    const nearYard = Math.abs(car.position.x) < 38 && Math.abs(car.position.z) < 34
    const lanternPower = 3 + 19 * lamps + 4 * clouds
    for (const light of lanterns) {
      light.intensity = lanternPower
      light.visible = nearYard && lanternPower > 0.25
    }
    headlights.intensity = (27 * lamps + 10 * clouds) * (highBeams ? 1.85 : 1) + (highBeams ? 18 : 0)
    headlights.visible = headlights.intensity > 0.1
    headlights.distance = highBeams ? 28 : 15
    headlights.angle = highBeams ? 0.62 : 0.49
    pavers.color.copy(clearPavers).multiplyScalar(1 - state.rain * 0.29).lerp(chalk, state.snow * 0.7)
    asphalt.color.copy(clearRoad).multiplyScalar(1 - state.rain * 0.36).lerp(chalk, state.snow * 0.57)
    pavers.roughness = 0.95 - 0.57 * state.rain
    asphalt.roughness = 0.88 - 0.62 * state.rain
    if (lights.cobble && clearCobble) {
      lights.cobble.color.copy(clearCobble).multiplyScalar(1 - state.rain * 0.28).lerp(chalk, state.snow * 0.62)
      lights.cobble.roughness = 0.88 - 0.55 * state.rain
    }
    lights.grass.roughness = 0.92 - 0.32 * state.rain
    snowCover.value = state.snow * 0.85
    rainWet.value = Math.min(1, state.rain + state.storm * 0.35)
    rain(time, reduced ? 0 : Math.min(1, state.rain + state.storm * 0.35), car.position.x, car.position.y, car.position.z)
    snow(time, reduced ? 0 : state.snow, car.position.x, car.position.y, car.position.z)
    return Math.min(1, lamps + 0.2 * clouds + state.fog * 0.25)
  }
}
