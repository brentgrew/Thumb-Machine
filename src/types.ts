export type SoundCategory =
  | 'drums'
  | 'percussion'
  | 'techno'
  | 'wave'
  | 'whistles'
  | 'custom'
  | 'recorded';

export type SynthEngineType =
  | 'kick'
  | 'snare'
  | 'hihat'
  | 'clap'
  | 'tom'
  | 'perc'
  | 'cymbal'
  | 'techno_acid'
  | 'techno_stab'
  | 'techno_hoover'
  | 'techno_fm'
  | 'wave_pad'
  | 'wave_pluck'
  | 'wave_bass'
  | 'wave_bell'
  | 'whistle_gfunk'
  | 'whistle_rave'
  | 'whistle_siren'
  | 'whistle_slide'
  | 'whistle_chirp'
  | 'sample';

export type WaveformType = 'sine' | 'triangle' | 'sawtooth' | 'square';
export type ChordType = 'none' | 'fifth' | 'minor' | 'major' | 'min7' | 'oct';

export interface SoundParams {
  baseFreq: number;      // Base frequency in Hz
  tune: number;          // Semitone offset (-24 to +24)
  fine: number;          // Cents (-100 to +100)
  attack: number;        // Seconds (0.001 to 1.2)
  decay: number;         // Seconds (0.02 to 4.0)
  pitchEnv: number;      // Semitones of pitch sweep (-36 to +48)
  pitchDecay: number;    // Seconds (0.01 to 1.5)
  cutoff: number;        // Filter cutoff Hz (100 to 18000)
  resonance: number;     // Filter Q (0.5 to 22)
  drive: number;         // Saturation 0 to 1
  tone: number;          // Engine macro: noise / FM / detune / trill depth (0 to 1)
  modRate: number;       // Vibrato / whistle pea trill / chorus LFO Hz (0.5 to 55)
  pan: number;           // -1 to 1
  gain: number;          // 0 to 1.5
  reverbSend: number;    // 0 to 1
  delaySend: number;     // 0 to 1
  waveform: WaveformType;
  chordType: ChordType;
  sampleId?: string;
  sampleStart?: number;  // 0 to 1
  sampleEnd?: number;    // 0 to 1
}

export interface SoundPreset {
  id: string;
  name: string;
  shortName: string;
  category: SoundCategory;
  instrumentGroup: string;
  engine: SynthEngineType;
  color: string;
  description: string;
  params: SoundParams;
  isCustom?: boolean;
}

export interface PadConfig {
  id: string;
  label: string;
  presetId: string;
  engine: SynthEngineType;
  category: SoundCategory;
  instrumentGroup: string;
  params: SoundParams;
  colSpan: number; // 1 to 4
  rowSpan: number; // 1 to 3
  color: string;
  keyBind: string;
  muted?: boolean;
  solo?: boolean;
}

export interface GridLayoutConfig {
  columns: number; // 3 to 8
  padHeight: number; // base row height in px (64 to 130)
}

export interface LayoutPreset {
  id: string;
  name: string;
  description: string;
  columns: number;
  padHeight: number;
  padSpans: Array<{ colSpan: number; rowSpan: number }>;
}

export interface KitPreset {
  id: string;
  name: string;
  genre: string;
  bpm: number;
  description: string;
  columns: number;
  padHeight: number;
  pads: Array<{
    presetId: string;
    colSpan?: number;
    rowSpan?: number;
    label?: string;
    color?: string;
  }>;
}

export interface PatternEvent {
  id: string;
  padId: string;
  presetId: string;
  engine: SynthEngineType;
  params: SoundParams;
  label: string;
  color: string;
  step: number;        // 0 .. lengthSteps - 1 (fractional supported for unquantized takes)
  velocity: number;    // 0.1 .. 1.0
  pitchOffset?: number; // semitones
}

export interface SamplingClip {
  id: string;
  name: string;
  kind: 'pattern' | 'audio' | 'oneshot';
  bars: number; // 0.25, 0.5, 1, 2, 4
  stepsPerBar: number; // 16
  color: string;
  events?: PatternEvent[];
  audioSampleId?: string;
  waveformPeaks?: number[];
  durationSec?: number;
  createdAt: number;
}

export interface AudioSampleMeta {
  id: string;
  name: string;
  durationSec: number;
  peaks: number[];
  source: 'resample' | 'mic' | 'upload';
  createdAt: number;
}

export interface TimelineTrack {
  id: string;
  name: string;
  color: string;
  volume: number;
  muted: boolean;
  solo: boolean;
}

export interface TimelinePlacement {
  id: string;
  clipId: string;
  trackId: string;
  startBeat: number;   // 4 beats = 1 bar
  lengthBeats: number; // can loop or trim clip
  gain: number;
  pitchOffset: number;
}

export interface MasterFxSettings {
  volume: number;
  drive: number;
  reverbMix: number;
  reverbDecay: number;
  delayMix: number;
  delayFeedback: number;
  delayDivision: '1/8' | '3/16' | '1/4';
  swing: number; // 0 to 0.45
  compThreshold: number;
}
