import assert from "node:assert/strict"
import test from "node:test"
import * as THREE from "three"
import { createClimate } from "../components/ui/toybox-atmosphere.ts"
import { createCountryside } from "../components/ui/toybox-countryside.ts"
import {
  BRANCH_ROADS,
  driveHeight,
  isReservedZone,
  nearestAnyRoad,
  riverDistance,
  sampleBiome,
  terrainHeight,
  waterDepth,
} from "../components/ui/toybox-landscape.ts"
import { createToyboxLivingWorld } from "../components/ui/toybox-world-features.ts"

test("climate supports manual Fog and Storm overrides while preserving default cycle behavior", () => {
  const climate = createClimate(() => 0.4)
  climate.setWeather("Fog", true)
  climate.advance(12)
  assert.equal(climate.weather, "Fog")
  assert.ok(climate.fog > 0.9)

  climate.setWeather("Storm", true)
  climate.advance(12)
  assert.equal(climate.weather, "Storm")
  assert.ok(climate.storm > 0.9 && climate.rain > 0.9)
  assert.ok(climate.grip < 0.7)

  climate.setPhase(3)
  assert.equal(climate.phase, "Night")
})

test("biomes, branching roads, and reserved-zone clearance work without underwater or overlapping countryside props", () => {
  const seen = new Set()
  const probes = [
    [0, 32],
    [6, -54],
    [-64, 4.5],
    [12, -16],
    [60, 14],
    [90, 55],
    [-95, 70],
    [120, -75],
  ]
  for (const [x, z] of probes) {
    const b = sampleBiome(x, z)
    const sum = b.meadow + b.alpine + b.autumn + b.riparian + b.canyon
    assert.ok(Math.abs(sum - 1) < 1e-6, `biome weights sum to 1 at (${x},${z})`)
    seen.add(b.dominant)
  }
  assert.ok(seen.size >= 4, `expected rich multi-biome world, found ${[...seen].join(", ")}`)

  assert.equal(BRANCH_ROADS.length, 4)
  // Every point of EVERY branch road MUST be 100% dry and well clear of the river!
  for (const br of BRANCH_ROADS) {
    for (const p of br.points) {
      assert.equal(waterDepth(p.x, p.z), 0, `branch "${br.id}" dips into water at (${p.x.toFixed(1)}, ${p.z.toFixed(1)})`)
      assert.ok(
        riverDistance(p.x, p.z) >= 14,
        `branch "${br.id}" runs too close to river (${riverDistance(p.x, p.z).toFixed(1)}m) at (${p.x.toFixed(1)}, ${p.z.toFixed(1)})`,
      )
    }
  }
  // Cobblestone/rocky stone roads exist for East Village Street & West Rocky Cave Trail
  assert.equal(nearestAnyRoad(61, 14.5).surface, "cobble")
  assert.ok(nearestAnyRoad(61, 14.5).distanceSq < 1)
  assert.equal(nearestAnyRoad(-64, 4.5).surface, "cobble")
  assert.ok(nearestAnyRoad(-64, 4.5).distanceSq < 1)
  assert.equal(nearestAnyRoad(13, -46).surface, "asphalt")
  assert.equal(nearestAnyRoad(7, 40.5).surface, "gravel")

  // Handcrafted town, cave, farmstead, and windmill pads are genuinely flat (zero floating houses or cave walls!)
  for (const [label, x, z, r] of [
    ["Town Cafe", 52.5, 7.6, 2.4],
    ["Town House 1", 65.2, 23.0, 2.0],
    ["Town House 2", 48.8, 17.8, 2.0],
    ["Cave Center", -64, 4.5, 3.5],
    ["Farm Barn", 9.0, 47.8, 2.6],
    ["Windmill", 84.5, 31.0, 2.0],
  ]) {
    const hs = [
      terrainHeight(x, z),
      terrainHeight(x - r, z - r),
      terrainHeight(x + r, z - r),
      terrainHeight(x - r, z + r),
      terrainHeight(x + r, z + r),
    ]
    const span = Math.max(...hs) - Math.min(...hs)
    assert.ok(span <= 0.12, `${label} ground is uneven (span=${span.toFixed(2)}m)`)
  }

  // Reserved zones protect Town Square, Cave, Farmstead, and Branch Roads
  assert.equal(isReservedZone(59, 14.5), true)
  assert.equal(isReservedZone(-64, 4.5), true)
  assert.equal(isReservedZone(9, 47), true)

  // Procedural countryside keeps every collider strictly dry and clear of all road surfaces
  const scene = new THREE.Scene()
  const grass = new THREE.MeshStandardMaterial()
  const cs = createCountryside(scene, grass)
  for (const [cx, cz] of [[0, 0], [60, 14], [-64, 4.5], [9, 44]]) {
    cs.stream(cx, cz)
    for (const c of cs.colliders()) {
      const x = c.center[0]
      const z = c.center[2]
      assert.equal(waterDepth(x, z), 0, `collider at (${x.toFixed(1)}, ${z.toFixed(1)}) must not spawn in water`)
      const r = nearestAnyRoad(x, z)
      assert.ok(
        Math.sqrt(r.distanceSq) >= r.halfWidth + 0.5,
        `collider at (${x.toFixed(1)}, ${z.toFixed(1)}) overlaps road`,
      )
    }
  }
  cs.dispose()
  grass.dispose()
  assert.equal(scene.children.length, 0)
})

test("cartoon living world keeps all stations and static obstacles completely off every road, and disposes cleanly", () => {
  const scene = new THREE.Scene()
  const living = createToyboxLivingWorld(scene)
  assert.ok(scene.children.length === 1)
  assert.equal(living.stations.length, 3)
  assert.ok(living.cave && living.town && living.farm && living.lookout)

  // Every station (Wash, Garage, Time Trial) MUST sit safely off every road surface
  for (const st of living.stations) {
    const r = nearestAnyRoad(st.x, st.z)
    const dist = Math.sqrt(r.distanceSq)
    assert.ok(
      dist >= r.halfWidth + st.radius,
      `station "${st.id}" at (${st.x}, ${st.z}) is too close to road (${dist.toFixed(2)}m < ${(r.halfWidth + st.radius).toFixed(2)}m)`,
    )
  }

  // Every single static obstacle (buildings, posts, cave pillars, tables, logs, lamps) MUST stay completely clear of all roads!
  for (const [ox, oz, rad] of living.staticObstacles) {
    const r = nearestAnyRoad(ox, oz)
    const dist = Math.sqrt(r.distanceSq)
    assert.ok(
      dist >= r.halfWidth + rad * 0.95,
      `static obstacle at (${ox.toFixed(1)}, ${oz.toFixed(1)}, r=${rad}) intrudes onto road (dist=${dist.toFixed(2)}m, roadHalf=${r.halfWidth})`,
    )
  }

  // No floating objects or overhead beams hanging right in the driving corridor (outside cave roof >= 4.0m)
  const m = new THREE.Matrix4()
  const pos = new THREE.Vector3()
  const quat = new THREE.Quaternion()
  const scl = new THREE.Vector3()
  scene.traverse((obj) => {
    if (obj instanceof THREE.InstancedMesh && obj.geometry.type === "BoxGeometry") {
      for (let i = 0; i < obj.count; i++) {
        obj.getMatrixAt(i, m)
        m.decompose(pos, quat, scl)
        if (scl.lengthSq() < 1e-6) continue
        if (Math.abs(pos.x) <= 16 && Math.abs(pos.z) <= 13) continue
        const r = nearestAnyRoad(pos.x, pos.z)
        const dist = Math.sqrt(r.distanceSq)
        const gy = driveHeight(pos.x, pos.z)
        const bottom = pos.y - scl.y * 0.5
        if (dist < r.halfWidth - 0.15 && bottom > gy + 0.12 && bottom < gy + 3.4) {
          assert.fail(
            `floating/blocking mesh in road corridor at (${pos.x.toFixed(1)}, ${pos.y.toFixed(2)}, ${pos.z.toFixed(1)}), bottom=${bottom.toFixed(2)} vs ground=${gy.toFixed(2)}`,
          )
        }
      }
    }
  })

  // Also verify every countryside tree crown (multi-lobe BufferGeometry > 100 verts) stays tightly grounded atop its trunk
  const csScene = new THREE.Scene()
  const grass = new THREE.MeshStandardMaterial()
  const cs = createCountryside(csScene, grass)
  cs.stream(0, 0)
  csScene.traverse((obj) => {
    if (
      obj instanceof THREE.InstancedMesh &&
      obj.geometry.type === "BufferGeometry" &&
      (obj.geometry.getAttribute("position")?.count ?? 0) > 100
    ) {
      const gx0 = obj.parent?.position.x ?? 0
      const gz0 = obj.parent?.position.z ?? 0
      for (let i = 0; i < obj.count; i++) {
        obj.getMatrixAt(i, m)
        m.decompose(pos, quat, scl)
        const wx = gx0 + pos.x
        const wz = gz0 + pos.z
        const ty = terrainHeight(wx, wz)
        const hAbove = pos.y - ty
        assert.ok(
          hAbove <= 5.6,
          `tree crown at (${wx.toFixed(1)}, ${wz.toFixed(1)}) is floating too high (${hAbove.toFixed(2)}m above terrain)`,
        )
      }
    }
  })
  cs.dispose()
  grass.dispose()

  // Horn near East Bridge perched flock scatters birds
  const startled = living.triggerHorn(26.8, -11.2)
  assert.equal(startled, true)

  // Stepping inside the Wash Canopy reports wash station prompt & rinsing
  const wash = living.stations.find((s) => s.id === "wash")
  assert.ok(wash)
  living.startWash()
  const ev = living.update({
    dt: 1 / 60,
    elapsed: 1 / 60,
    carX: wash.x,
    carY: 0,
    carZ: wash.z,
    carYaw: 0,
    carSpeed: 0,
    carSlip: 0,
    offRoad: false,
    snow: 0,
    rain: 0,
    waterDepth: 0,
    puddleWet: 0,
    night: 0.8,
    headlightsOn: true,
    wind: 0.6,
    reduced: false,
    frozen: false,
    handbrake: false,
  })
  assert.equal(ev.station, "wash")
  assert.equal(ev.washRinsing, true)
  assert.equal(ev.trafficObstacles.length, 4)
  assert.equal(ev.caveEnclosure, 0)

  // Driving inside the West Granite Cave detects strong enclosure for echo reverb & headlights
  const caveEv = living.update({
    dt: 1 / 60,
    elapsed: 1 / 60,
    carX: living.cave.x,
    carY: 2,
    carZ: living.cave.z,
    carYaw: -1.6,
    carSpeed: 4,
    carSlip: 0,
    offRoad: true,
    snow: 0,
    rain: 0,
    waterDepth: 0,
    puddleWet: 0,
    night: 0,
    headlightsOn: true,
    wind: 0.4,
    reduced: false,
    frozen: false,
    handbrake: false,
    elevatedCam: true,
  })
  assert.ok(caveEv.caveEnclosure > 0.7, `expected cave enclosure > 0.7 inside cave, got ${caveEv.caveEnclosure}`)

  // Driving on the east bridge triggers bridge creak feedback
  const bridgeEv = living.update({
    dt: 1 / 60,
    elapsed: 1 / 60,
    carX: 24,
    carY: 0.7,
    carZ: -20,
    carYaw: 0,
    carSpeed: 5,
    carSlip: 0,
    offRoad: false,
    snow: 0,
    rain: 0,
    waterDepth: 0,
    puddleWet: 0,
    night: 0,
    headlightsOn: false,
    wind: 0.5,
    reduced: false,
    frozen: false,
    handbrake: false,
  })
  assert.equal(bridgeEv.bridgeCreak, true)

  // Time Trial starts and cancels cleanly
  assert.equal(living.toggleTrial(), "started")
  assert.equal(living.toggleTrial(), "cancelled")

  living.dispose()
  assert.equal(scene.children.length, 0)
})
