import type { PageId } from '../copy';

const FILES = import.meta.glob<string>('../samples/*.mp3', { eager: true, query: '?url', import: 'default' });

/** 录音的实际音高（MIDI 音高，小数为音分偏差）；打击乐没有音高。 */
const PITCHES: Record<string, number> = {
  'cello-g2': 42.99, 'cello-d3': 50.01, 'cello-a3': 56.99, 'viola-d4': 62, 'viola-a4': 69.01, 'violin-d4': 62, 'violin-a4': 69.01, 'violin-e5': 76.01,
  'spiccato-g2': 43, 'spiccato-d3-1': 50.06, 'spiccato-d3-2': 50.04, 'spiccato-a3-1': 57.05, 'spiccato-a3-2': 57.05, 'spiccato-e4': 64.02, 'bass-g1': 31.05, 'bass-d2': 38.05,
  drum: 0, 'shaker-1': 0, 'shaker-2': 0,
};

const EIGHTH = 60 / 84 / 2;
const BAR = 8;
const LOOK_AHEAD = 0.16;

/** 和弦：低音、大提琴顿弓的四个音、三个长音。 */
interface Chord { bass: number; figure: number[]; pad: [number, number, number] }
const CHORDS = {
  D: { bass: 38, figure: [50, 57, 62, 66], pad: [50, 62, 66] }, 'A/C#': { bass: 37, figure: [49, 57, 61, 64], pad: [49, 61, 64] }, Bm: { bass: 35, figure: [47, 54, 59, 62], pad: [47, 59, 66] },
  G: { bass: 31, figure: [43, 50, 55, 59], pad: [55, 59, 62] }, 'D/F#': { bass: 42, figure: [42, 50, 57, 62], pad: [54, 57, 62] }, Em: { bass: 40, figure: [52, 55, 59, 64], pad: [52, 59, 67] },
  A: { bass: 33, figure: [45, 52, 57, 61], pad: [45, 57, 64] }, Asus: { bass: 33, figure: [45, 52, 57, 62], pad: [45, 57, 62] }, 'F#m': { bass: 42, figure: [42, 49, 54, 57], pad: [54, 57, 61] },
} satisfies Record<string, Chord>;
type ChordName = keyof typeof CHORDS;

/** 十六小节：和弦与小提琴旋律 [起拍, 音高, 时长]，单位都是八分音符。 */
const SONG: ReadonlyArray<[ChordName, Array<[beat: number, pitch: number, length: number]>]> = [
  ['D', [[0, 69, 6], [6, 71, 2]]], ['A/C#', [[0, 73, 4], [4, 69, 4]]], ['Bm', [[0, 74, 6], [6, 73, 2]]], ['G', [[0, 71, 8]]],
  ['D/F#', [[0, 69, 4], [4, 74, 4]]], ['G', [[0, 71, 4], [4, 74, 4]]], ['Em', [[0, 76, 6], [6, 74, 2]]], ['A', [[0, 73, 8]]],
  ['Bm', [[0, 78, 6], [6, 76, 2]]], ['F#m', [[0, 73, 8]]], ['G', [[0, 74, 4], [4, 73, 2], [6, 71, 2]]], ['D', [[0, 69, 8]]],
  ['Em', [[0, 71, 4], [4, 76, 4]]], ['G', [[0, 74, 6], [6, 71, 2]]], ['A', [[0, 76, 8]]], ['Asus', [[0, 74, 4], [4, 73, 4]]],
];
const FIGURES = [[0, 2, 1, 2, 3, 2, 1, 2], [0, 1, 2, 3, 2, 1, 2, 1]];
const ACCENTS = [1, 0.5, 0.64, 0.5, 0.86, 0.5, 0.64, 0.54];
/** 听这一年：每个月换一次和弦。 */
const MONTHS: ChordName[] = ['D', 'A/C#', 'Bm', 'G', 'D/F#', 'Em', 'G', 'A', 'Bm', 'G', 'Em', 'A'];

const PARTS = ['pad', 'spiccato', 'bass', 'melody', 'drum', 'shaker'] as const;
type Part = (typeof PARTS)[number];
type Mix = Record<Part, number>;
const mix = (pad: number, spiccato: number, bass: number, melody: number, drum: number, shaker: number): Mix => ({ pad, spiccato, bass, melody, drum, shaker });
const calm = mix(0.95, 0.7, 0.6, 0.9, 0.3, 0);
const flowing = mix(0.7, 0.7, 0.8, 0.8, 0.3, 0);
const sparse = mix(0.85, 0.35, 0.6, 0.3, 0, 0);
const closing = mix(0.8, 0.7, 0.8, 0.7, 0.5, 0.2);
/** 每一幕各声部的音量。整段音乐连贯播放，换幕只增减声部。 */
const MIXES: Record<PageId | 'cover', Mix> = {
  cover: mix(0.85, 0, 0, 0, 0, 0), total: mix(0.95, 0.55, 0.8, 0, 0.5, 0), days: mix(0.55, 0.9, 0.9, 0, 0.5, 0.25), hours: sparse, lead: flowing, models: flowing,
  tools: mix(0.4, 0.75, 1, 0, 0.7, 0.6), reading: calm, cache: calm, cost: calm, quota: mix(0.95, 0.2, 0.5, 0.55, 0.35, 0),
  parallel: mix(0.5, 1.1, 1, 0, 1, 0.7), wait: sparse, session: mix(0.7, 0.8, 0.75, 0.6, 0.4, 0.2), rings: closing, title: mix(0.85, 1, 1, 1, 0.9, 0.5), summary: closing,
};

interface Sample { pitch: number; buffer: AudioBuffer; onset: number }
interface NoteOptions { volume: number; pan?: number; length?: number; attack?: number; release?: number; tone?: number }

export interface Soundtrack {
  /** 需要在用户操作里调用；首次调用才下载录音，返回值在可以发声（或确定没有声音）时完成。 */
  enable: () => Promise<void>;
  disable: () => void;
  scene: (id: PageId | 'cover') => void;
  whoosh: (strength: number) => void;
  /** 年轮点亮时，在主曲的节拍上渐强。 */
  swell: (daily: readonly number[], seconds: number) => void;
  /** 用每天的用量演奏整年，seconds 秒内走完。 */
  playYear: (daily: readonly number[], seconds: number) => void;
  stopYear: () => void;
  destroy: () => void;
}

export function createSoundtrack(): Soundtrack {
  let context: AudioContext | null = null;
  let engine: Engine | null = null;
  let enabled = false;
  let ready = Promise.resolve();
  let sceneId: PageId | 'cover' = 'cover';
  const abort = new AbortController();

  /** iPhone 默认把网页声音归为提示音，侧边静音时放不出来；用户既然点了有声，就按音乐播放。 */
  const claimPlayback = (playing: boolean) => {
    const { audioSession } = navigator as Navigator & { audioSession?: { type: string } };
    if (audioSession) audioSession.type = playing ? 'playback' : 'auto';
  };
  const apply = () => {
    if (!context || !engine) return;
    const audible = enabled && !document.hidden;
    engine.setAudible(audible);
    if (audible) void context.resume().catch(() => {});
    else window.setTimeout(() => { if (context && !(enabled && !document.hidden)) void context.suspend().catch(() => {}); }, 420);
  };
  document.addEventListener('visibilitychange', apply, { signal: abort.signal });

  return {
    enable() {
      enabled = true;
      claimPlayback(true);
      if (context) apply();
      else {
        const created = new AudioContext();
        context = created;
        // iPhone 只认点按那一刻的启动，等录音下载完再启动就一直是静音。
        void created.resume().catch(() => {});
        ready = loadSamples(created, abort.signal).then((samples) => {
          engine = createEngine(created, samples);
          engine.scene(sceneId);
          apply();
        }).catch(() => { /* 录音取不到就保持静音，画面照常播放。 */ });
      }
      return ready;
    },
    disable() {
      enabled = false;
      claimPlayback(false);
      apply();
    },
    scene(id) {
      sceneId = id;
      engine?.scene(id);
    },
    whoosh: (strength) => { if (enabled) engine?.whoosh(strength); },
    swell: (daily, seconds) => { if (enabled) engine?.swell(daily, seconds); },
    playYear: (daily, seconds) => { if (enabled) engine?.playYear(daily, seconds); },
    stopYear: () => engine?.stopYear(),
    destroy() {
      abort.abort();
      claimPlayback(false);
      engine?.stop();
      engine = null;
      void context?.close().catch(() => {});
      context = null;
    },
  };
}

async function loadSamples(context: AudioContext, signal: AbortSignal): Promise<Map<string, Sample>> {
  const samples = await Promise.all(Object.entries(FILES).map(async ([path, url]): Promise<[string, Sample]> => {
    const name = path.slice(path.lastIndexOf('/') + 1, -'.mp3'.length);
    const response = await fetch(url, { signal });
    if (!response.ok) throw new Error(`sample ${name}: ${response.status}`);
    const buffer = await context.decodeAudioData(await response.arrayBuffer());
    const data = buffer.getChannelData(0);
    // MP3 开头有一小段空白，跳过它，起音才准。
    const loudest = data.reduce((peak, value) => Math.max(peak, Math.abs(value)), 0);
    const start = data.findIndex((value) => Math.abs(value) >= loudest * 0.05);
    return [name, { pitch: PITCHES[name], buffer, onset: Math.max(0, start / buffer.sampleRate - 0.006) }];
  }));
  return new Map(samples);
}

type Engine = ReturnType<typeof createEngine>;

function createEngine(context: AudioContext, samples: Map<string, Sample>) {
  let seed = 7;
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const glide = (param: AudioParam, value: number, time: number) => {
    param.cancelScheduledValues(context.currentTime);
    param.setTargetAtTime(value, context.currentTime, time);
  };
  const gain = (value: number, output: AudioNode) => {
    const node = context.createGain();
    node.gain.value = value;
    node.connect(output);
    return node;
  };

  // 声场：干声加一间中等大小的厅。
  const master = gain(0, context.destination);
  const compressor = context.createDynamicsCompressor();
  compressor.threshold.value = -15;
  compressor.knee.value = 14;
  compressor.ratio.value = 3.2;
  compressor.attack.value = 0.012;
  compressor.release.value = 0.22;
  compressor.connect(master);
  const input = context.createBiquadFilter();
  input.type = 'highpass';
  input.frequency.value = 32;
  input.connect(compressor);
  const hall = context.createConvolver();
  hall.buffer = createHall();
  input.connect(hall);
  hall.connect(gain(0.55, compressor));
  const sceneBus = gain(1, input);
  const yearBus = gain(0, input);
  const parts = Object.fromEntries(PARTS.map((part) => [part, gain(0, sceneBus)])) as Record<Part, GainNode>;
  const noise = context.createBuffer(1, context.sampleRate, context.sampleRate);
  noise.getChannelData(0).forEach((_, index, data) => { data[index] = random() * 2 - 1; });

  function createHall() {
    const length = Math.floor(context.sampleRate * 2.1);
    const buffer = context.createBuffer(2, length, context.sampleRate);
    for (let channel = 0; channel < 2; channel++) {
      const data = buffer.getChannelData(channel);
      let low = 0;
      for (let i = 0; i < length; i++) {
        const time = i / context.sampleRate;
        low += (0.55 * Math.exp(-time * 1.9) + 0.06) * (random() * 2 - 1 - low);
        data[i] = low * Math.exp(-time * 3.3) * Math.min(1, time / 0.012);
      }
    }
    return buffer;
  }

  function play(sample: Sample, output: AudioNode, at: number, { volume, pan = 0, length = 0, attack = 0.003, release = 0.2, tone = 0 }: NoteOptions, rate = 1) {
    const source = context.createBufferSource();
    source.buffer = sample.buffer;
    source.playbackRate.value = rate;
    const longest = (sample.buffer.duration - sample.onset) / rate - 0.02;
    const duration = length ? Math.min(longest, length + release) : longest;
    const envelope = context.createGain();
    envelope.gain.setValueAtTime(0, at);
    envelope.gain.linearRampToValueAtTime(volume, at + attack);
    if (length) {
      envelope.gain.setValueAtTime(volume, at + Math.max(attack, duration - release));
      envelope.gain.linearRampToValueAtTime(0, at + duration);
    }
    const panner = context.createStereoPanner();
    panner.pan.value = pan;
    if (tone) {
      const filter = context.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = tone;
      source.connect(filter).connect(envelope);
    } else source.connect(envelope);
    envelope.connect(panner).connect(output);
    source.start(at, sample.onset, duration * rate + 0.05);
    source.onended = () => panner.disconnect();
  }

  /** 选音高最接近的录音，变调尽量小；同音高的几条轮流用。 */
  function note(instrument: string, pitch: number, output: AudioNode, at: number, options: NoteOptions) {
    const choices = [...samples].filter(([name]) => name.startsWith(instrument)).map(([, sample]) => sample);
    const closest = Math.min(...choices.map((sample) => Math.abs(sample.pitch - pitch)));
    const near = choices.filter((sample) => Math.abs(sample.pitch - pitch) < closest + 0.3);
    const sample = near[Math.floor(random() * near.length)];
    play(sample, output, at, options, 2 ** ((pitch - sample.pitch) / 12));
  }
  const sustain = (instrument: 'cello' | 'viola' | 'violin', pitch: number, output: AudioNode, at: number, length: number, volume: number, pan: number) => note(instrument, pitch, output, at, { volume, length, pan, attack: 0.16, release: 0.55, tone: instrument === 'violin' ? 4200 : 3200 });
  const spiccato = (pitch: number, output: AudioNode, at: number, volume: number) => note('spiccato', pitch, output, at + (random() - 0.5) * 0.01, { volume: volume * (0.92 + 0.16 * random()), pan: -0.12, tone: 1500 + 2600 * volume });
  const bass = (pitch: number, output: AudioNode, at: number, volume: number) => note('bass', pitch, output, at, { volume, pan: 0.08 });
  const drum = (output: AudioNode, at: number, volume: number) => play(samples.get('drum')!, output, at, { volume, tone: 900 });
  const shaker = (output: AudioNode, at: number, volume: number) => play(samples.get(random() < 0.5 ? 'shaker-1' : 'shaker-2')!, output, at, { volume: volume * (0.8 + 0.4 * random()), pan: 0.34 });

  let current = MIXES.cover;
  let [beat, nextBeat, lastWhoosh, timer] = [0, 0, -1, 0];
  let year: { daily: readonly number[]; ceiling: number; start: number; dayLength: number; beat: number; month: number } | null = null;

  function playBeat(index: number, at: number) {
    const bar = Math.floor(index / BAR) % SONG.length;
    const position = index % BAR;
    const [name, melody] = SONG[bar];
    const chord: Chord = CHORDS[name];
    const whole = EIGHTH * BAR;
    if (!position && current.pad) {
      sustain('cello', chord.pad[0], parts.pad, at, whole, 0.52, -0.24);
      sustain('viola', chord.pad[1], parts.pad, at + 0.02, whole, 0.4, 0.12);
      sustain('viola', chord.pad[2], parts.pad, at + 0.03, whole, 0.34, 0.3);
    }
    if (current.spiccato) spiccato(chord.figure[FIGURES[bar % 4 === 3 ? 1 : 0][position]], parts.spiccato, at, 0.62 * ACCENTS[position]);
    if (current.bass) {
      if (!position) bass(chord.bass, parts.bass, at, 0.8);
      else if (position === 5 && bar % 2) bass(chord.figure[1] - 12, parts.bass, at, 0.46);
      else if (position === 7 && bar % 4 === 3) bass(chord.bass + (chord.bass < 36 ? 7 : -5), parts.bass, at, 0.5);
    }
    if (current.melody) melody.forEach(([start, pitch, length]) => { if (start === position) sustain('violin', pitch, parts.melody, at, length * EIGHTH, 0.36, 0.2); });
    if (current.drum) {
      const driving = current.drum > 0.75;
      if (!position) drum(parts.drum, at, 0.8);
      else if (driving ? position === 3 || position === 6 : position === 4) drum(parts.drum, at, driving ? 0.52 : 0.42);
    }
    if (current.shaker) shaker(parts.shaker, at, position % 2 ? 0.2 : 0.1);
  }

  /** 用量决定力度和音区。返回 false 表示已经演奏完。 */
  function playYearBeat(run: NonNullable<typeof year>, at: number): boolean {
    const from = Math.floor(run.beat * EIGHTH / run.dayLength);
    if (from >= run.daily.length) return false;
    const to = Math.max(from + 1, Math.floor((run.beat + 1) * EIGHTH / run.dayLength));
    const level = Math.sqrt(Math.min(1, Math.max(...run.daily.slice(from, to)) / run.ceiling));
    const month = Math.floor(from / 30.4);
    const chord: Chord = CHORDS[MONTHS[month % MONTHS.length]];
    if (month !== run.month) {
      run.month = month;
      const length = Math.min(3.2, 30.4 * run.dayLength + 0.1);
      bass(chord.bass, yearBus, at, 0.85);
      drum(yearBus, at, 0.7);
      sustain('cello', chord.pad[0], yearBus, at, length, 0.46, -0.24);
      sustain('viola', chord.pad[1], yearBus, at, length, 0.34, 0.14);
      sustain('violin', chord.pad[2] + (chord.pad[2] < 62 ? 12 : 0), yearBus, at + 0.02, length, 0.16 + 0.22 * level, 0.26);
    }
    if (level > 0.04) spiccato(chord.figure[FIGURES[0][run.beat % BAR]] + (level > 0.82 ? 12 : 0), yearBus, at, (0.2 + 0.56 * level) * (0.72 + 0.28 * ACCENTS[run.beat % BAR]));
    if (level > 0.92) drum(yearBus, at, 0.5);
    run.beat++;
    return true;
  }

  function pump() {
    const until = context.currentTime + LOOK_AHEAD;
    if (year) {
      while (year && year.start + year.beat * EIGHTH < until) if (!playYearBeat(year, Math.max(context.currentTime, year.start + year.beat * EIGHTH))) finishYear();
      return;
    }
    if (nextBeat < context.currentTime) nextBeat = context.currentTime + 0.05;
    for (; nextBeat < until; nextBeat += EIGHTH) playBeat(beat++, nextBeat);
  }

  /** 演奏完落回主和弦，再接上原来的音乐。 */
  function finishYear() {
    const at = context.currentTime + 0.03;
    bass(38, yearBus, at, 0.9);
    drum(yearBus, at, 0.8);
    sustain('cello', 50, yearBus, at, 3, 0.5, -0.24);
    sustain('viola', 62, yearBus, at, 3, 0.4, 0.14);
    sustain('violin', 69, yearBus, at, 3, 0.32, 0.26);
    leaveYear(1.1, 2.4);
  }

  function leaveYear(fade: number, wait: number) {
    year = null;
    glide(yearBus.gain, 0, fade);
    glide(sceneBus.gain, 1, 0.8);
    beat = 0;
    nextBeat = context.currentTime + wait;
  }

  return {
    setAudible(audible: boolean) {
      window.clearInterval(timer);
      glide(master.gain, audible ? 0.95 : 0, audible ? 0.25 : 0.06);
      if (!audible) {
        if (year) leaveYear(0.1, 0.1);
        return;
      }
      timer = window.setInterval(pump, 50);
    },
    scene(id: PageId | 'cover') {
      current = MIXES[id];
      PARTS.forEach((part) => glide(parts[part].gain, current[part], 0.55));
    },
    swell(daily: readonly number[], seconds: number) {
      // 弦乐渐强到下一幕，顿弓随每天的用量起伏。提前翻页时 scene 会取消余下的音量变化。
      const start = context.currentTime;
      const peak = Math.max(1, ...daily);
      const lift = MIXES.title.spiccato - current.spiccato;
      glide(parts.melody.gain, MIXES.title.melody, seconds / 3);
      glide(parts.bass.gain, MIXES.title.bass, seconds / 3);
      daily.forEach((tokens, day) => {
        const volume = current.spiccato + lift * Math.sqrt(tokens / peak);
        parts.spiccato.gain.setTargetAtTime(volume, start + seconds * day / daily.length, EIGHTH / 2);
      });
    },
    /** 换幕：一阵很轻的纸声。 */
    whoosh(strength: number) {
      const at = context.currentTime;
      if (at - lastWhoosh < 0.3) return;
      lastWhoosh = at;
      const source = context.createBufferSource();
      source.buffer = noise;
      source.loop = true;
      const filter = context.createBiquadFilter();
      filter.type = 'bandpass';
      filter.Q.value = 0.5;
      filter.frequency.setValueAtTime(500, at);
      filter.frequency.exponentialRampToValueAtTime(1900, at + 0.7);
      filter.frequency.exponentialRampToValueAtTime(420, at + 1.7);
      const envelope = gain(0, sceneBus);
      envelope.gain.setValueAtTime(0, at);
      envelope.gain.linearRampToValueAtTime(0.022 * Math.min(1, strength), at + 0.6);
      envelope.gain.linearRampToValueAtTime(0, at + 1.7);
      source.connect(filter).connect(envelope);
      source.start(at);
      source.stop(at + 1.75);
      source.onended = () => envelope.disconnect();
    },
    playYear(daily: readonly number[], seconds: number) {
      const used = daily.filter((value) => value > 0).sort((left, right) => left - right);
      year = { daily, ceiling: used[Math.floor(used.length * 0.96)] ?? 1, start: context.currentTime + 0.03, dayLength: seconds / daily.length, beat: 0, month: -1 };
      glide(sceneBus.gain, 0, 0.18);
      glide(yearBus.gain, 1, 0.03);
    },
    stopYear() {
      if (year) leaveYear(0.12, 0.1);
    },
    stop() {
      window.clearInterval(timer);
    },
  };
}
