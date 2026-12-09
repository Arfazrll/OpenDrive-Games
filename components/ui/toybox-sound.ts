/** A local, synthesized score and an independent environmental mix. All times are audio-clock seconds. */
export function createSoundscape() {
  let ctx: AudioContext | undefined
  let music: GainNode | undefined, environment: GainNode | undefined
  let wind: GainNode, stream: GainNode, scrape: GainNode, splash: GainNode
  let windFilter: BiquadFilterNode, riverFilter: BiquadFilterNode
  let enabled = true,
    visible = true,
    disposed = false,
    activated = false
  let nextNote = 0,
    beat = 0,
    lastKnock = -10
  const sources: AudioBufferSourceNode[] = []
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
    if (!ctx || ctx.state !== "running" || !music || !enabled || !visible) return
    const now = ctx.currentTime
    if (nextNote < now) nextNote = now + 0.035
    while (nextNote < now + 0.7) {
      const chord = chords[Math.floor(beat / 8) % chords.length]
      const note = melody[beat % melody.length]
      const hz = (midi: number) => 440 * 2 ** ((midi - 69) / 12)
      if (beat % 8 === 0) {
        tone(music, hz(chord[0] - 12), nextNote, 3.8, 0.16, "sine", 0.32)
        tone(music, hz(chord[1]), nextNote + 0.1, 3.2, 0.065, "sine", 0.43)
      }
      if (note >= 0) {
        tone(music, hz(chord[note] + 12), nextNote, 1.85, 0.092, "sine", 0.035)
        tone(music, hz(chord[note] + 12), nextNote + 0.22, 1.48, 0.022, "triangle", 0.07)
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
    ) {
      if (!ctx || ctx.state !== "running" || !environment || !visible) return
      const now = ctx.currentTime,
        nearWater = Math.exp(-riverDistance / 8)
      wind.gain.setTargetAtTime(0.055 + 0.11 * breeze, now, 0.35)
      windFilter.frequency.setTargetAtTime(370 + 680 * breeze, now, 0.55)
      stream.gain.setTargetAtTime(0.24 * nearWater, now, 0.32)
      riverFilter.frequency.setTargetAtTime(1700 / (1 + depth * 0.9), now, 0.3)
      splash.gain.setTargetAtTime(Math.min(0.23, (depth + 0.25 * wet) * Math.abs(speed) * 0.07), now, 0.12)
      scrape.gain.setTargetAtTime(0.17 * Math.min(1, crateSpeed / 3), now, 0.08)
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
