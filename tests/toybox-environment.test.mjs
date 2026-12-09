import assert from "node:assert/strict"
import test from "node:test"
import * as THREE from "three"
import { createClimate } from "../components/ui/toybox-atmosphere.ts"
import { createLandscape, crossingWaypoints, driveHeight, nearestRoad, riverBlocksCar, roadTarget, terrainHeight, waterLevel } from "../components/ui/toybox-landscape.ts"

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

test("the river has dry crossings aligned with both bridges and a submerged bed elsewhere", () => {
  assert.equal(driveHeight(0, 0), 0)
  assert.ok(driveHeight(6, -40) > 3)
  assert.ok(riverBlocksCar(0, -20))
  assert.ok(terrainHeight(0, -20) < waterLevel(0, -20))
  for (const x of [-24, 24]) {
    for (let z = -28; z <= -12; z += 0.25) assert.equal(riverBlocksCar(x, z), false)
    assert.ok(driveHeight(x, -20) > waterLevel(x, -20))
    assert.ok(riverBlocksCar(x + 2.3, -20))
    assert.deepEqual(crossingWaypoints(x, -9, x, -32), [{ x, z: -11 }, { x, z: -29 }])
  }
})

test("visible asphalt tracks the collision height on hills, curves and bridge decks", () => {
  const scene = new THREE.Scene()
  const { roadMesh } = createLandscape(scene, () => 0.42, [])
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
