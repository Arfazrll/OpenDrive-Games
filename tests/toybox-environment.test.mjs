import assert from "node:assert/strict"
import test from "node:test"
import * as THREE from "three"
import { createAtmosphere, createClimate } from "../components/ui/toybox-atmosphere.ts"
import { createLandscape, crossingWaypoints, driveHeight, nearestRoad, nearestRiver, roadTarget, terrainHeight, waterDepth, waterLevel } from "../components/ui/toybox-landscape.ts"

import { createCountryside, TILE_SIZE } from "../components/ui/toybox-countryside.ts"

test("the day wraps from night to morning independently of weather", () => {
  const climate = createClimate(() => 0.37)
  for (const phase of ["Morning", "Daytime", "Evening", "Night", "Morning"]) {
    assert.equal(climate.phase, phase)
    climate.advance(32)
  }
})

test("weather visits all three conditions, varies its duration and eases traction between them", () => {
  const sequence = [0.1, 0.82, 0.3, 0.45, 0.62, 0.7, 0.2]
  let n = 0
  const climate = createClimate(() => sequence[n++ % sequence.length])
  const visits = [], durations = new Set()
  for (let i = 0; i < 15; i++) {
    visits.push(climate.weather)
    durations.add(climate.remaining)
    assert.ok(climate.remaining >= 20 && climate.remaining <= 45)
    const duration = climate.remaining
    climate.advance(16)
    const expected = { Clear: 1, Rain: 0.74, Snow: 0.51 }[climate.weather]
    assert.ok(Math.abs(climate.grip - expected) < 0.002)
    climate.advance(duration - 16)
    assert.notEqual(climate.weather, visits[i])
    assert.ok(Math.abs(climate.grip - expected) < 0.002, "the surface must not snap when the weather changes")
  }
  assert.ok(durations.size > 1)
  for (let i = 0; i < visits.length; i += 3) assert.equal(new Set(visits.slice(i, i + 3)).size, 3)
})

test("clouds follow weather transitions, daylight and the reduced motion setting", () => {
  const scene = new THREE.Scene()
  scene.background = new THREE.Color()
  scene.fog = new THREE.Fog(0xffffff)
  const climate = createClimate(() => 0.5)
  climate.setPhase(1)
  climate.timeScale = 0
  const update = createAtmosphere(scene, {
    sun: new THREE.DirectionalLight(), sunDirection: new THREE.Vector3(),
    hemisphere: new THREE.HemisphereLight(), car: new THREE.Group(), lanterns: [],
    grass: new THREE.MeshStandardMaterial(), pavers: new THREE.MeshStandardMaterial(),
    asphalt: new THREE.MeshStandardMaterial(),
  }, () => 0.5)
  const clouds = scene.getObjectByName("Clouds")
  const centers = clouds.geometry.getAttribute("centerSize")
  const { shade, thickness } = clouds.material.uniforms
  const sample = (weather, seconds = 24) => {
    climate.setWeather(weather)
    climate.advance(seconds)
    update(climate, seconds, true, 18)
    // Pick a bank near the middle of the field, away from the horizon fade.
    const i = Math.floor(centers.count / 2 + Math.sqrt(centers.count) / 2)
    return { x: centers.getX(i), y: centers.getY(i), size: centers.getW(i), shade: shade.value.r, thickness: thickness.value }
  }
  const clear = sample("Clear"), transition = sample("Rain", 1), rain = sample("Rain")
  const storm = sample("Storm"), snow = sample("Snow"), fog = sample("Fog")
  assert.ok(clear.size > 0 && clear.size < transition.size && transition.size < rain.size)
  assert.ok(storm.size > rain.size && storm.shade < rain.shade && rain.shade < clear.shade)
  assert.ok(snow.shade > rain.shade && snow.size > clear.size)
  assert.ok(fog.y < clear.y && fog.thickness < snow.thickness)
  assert.equal(clear.x, fog.x, "wind should pause with reduced motion")
  climate.setPhase(3)
  const night = sample("Clear")
  assert.ok(night.shade < clear.shade)
  update(climate, 1, false, 18)
  assert.ok(sample("Clear", 0).x > night.x, "clouds drift when motion is enabled")
})

test("the river has dry crossings aligned with both bridges and a submerged bed elsewhere", () => {
  assert.equal(driveHeight(0, 0), 0)
  assert.ok(driveHeight(6, -40) > 3)
  assert.ok(waterDepth(0, -20) > 1.5)
  assert.ok(terrainHeight(0, -20) < waterLevel(0, -20))
  for (const x of [-24, 24]) {
    for (let z = -28; z <= -12; z += 0.25) assert.equal(waterDepth(x, z), 0)
    assert.ok(driveHeight(x, -20) > waterLevel(x, -20))
    assert.ok(waterDepth(x + 4, -20) > 0)
    assert.deepEqual(crossingWaypoints(x, -9, x, -32), [{ x, z: -11 }, { x, z: -29 }])
  }
})

test("visible asphalt tracks the collision height on hills, curves and bridge decks", () => {
  const scene = new THREE.Scene()
  const { roadMesh } = createLandscape(scene, [])
  const ray = new THREE.Raycaster(new THREE.Vector3(), new THREE.Vector3(0, -1, 0))
  for (const [x, z] of [[24, -20], [-24, -20], [6, -40], [-27, -34], [30, 12]]) {
    const p = roadTarget(nearestRoad(x, z).index, 0)
    for (const offset of [-1.1, 0, 1.1]) {
      const sampleX = p.x + offset
      ray.ray.origin.set(sampleX, 30, p.z)
      const hit = ray.intersectObject(roadMesh)[0]
      assert.ok(hit)
      assert.ok(Math.abs(hit.point.y - driveHeight(sampleX, p.z) - 0.04) < 0.025)
    }
  }
})

test("the banks east of the bridge leave a driveable gap between rocks and trees", () => {
  const countryside = createCountryside(new THREE.Scene(), new THREE.MeshStandardMaterial())
  try {
    do { countryside.stream(32, -20) } while (countryside.pending)
    const obstacles = []
    countryside.near(32, -20, circles => obstacles.push(...circles))
    const clearLane = Array.from({ length: 17 }, (_, i) => 28 + i * 0.5).some(x => {
      const center = nearestRiver(x, -20)
      return obstacles.every(([ox, oz, radius]) => {
        const closestZ = Math.max(center - 8, Math.min(center + 9, oz))
        return Math.hypot(ox - x, oz - closestZ) >= radius + 1.5
      })
    })
    assert.ok(clearLane, "a car must be able to enter and leave the water beside the bridge")
  } finally {
    countryside.dispose()
  }
})

test("travel across signed tile boundaries evicts and regenerates identical terrain and props", () => {
  const scene = new THREE.Scene()
  const world = createCountryside(scene, new THREE.MeshStandardMaterial())
  const settle = (x,z) => { do { world.stream(x,z) } while (world.pending) }
  settle(0,0)
  assert.equal(world.count, 25)
  const home = world.floors.find(m => m.parent.position.x === 0 && m.parent.position.z === 0)
  const shape = home.geometry.getAttribute("position").array.slice()
  const props = world.colliders()
  let released = false
  home.geometry.addEventListener("dispose", () => { released = true })
  settle(-21*TILE_SIZE,17*TILE_SIZE)
  assert.ok(released)
  assert.equal(world.count,25)
  assert.ok(world.floors.every(m => m.parent.position.x < -18*TILE_SIZE))
  const x = -21*TILE_SIZE, z = nearestRiver(x,17*TILE_SIZE)
  assert.ok(waterDepth(x,z)>1)
  assert.deepEqual(crossingWaypoints(x,z+10,x,z-10),[])
  settle(0,0)
  const returned = world.floors.find(m => m.parent.position.x === 0 && m.parent.position.z === 0)
  assert.deepEqual(returned.geometry.getAttribute("position").array,shape)
  assert.deepEqual(world.colliders(),props)
  world.dispose()
  assert.equal(world.floors.length,0)
  assert.equal(scene.children.length,0)
})
