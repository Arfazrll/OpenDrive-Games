/** A local, synthesized score and an independent environmental mix. All times are audio-clock seconds. */
export function createSoundscape() {
  let ctx: AudioContext | undefined
  let music: GainNode | undefined, environment: GainNode | undefined
  let wind: GainNode, stream: GainNode, scrape: GainNode, splash: GainNode
  let engineGain: GainNode | undefined, screechGain: GainNode | undefined
  let engineOscA: OscillatorNode | undefined, engineOscB: OscillatorNode | undefined
  let engineFilter: BiquadFilterNode | undefined
  let caveWet: GainNode | undefined
  let windFilter: BiquadFilterNode, riverFilter: BiquadFilterNode
  let enabled = true,
    visible = true,
    disposed = false,
    activated = false
  let nextNote = 0,
    nextNature = 0,
    beat = 0,
    lastKnock = -10
  let currentNight = 0,
    currentCave = 0,
    currentBiome = "meadow"
  const sources: AudioScheduledSourceNode[] = []
  const chords = [
    [50, 57, 62, 66, 69],
    [47, 54, 59, 62, 66],
    [43, 50, 55, 59, 62],
    [45, 52, 57, 62, 64],
  ]
  const melody = [2, -1, 3, 1, -1, 4, 3, -1, 2, 1, -1, 3, 4, -1, 2, -1]

  function tone(
    bus: GainNode,
    hz: number,
    at: number,
    duration: number,
    level: number,
    wave: OscillatorType,
    attack: number,
  ) {
    if (!ctx) return
    const oscillator = ctx.createOscillator(),
      envelope = ctx.createGain()
    oscillator.type = wave
    oscillator.frequency.value = hz
    envelope.gain.setValueAtTime(0.0001, at)
    envelope.gain.exponentialRampToValueAtTime(level, at + attack)
    envelope.gain.exponentialRampToValueAtTime(0.0001, at + duration)
    oscillator.connect(envelope).connect(bus)
    oscillator.onended = () => {
      oscillator.disconnect()
      envelope.disconnect()
    }
    oscillator.start(at)
    oscillator.stop(at + duration + 0.02)
  }
  function schedule() {
    if (!ctx || ctx.state !== "running" || !visible) return
    const now = ctx.currentTime

    // Ambient living nature voices (gentle daytime birdsong, dusk crickets, cave water drips)
    if (environment && now >= nextNature) {
      nextNature = now + 2.8 + Math.random() * 3.4
      if (currentCave > 0.35) {
        const base = 920 + Math.random() * 420
        tone(environment, base, now + 0.04, 0.14, 0.032, "sine", 0.005)
        tone(environment, base * 1.32, now + 0.075, 0.11, 0.022, "sine", 0.005)
      } else if (currentNight > 0.42) {
        const f = 3850 + Math.random() * 240
        for (let k = 0; k < 3; k++) tone(environment, f, now + 0.05 + k * 0.085, 0.055, 0.013, "sine", 0.006)
      } else {
        const f = 2050 + Math.random() * 680
        tone(environment, f, now + 0.04, 0.09, 0.022, "sine", 0.012)
        tone(environment, f * 1.18, now + 0.14, 0.11, 0.018, "sine", 0.012)
      }
    }

    if (!music || !enabled) return
    if (nextNote < now) nextNote = now + 0.035
    const biomeOffset =
      currentBiome === "alpine" ? 2 : currentBiome === "canyon" ? -2 : currentBiome === "autumn" ? 5 : 0
    const nightSoft = 1 - currentNight * 0.25
    while (nextNote < now + 0.7) {
      const chord = chords[Math.floor(beat / 8) % chords.length]
      const note = melody[beat % melody.length]
      const hz = (midi: number) => 440 * 2 ** ((midi + biomeOffset - 69) / 12)
      if (beat % 8 === 0) {
        tone(music, hz(chord[0] - 12), nextNote, 3.8, 0.15 * nightSoft, "sine", 0.32)
        tone(music, hz(chord[1]), nextNote + 0.1, 3.2, 0.062 * nightSoft, "sine", 0.43)
        // Warm orchestral fifth shimmer on alternate measures
        if (beat % 16 === 0) {
          tone(music, hz(chord[4]), nextNote + 0.25, 3.4, 0.038 * nightSoft, "triangle", 0.45)
        }
      }
      if (note >= 0) {
        tone(music, hz(chord[note] + 12), nextNote, 1.85, 0.088 * nightSoft, "sine", 0.035)
        tone(music, hz(chord[note] + 12), nextNote + 0.22, 1.48, 0.022 * nightSoft, "triangle", 0.07)
      }
      beat++
      nextNote += 0.53
    }
  }
  function initialize() {
    if (ctx || disposed) return
    const Context =
      window.AudioContext ??
      (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!Context) return
    try {
      ctx = new Context()
    } catch {
      return
    }
    const audio = ctx,
      master = audio.createDynamicsCompressor()
    master.threshold.value = -15
    master.ratio.value = 4
    master.connect(audio.destination)
    music = audio.createGain()
    music.gain.value = enabled ? 0.39 : 0
    music.connect(master)
    environment = audio.createGain()
    environment.gain.value = 0.58
    environment.connect(master)

    // Warm granite cave echo reverb bus (parallel wet return modulated by cave enclosure)
    caveWet = audio.createGain()
    caveWet.gain.value = 0
    const caveDelay = audio.createDelay(0.5)
    caveDelay.delayTime.value = 0.165
    const caveTone = audio.createBiquadFilter()
    caveTone.type = "lowpass"
    caveTone.frequency.value = 1450
    const caveFeedback = audio.createGain()
    caveFeedback.gain.value = 0.42
    environment.connect(caveWet)
    caveWet.connect(caveDelay)
    caveDelay.connect(caveTone)
    caveTone.connect(master)
    caveTone.connect(caveFeedback)
    caveFeedback.connect(caveDelay)
    const noise = audio.createBuffer(1, audio.sampleRate * 3, audio.sampleRate)
    const data = noise.getChannelData(0)
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1
    function bed(type: BiquadFilterType, frequency: number, level: number, rate: number) {
      const source = audio.createBufferSource(),
        filter = audio.createBiquadFilter(),
        gain = audio.createGain()
      source.buffer = noise
      source.loop = true
      source.playbackRate.value = rate
      filter.type = type
      filter.frequency.value = frequency
      filter.Q.value = 0.55
      gain.gain.value = level
      source.connect(filter).connect(gain).connect(environment!)
      source.start(0, rate)
      sources.push(source)
      return { gain, filter }
    }
    const air = bed("lowpass", 620, 0.075, 0.72),
      river = bed("bandpass", 1700, 0, 1.12)
    wind = air.gain
    windFilter = air.filter
    stream = river.gain
    riverFilter = river.filter
    scrape = bed("bandpass", 420, 0, 0.61).gain
    splash = bed("highpass", 1350, 0, 0.95).gain
    screechGain = bed("bandpass", 1450, 0, 1.35).gain

    // Soft playful toy-engine synth (2 warm detuned oscillators through lowpass filter)
    engineOscA = audio.createOscillator()
    engineOscB = audio.createOscillator()
    engineFilter = audio.createBiquadFilter()
    engineGain = audio.createGain()
    engineOscA.type = "triangle"
    engineOscB.type = "sawtooth"
    engineOscA.frequency.value = 62
    engineOscB.frequency.value = 124
    engineFilter.type = "lowpass"
    engineFilter.frequency.value = 260
    engineGain.gain.value = 0
    const oscBMix = audio.createGain()
    oscBMix.gain.value = 0.25
    engineOscA.connect(engineFilter)
    engineOscB.connect(oscBMix).connect(engineFilter)
    engineFilter.connect(engineGain).connect(environment)
    engineOscA.start()
    engineOscB.start()
    sources.push(engineOscA, engineOscB)
    schedule()
  }
  initialize()
  const timer = window.setInterval(schedule, 250)
  return {
    get state() {
      return ctx?.state ?? "unavailable"
    },
    get musicEnabled() {
      return enabled
    },
    unlock() {
      if (disposed || !visible) return
      activated = true
      initialize()
      if (ctx && ctx.state !== "running")
        void ctx
          .resume()
          .then(schedule)
          .catch(() => {})
    },
    setMusic(value: boolean) {
      enabled = value
      if (ctx && music) music.gain.setTargetAtTime(value ? 0.39 : 0, ctx.currentTime, 0.045)
      if (value) schedule()
    },
    setVisible(value: boolean) {
      if (value === visible) return
      visible = value
      if (!ctx) return
      if (!value && ctx.state === "running") {
        activated = true
        void ctx.suspend().catch(() => {})
      } else if (value && activated)
        void ctx
          .resume()
          .then(schedule)
          .catch(() => {})
    },
    mix(
      breeze: number,
      riverDistance: number,
      depth: number,
      wet: number,
      speed: number,
      crateSpeed: number,
      impulse: number,
      throttleLoad = 0,
      driftSlip = 0,
      caveEnclosure = 0,
      nightLevel = 0,
      biome = "meadow",
    ) {
      currentCave = caveEnclosure
      currentNight = nightLevel
      currentBiome = biome
      if (!ctx || ctx.state !== "running" || !environment || !visible) return
      const now = ctx.currentTime,
        nearWater = Math.exp(-riverDistance / 8),
        absSpeed = Math.abs(speed)
      if (caveWet) caveWet.gain.setTargetAtTime(Math.min(0.65, caveEnclosure * 0.65), now, 0.12)
      wind.gain.setTargetAtTime((0.055 + 0.11 * breeze + Math.min(0.08, absSpeed * 0.006)) * (1 - caveEnclosure * 0.65), now, 0.35)
      windFilter.frequency.setTargetAtTime(370 + 680 * breeze + absSpeed * 38, now, 0.55)
      stream.gain.setTargetAtTime(0.24 * nearWater, now, 0.32)
      riverFilter.frequency.setTargetAtTime(1700 / (1 + depth * 0.9), now, 0.3)
      splash.gain.setTargetAtTime(Math.min(0.23, (depth + 0.25 * wet) * absSpeed * 0.07), now, 0.12)
      scrape.gain.setTargetAtTime(0.17 * Math.min(1, crateSpeed / 3), now, 0.08)
      if (engineOscA && engineOscB && engineFilter && engineGain) {
        const rpmNorm = Math.min(1, absSpeed / 10 + Math.abs(throttleLoad) * 0.22)
        const baseHz = 56 + rpmNorm * 118
        engineOscA.frequency.setTargetAtTime(baseHz, now, 0.06)
        engineOscB.frequency.setTargetAtTime(baseHz * 2.01, now, 0.06)
        engineFilter.frequency.setTargetAtTime(220 + rpmNorm * 460 + Math.abs(throttleLoad) * 180, now, 0.08)
        engineGain.gain.setTargetAtTime(absSpeed > 0.15 || Math.abs(throttleLoad) > 0.1 ? 0.042 + rpmNorm * 0.045 : 0.012, now, 0.12)
      }
      if (screechGain) {
        screechGain.gain.setTargetAtTime(Math.min(0.09, Math.max(0, driftSlip - 0.35) * 0.16 * Math.min(1, absSpeed / 4)), now, 0.06)
      }
      if (impulse > 1.05 && now - lastKnock > 0.14) {
        lastKnock = now
        const power = Math.min(1, impulse / 15)
        tone(
          environment,
          150 - 56 * power,
          now + 0.005,
          0.12 + 0.13 * power,
          0.05 + 0.25 * power,
          "triangle",
          0.005,
        )
        tone(environment, 470 - 80 * power, now + 0.008, 0.085, 0.03 + 0.06 * power, "sine", 0.004)
      }
    },
    playHorn() {
      if (!ctx || ctx.state !== "running" || !environment || !visible) return
      const now = ctx.currentTime
      tone(environment, 415, now, 0.26, 0.16, "triangle", 0.012)
      tone(environment, 523, now + 0.01, 0.25, 0.13, "sawtooth", 0.014)
    },
    playBirdScatter() {
      if (!ctx || ctx.state !== "running" || !environment || !visible) return
      const now = ctx.currentTime
      for (let i = 0; i < 4; i++) {
        tone(environment, 1650 + i * 240, now + i * 0.065, 0.09, 0.055, "sine", 0.008)
      }
    },
    playBridgeCreak() {
      if (!ctx || ctx.state !== "running" || !environment || !visible) return
      const now = ctx.currentTime
      tone(environment, 138, now, 0.14, 0.085, "triangle", 0.01)
      tone(environment, 195, now + 0.04, 0.1, 0.045, "sine", 0.01)
    },
    playBackfire() {
      if (!ctx || ctx.state !== "running" || !environment || !visible) return
      const now = ctx.currentTime
      tone(environment, 110, now, 0.09, 0.18, "sawtooth", 0.004)
    },
    playThunder() {
      if (!ctx || ctx.state !== "running" || !environment || !visible) return
      const now = ctx.currentTime
      tone(environment, 62, now, 1.35, 0.22, "sawtooth", 0.06)
      tone(environment, 48, now + 0.18, 1.65, 0.24, "triangle", 0.12)
    },
    dispose() {
      disposed = true
      window.clearInterval(timer)
      for (const source of sources) {
        source.stop()
        source.disconnect()
      }
      if (ctx && ctx.state !== "closed") void ctx.close().catch(() => {})
    },
  }
}
