import {
  AudioSampleMeta,
  MasterFxSettings,
  SamplingClip,
  SoundParams,
  SynthEngineType,
  TimelinePlacement,
  TimelineTrack,
} from '../types';

const CHORD_INTERVALS: Record<string, number[]> = {
  none: [0],
  oct: [0, 12],
  fifth: [0, 7, 12],
  minor: [0, 3, 7],
  major: [0, 4, 7],
  min7: [0, 3, 7, 10],
};

function semitonesToRatio(semitones: number, cents = 0): number {
  return Math.pow(2, (semitones + cents / 100) / 12);
}

function makeDriveCurve(amount: number): Float32Array<ArrayBuffer> {
  const k = Math.max(0.001, amount * 90);
  const n = 2049; // odd length so center index maps exactly to x = 0 (zero DC offset)
  const curve = new Float32Array(new ArrayBuffer(n * 4));
  const deg = Math.PI / 180;
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / (n - 1) - 1;
    curve[i] = ((3 + k) * x * 20 * deg) / (Math.PI + k * Math.abs(x));
  }
  return curve;
}

export function computeWaveformPeaks(buffer: AudioBuffer, bars = 64): number[] {
  const ch = buffer.getChannelData(0);
  const blockSize = Math.max(1, Math.floor(ch.length / bars));
  const peaks: number[] = [];
  for (let i = 0; i < bars; i++) {
    let max = 0;
    const start = i * blockSize;
    const end = Math.min(ch.length, start + blockSize);
    for (let j = start; j < end; j++) {
      const v = Math.abs(ch[j]);
      if (v > max) max = v;
    }
    peaks.push(Math.min(1, max));
  }
  return peaks;
}

export function encodeWav(buffer: AudioBuffer): Blob {
  const numChannels = Math.min(2, buffer.numberOfChannels);
  const sampleRate = buffer.sampleRate;
  const length = buffer.length * numChannels * 2;
  const arrayBuffer = new ArrayBuffer(44 + length);
  const view = new DataView(arrayBuffer);

  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + length, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numChannels * 2, true);
  view.setUint16(32, numChannels * 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, length, true);

  const channels: Float32Array[] = [];
  for (let c = 0; c < numChannels; c++) channels.push(buffer.getChannelData(c));

  let offset = 44;
  for (let i = 0; i < buffer.length; i++) {
    for (let c = 0; c < numChannels; c++) {
      const s = Math.max(-1, Math.min(1, channels[c][i]));
      view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      offset += 2;
    }
  }
  return new Blob([arrayBuffer], { type: 'audio/wav' });
}

class ThumbAudioEngine {
  private ctx: AudioContext | null = null;
  private masterBus: GainNode | null = null;
  private masterDrive: WaveShaperNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private masterGain: GainNode | null = null;
  private analyser: AnalyserNode | null = null;

  // Send FX
  private reverbSend: GainNode | null = null;
  private reverbConvolver: ConvolverNode | null = null;
  private reverbReturn: GainNode | null = null;

  private delaySend: GainNode | null = null;
  private delayLeft: DelayNode | null = null;
  private delayRight: DelayNode | null = null;
  private delayFeedback: GainNode | null = null;
  private delayFilter: BiquadFilterNode | null = null;
  private delayReturn: GainNode | null = null;

  private noiseBuffer: AudioBuffer | null = null;
  private mediaDest: MediaStreamAudioDestinationNode | null = null;

  private samples = new Map<string, AudioBuffer>();
  private bpm = 128;
  private fx: MasterFxSettings = {
    volume: 0.85,
    drive: 0.08,
    reverbMix: 0,
    reverbDecay: 1.15,
    delayMix: 0,
    delayFeedback: 0,
    delayDivision: '3/16',
    swing: 0,
    compThreshold: -14,
  };

  private activeRecorder: MediaRecorder | null = null;
  private recorderChunks: Blob[] = [];
  private activeMicStream: MediaStream | null = null;

  private activePadVoices = new Map<
    string,
    Set<{
      voiceInput: GainNode;
      outGain: GainNode;
      finalOut: AudioNode;
      startTimerId: number;
      endTimerId: number;
    }>
  >();
  private activePadListeners = new Set<(activeIds: Set<string>) => void>();

  public subscribeActivePads(listener: (activeIds: Set<string>) => void): () => void {
    this.activePadListeners.add(listener);
    listener(this.getActivePadIds());
    return () => {
      this.activePadListeners.delete(listener);
    };
  }

  public getActivePadIds(): Set<string> {
    const out = new Set<string>();
    this.activePadVoices.forEach((set, padId) => {
      if (set.size > 0) out.add(padId);
    });
    return out;
  }

  private emitActivePads() {
    const snapshot = this.getActivePadIds();
    this.activePadListeners.forEach((fn) => fn(snapshot));
  }

  private resetSendFxBuffers() {
    if (!this.ctx || !this.masterBus) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;

    // Tear down old reverb & delay nodes so ZERO residual tail can ever return
    try {
      this.reverbSend?.disconnect();
      this.reverbConvolver?.disconnect();
      this.reverbReturn?.disconnect();
      this.delaySend?.disconnect();
      this.delayLeft?.disconnect();
      this.delayRight?.disconnect();
      this.delayFilter?.disconnect();
      this.delayFeedback?.disconnect();
      this.delayReturn?.disconnect();
    } catch {
      // ignore
    }

    // Rebuild clean silent reverb bus
    this.reverbSend = ctx.createGain();
    this.reverbConvolver = ctx.createConvolver();
    this.reverbConvolver.buffer = this.createReverbImpulse(ctx, this.fx.reverbDecay);
    this.reverbReturn = ctx.createGain();
    this.reverbReturn.gain.setValueAtTime(this.fx.reverbMix, now);

    this.reverbSend.connect(this.reverbConvolver);
    this.reverbConvolver.connect(this.reverbReturn);
    this.reverbReturn.connect(this.masterBus);

    // Rebuild clean silent ping-pong delay bus
    this.delaySend = ctx.createGain();
    this.delayLeft = ctx.createDelay(2.0);
    this.delayRight = ctx.createDelay(2.0);
    this.delayFeedback = ctx.createGain();
    this.delayFeedback.gain.setValueAtTime(Math.min(0.82, this.fx.delayFeedback), now);
    this.delayFilter = ctx.createBiquadFilter();
    this.delayFilter.type = 'lowpass';
    this.delayFilter.frequency.setValueAtTime(4600, now);
    this.delayReturn = ctx.createGain();
    this.delayReturn.gain.setValueAtTime(this.fx.delayMix, now);

    const merger = ctx.createChannelMerger(2);
    this.delaySend.connect(this.delayLeft);
    this.delayLeft.connect(this.delayRight);
    this.delayRight.connect(this.delayFilter);
    this.delayFilter.connect(this.delayFeedback);
    this.delayFeedback.connect(this.delayLeft);

    this.delayLeft.connect(merger, 0, 0);
    this.delayRight.connect(merger, 0, 1);
    merger.connect(this.delayReturn);
    this.delayReturn.connect(this.masterBus);

    this.updateDelayTimes();
  }

  public stopAll() {
    const padIds = Array.from(this.activePadVoices.keys());
    padIds.forEach((id) => this.stopPad(id));
    this.resetSendFxBuffers();
  }

  public stopPad(padId: string) {
    const ctx = this.ctx;
    const now = ctx?.currentTime ?? 0;
    const set = this.activePadVoices.get(padId);

    if (set && set.size > 0) {
      set.forEach((voice) => {
        window.clearTimeout(voice.startTimerId);
        window.clearTimeout(voice.endTimerId);
        try {
          voice.outGain.gain.cancelScheduledValues(now);
          voice.outGain.gain.setValueAtTime(voice.outGain.gain.value, now);
          voice.outGain.gain.linearRampToValueAtTime(0, now + 0.008);
          window.setTimeout(() => {
            try {
              voice.voiceInput.disconnect();
              voice.outGain.disconnect();
              voice.finalOut.disconnect();
            } catch {
              // already disconnected
            }
          }, 14);
        } catch {
          // ignore if already ended
        }
      });
      set.clear();
      this.activePadVoices.delete(padId);
      this.emitActivePads();
    }

    // Flush the reverb & delay buffers completely so zero echo/reverb tail lingers
    this.resetSendFxBuffers();
  }

  public ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();
      this.initGraph(this.ctx);
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  public getContext(): AudioContext | null {
    return this.ctx;
  }

  public getAnalyser(): AnalyserNode | null {
    return this.analyser;
  }

  public getSampleBuffer(id: string): AudioBuffer | undefined {
    return this.samples.get(id);
  }

  public registerSampleBuffer(id: string, buffer: AudioBuffer): void {
    this.samples.set(id, buffer);
  }

  public deleteSampleBuffer(id: string): void {
    this.samples.delete(id);
  }

  private initGraph(ctx: AudioContext) {
    this.masterBus = ctx.createGain();
    this.masterDrive = ctx.createWaveShaper();
    this.masterDrive.curve = makeDriveCurve(this.fx.drive);
    this.masterDrive.oversample = '2x';

    this.compressor = ctx.createDynamicsCompressor();
    this.compressor.threshold.value = this.fx.compThreshold;
    this.compressor.knee.value = 12;
    this.compressor.ratio.value = 4;
    this.compressor.attack.value = 0.004;
    this.compressor.release.value = 0.14;

    this.masterGain = ctx.createGain();
    this.masterGain.gain.value = this.fx.volume;

    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 512;
    this.analyser.smoothingTimeConstant = 0.82;

    this.mediaDest = ctx.createMediaStreamDestination();

    // Master chain
    this.masterBus.connect(this.masterDrive);
    this.masterDrive.connect(this.compressor);
    this.compressor.connect(this.masterGain);
    this.masterGain.connect(this.analyser);
    this.analyser.connect(ctx.destination);
    this.masterGain.connect(this.mediaDest);

    // Reverb bus
    this.reverbSend = ctx.createGain();
    this.reverbConvolver = ctx.createConvolver();
    this.reverbConvolver.buffer = this.createReverbImpulse(ctx, this.fx.reverbDecay);
    this.reverbReturn = ctx.createGain();
    this.reverbReturn.gain.value = this.fx.reverbMix;

    this.reverbSend.connect(this.reverbConvolver);
    this.reverbConvolver.connect(this.reverbReturn);
    this.reverbReturn.connect(this.masterBus);

    // Ping-Pong Stereo Delay bus
    this.delaySend = ctx.createGain();
    this.delayLeft = ctx.createDelay(2.0);
    this.delayRight = ctx.createDelay(2.0);
    this.delayFeedback = ctx.createGain();
    this.delayFeedback.gain.value = Math.min(0.82, this.fx.delayFeedback);
    this.delayFilter = ctx.createBiquadFilter();
    this.delayFilter.type = 'lowpass';
    this.delayFilter.frequency.value = 4600;
    this.delayReturn = ctx.createGain();
    this.delayReturn.gain.value = this.fx.delayMix;

    const merger = ctx.createChannelMerger(2);
    this.delaySend.connect(this.delayLeft);
    this.delayLeft.connect(this.delayRight);
    this.delayRight.connect(this.delayFilter);
    this.delayFilter.connect(this.delayFeedback);
    this.delayFeedback.connect(this.delayLeft);

    this.delayLeft.connect(merger, 0, 0);
    this.delayRight.connect(merger, 0, 1);
    merger.connect(this.delayReturn);
    this.delayReturn.connect(this.masterBus);

    this.updateDelayTimes();

    // Shared white noise buffer (2 seconds)
    this.noiseBuffer = this.createNoiseBuffer(ctx, 2.0);
  }

  private createNoiseBuffer(ctx: BaseAudioContext, durationSec: number): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * durationSec);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  private createReverbImpulse(ctx: BaseAudioContext, decaySec: number): AudioBuffer {
    const rate = ctx.sampleRate;
    const length = Math.max(rate * 0.25, Math.floor(rate * Math.min(5, decaySec)));
    const impulse = ctx.createBuffer(2, length, rate);
    for (let c = 0; c < 2; c++) {
      const data = impulse.getChannelData(c);
      for (let i = 0; i < length; i++) {
        const t = i / length;
        const env = Math.pow(1 - t, 2.6);
        // Subtle early reflections + smooth tail
        data[i] = (Math.random() * 2 - 1) * env;
      }
    }
    return impulse;
  }

  public setBpm(bpm: number) {
    this.bpm = Math.max(50, Math.min(220, bpm));
    this.updateDelayTimes();
  }

  public setMasterFx(fx: MasterFxSettings) {
    const prevDecay = this.fx.reverbDecay;
    this.fx = { ...fx };
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    this.masterGain?.gain.setTargetAtTime(fx.volume, now, 0.015);
    if (this.masterDrive) {
      this.masterDrive.curve = makeDriveCurve(fx.drive);
    }
    if (this.compressor) {
      this.compressor.threshold.setTargetAtTime(fx.compThreshold, now, 0.02);
    }
    this.reverbReturn?.gain.setTargetAtTime(fx.reverbMix, now, 0.02);
    this.delayReturn?.gain.setTargetAtTime(fx.delayMix, now, 0.02);
    this.delayFeedback?.gain.setTargetAtTime(Math.min(0.82, fx.delayFeedback), now, 0.02);
    if (Math.abs(prevDecay - fx.reverbDecay) > 0.12 && this.reverbConvolver) {
      this.reverbConvolver.buffer = this.createReverbImpulse(this.ctx, fx.reverbDecay);
    }
    this.updateDelayTimes();
  }

  private updateDelayTimes() {
    if (!this.ctx || !this.delayLeft || !this.delayRight) return;
    const beatSec = 60 / this.bpm;
    const mult =
      this.fx.delayDivision === '1/8' ? 0.5 : this.fx.delayDivision === '3/16' ? 0.75 : 1.0;
    const t = Math.max(0.05, Math.min(1.5, beatSec * mult));
    const now = this.ctx.currentTime;
    this.delayLeft.delayTime.setTargetAtTime(t, now, 0.02);
    this.delayRight.delayTime.setTargetAtTime(t * 0.75, now, 0.02);
  }

  public triggerMetronome(accent: boolean, time?: number) {
    const ctx = this.ensureContext();
    const t = time ?? ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(accent ? 1560 : 1040, t);
    g.gain.setValueAtTime(accent ? 0.24 : 0.14, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.04);
    osc.connect(g);
    g.connect(this.masterGain ?? ctx.destination);
    osc.start(t);
    osc.stop(t + 0.045);
  }

  /**
   * Trigger any Thumb Machine sound engine at exact Web Audio time `when`.
   * Works on both real-time AudioContext and OfflineAudioContext for WAV export!
   */
  public triggerSound(
    engine: SynthEngineType,
    params: SoundParams,
    options?: {
      padId?: string;
      time?: number;
      velocity?: number;
      pitchOffset?: number;
      targetCtx?: BaseAudioContext;
      targetMaster?: AudioNode;
      targetReverb?: AudioNode;
      targetDelay?: AudioNode;
      targetNoise?: AudioBuffer;
    }
  ) {
    const ctx = options?.targetCtx ?? this.ensureContext();
    const masterOut = options?.targetMaster ?? this.masterBus ?? ctx.destination;
    const revOut = options?.targetReverb ?? this.reverbSend;
    const delOut = options?.targetDelay ?? this.delaySend;
    const noiseBuf = options?.targetNoise ?? this.noiseBuffer ?? this.createNoiseBuffer(ctx, 2.0);

    const t = Math.max(ctx.currentTime, options?.time ?? ctx.currentTime);
    const vel = Math.max(0.05, Math.min(1.25, options?.velocity ?? 0.92));
    const totalSemis = (params.tune || 0) + (options?.pitchOffset || 0);
    const freq = Math.max(18, params.baseFreq * semitonesToRatio(totalSemis, params.fine || 0));

    // Per-voice channel strip: source -> filter -> drive -> amp -> pan -> (master + sends)
    const voiceInput = ctx.createGain();
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(Math.max(80, Math.min(20000, params.cutoff)), t);
    filter.Q.setValueAtTime(Math.max(0.5, Math.min(24, params.resonance)), t);

    let postFilter: AudioNode = filter;
    if (params.drive > 0.03) {
      const shaper = ctx.createWaveShaper();
      shaper.curve = makeDriveCurve(params.drive);
      filter.connect(shaper);
      postFilter = shaper;
    }

    const outGain = ctx.createGain();
    outGain.gain.setValueAtTime(params.gain * vel, t);

    let finalOut: AudioNode = outGain;
    if (typeof ctx.createStereoPanner === 'function') {
      const panner = ctx.createStereoPanner();
      panner.pan.setValueAtTime(Math.max(-1, Math.min(1, params.pan || 0)), t);
      outGain.connect(panner);
      finalOut = panner;
    }

    voiceInput.connect(filter);
    postFilter.connect(outGain);
    finalOut.connect(masterOut);

    if (revOut && params.reverbSend > 0.01) {
      const rSend = ctx.createGain();
      rSend.gain.setValueAtTime(params.reverbSend, t);
      finalOut.connect(rSend);
      rSend.connect(revOut);
    }
    if (delOut && params.delaySend > 0.01) {
      const dSend = ctx.createGain();
      dSend.gain.setValueAtTime(params.delaySend, t);
      finalOut.connect(dSend);
      dSend.connect(delOut);
    }

    // Track real-time active voice duration for live pad highlighting & per-pad Stop button
    if (options?.padId && !options?.targetCtx) {
      const padId = options.padId;
      let durSec = Math.max(0.08, (params.attack || 0) + (params.decay || 0.25) + 0.05);
      if (engine === 'sample' && params.sampleId) {
        const buf = this.samples.get(params.sampleId);
        if (buf) {
          const rate = semitonesToRatio(totalSemis, params.fine || 0);
          const s0 = Math.max(0, Math.min(0.95, params.sampleStart ?? 0));
          const s1 = Math.max(s0 + 0.02, Math.min(1, params.sampleEnd ?? 1));
          durSec = Math.max(0.06, ((s1 - s0) * buf.duration) / Math.max(0.25, rate));
        }
      }

      const startDelayMs = Math.max(0, (t - ctx.currentTime) * 1000);
      const endDelayMs = startDelayMs + durSec * 1000;

      const voiceEntry = {
        voiceInput,
        outGain,
        finalOut,
        startTimerId: 0,
        endTimerId: 0,
      };

      const activate = () => {
        let set = this.activePadVoices.get(padId);
        if (!set) {
          set = new Set();
          this.activePadVoices.set(padId, set);
        }
        set.add(voiceEntry);
        this.emitActivePads();
      };

      if (startDelayMs <= 4) {
        activate();
      } else {
        voiceEntry.startTimerId = window.setTimeout(activate, startDelayMs);
      }

      voiceEntry.endTimerId = window.setTimeout(() => {
        try {
          voiceEntry.voiceInput.disconnect();
          voiceEntry.outGain.disconnect();
          voiceEntry.finalOut.disconnect();
        } catch {
          // already disconnected
        }
        const set = this.activePadVoices.get(padId);
        if (set) {
          set.delete(voiceEntry);
          if (set.size === 0) this.activePadVoices.delete(padId);
          this.emitActivePads();
        }
      }, endDelayMs);
    }

    switch (engine) {
      case 'kick':
        this.synthKick(ctx, t, freq, params, voiceInput, noiseBuf);
        break;
      case 'snare':
        this.synthSnare(ctx, t, freq, params, voiceInput, noiseBuf);
        break;
      case 'clap':
        this.synthClap(ctx, t, freq, params, voiceInput, noiseBuf);
        break;
      case 'hihat':
        this.synthHiHat(ctx, t, freq, params, voiceInput, noiseBuf, false);
        break;
      case 'cymbal':
        this.synthHiHat(ctx, t, freq, params, voiceInput, noiseBuf, true);
        break;
      case 'tom':
        this.synthTom(ctx, t, freq, params, voiceInput);
        break;
      case 'perc':
        this.synthPerc(ctx, t, freq, params, voiceInput, noiseBuf);
        break;
      case 'techno_acid':
        this.synthTechnoAcid(ctx, t, freq, params, voiceInput, filter);
        break;
      case 'techno_stab':
        this.synthTechnoStab(ctx, t, freq, params, voiceInput, filter);
        break;
      case 'techno_hoover':
        this.synthTechnoHoover(ctx, t, freq, params, voiceInput, filter);
        break;
      case 'techno_fm':
        this.synthTechnoFm(ctx, t, freq, params, voiceInput);
        break;
      case 'wave_pad':
        this.synthWavePad(ctx, t, freq, params, voiceInput, filter);
        break;
      case 'wave_pluck':
        this.synthWavePluck(ctx, t, freq, params, voiceInput, filter);
        break;
      case 'wave_bass':
        this.synthWaveBass(ctx, t, freq, params, voiceInput, filter);
        break;
      case 'wave_bell':
        this.synthWaveBell(ctx, t, freq, params, voiceInput);
        break;
      case 'whistle_gfunk':
        this.synthWhistleGFunk(ctx, t, freq, params, voiceInput);
        break;
      case 'whistle_rave':
        this.synthWhistleRave(ctx, t, freq, params, voiceInput, noiseBuf);
        break;
      case 'whistle_siren':
        this.synthWhistleSiren(ctx, t, freq, params, voiceInput);
        break;
      case 'whistle_slide':
        this.synthWhistleSlide(ctx, t, freq, params, voiceInput, noiseBuf);
        break;
      case 'whistle_chirp':
        this.synthWhistleChirp(ctx, t, freq, params, voiceInput);
        break;
      case 'sample':
        this.synthSample(ctx, t, params, totalSemis, voiceInput);
        break;
    }
  }

  private synthKick(
    ctx: BaseAudioContext,
    t: number,
    freq: number,
    p: SoundParams,
    dest: AudioNode,
    noiseBuf: AudioBuffer
  ) {
    const osc = ctx.createOscillator();
    const env = ctx.createGain();
    osc.type = p.waveform === 'square' ? 'triangle' : p.waveform || 'sine';
    const startFreq = freq * semitonesToRatio(Math.max(4, p.pitchEnv || 28));
    osc.frequency.setValueAtTime(startFreq, t);
    osc.frequency.exponentialRampToValueAtTime(Math.max(22, freq), t + Math.max(0.015, p.pitchDecay));
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, freq * 0.72), t + p.decay);

    env.gain.setValueAtTime(0.001, t);
    env.gain.linearRampToValueAtTime(1.0, t + Math.max(0.001, p.attack));
    env.gain.exponentialRampToValueAtTime(0.0008, t + Math.max(0.08, p.decay));

    osc.connect(env);
    env.connect(dest);
    osc.start(t);
    osc.stop(t + p.decay + 0.05);

    // Beater click transient scaled by tone
    if (p.tone > 0.08) {
      const click = ctx.createBufferSource();
      click.buffer = noiseBuf;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(2200 + p.tone * 2800, t);
      bp.Q.value = 1.4;
      const cg = ctx.createGain();
      cg.gain.setValueAtTime(p.tone * 0.52, t);
      cg.gain.exponentialRampToValueAtTime(0.0005, t + 0.018);
      click.connect(bp);
      bp.connect(cg);
      cg.connect(dest);
      click.start(t);
      click.stop(t + 0.025);
    }
  }

  private synthSnare(
    ctx: BaseAudioContext,
    t: number,
    freq: number,
    p: SoundParams,
    dest: AudioNode,
    noiseBuf: AudioBuffer
  ) {
    // Drum body
    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const bodyEnv = ctx.createGain();
    osc1.type = 'triangle';
    osc2.type = 'sine';
    osc1.frequency.setValueAtTime(freq * semitonesToRatio(p.pitchEnv || 10), t);
    osc1.frequency.exponentialRampToValueAtTime(freq, t + Math.max(0.015, p.pitchDecay));
    osc2.frequency.setValueAtTime(freq * 1.56, t);
    osc2.frequency.exponentialRampToValueAtTime(freq * 1.25, t + 0.05);

    bodyEnv.gain.setValueAtTime(0.75, t);
    bodyEnv.gain.exponentialRampToValueAtTime(0.001, t + Math.min(0.24, p.decay * 0.75));
    osc1.connect(bodyEnv);
    osc2.connect(bodyEnv);
    bodyEnv.connect(dest);
    osc1.start(t);
    osc2.start(t);
    osc1.stop(t + p.decay + 0.04);
    osc2.stop(t + p.decay + 0.04);

    // Snare wire noise burst
    const noise = ctx.createBufferSource();
    noise.buffer = noiseBuf;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.setValueAtTime(1100 + (1 - p.tone) * 1400, t);
    const nEnv = ctx.createGain();
    nEnv.gain.setValueAtTime(Math.max(0.15, p.tone * 0.95), t);
    nEnv.gain.exponentialRampToValueAtTime(0.0008, t + Math.max(0.04, p.decay));
    noise.connect(hp);
    hp.connect(nEnv);
    nEnv.connect(dest);
    noise.start(t);
    noise.stop(t + p.decay + 0.05);
  }

  private synthClap(
    ctx: BaseAudioContext,
    t: number,
    freq: number,
    p: SoundParams,
    dest: AudioNode,
    noiseBuf: AudioBuffer
  ) {
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(Math.max(600, freq), t);
    bp.Q.setValueAtTime(Math.max(1.0, p.resonance), t);
    bp.connect(dest);

    const offsets = [0, 0.011, 0.022, 0.033];
    offsets.forEach((off, i) => {
      const n = ctx.createBufferSource();
      n.buffer = noiseBuf;
      const g = ctx.createGain();
      const isLast = i === offsets.length - 1;
      const dur = isLast ? Math.max(0.08, p.decay) : 0.016;
      g.gain.setValueAtTime(isLast ? 0.92 : 0.78, t + off);
      g.gain.exponentialRampToValueAtTime(0.0008, t + off + dur);
      n.connect(g);
      g.connect(bp);
      n.start(t + off);
      n.stop(t + off + dur + 0.02);
    });
  }

  private synthHiHat(
    ctx: BaseAudioContext,
    t: number,
    freq: number,
    p: SoundParams,
    dest: AudioNode,
    noiseBuf: AudioBuffer,
    isCymbal: boolean
  ) {
    const ratios = [1, 1.342, 1.2312, 1.6532, 1.9523, 2.1523];
    const metalBus = ctx.createGain();
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(isCymbal ? 7400 : 9600, t);
    bp.Q.value = isCymbal ? 0.9 : 1.4;

    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.setValueAtTime(isCymbal ? 4200 : 6200, t);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.001, t);
    env.gain.linearRampToValueAtTime(0.7, t + 0.002);
    env.gain.exponentialRampToValueAtTime(0.0006, t + Math.max(0.025, p.decay));

    metalBus.connect(bp);
    bp.connect(hp);
    hp.connect(env);
    env.connect(dest);

    ratios.forEach((r) => {
      const osc = ctx.createOscillator();
      osc.type = 'square';
      osc.frequency.setValueAtTime(freq * r, t);
      const og = ctx.createGain();
      og.gain.value = (1 - p.tone * 0.45) * 0.19;
      osc.connect(og);
      og.connect(metalBus);
      osc.start(t);
      osc.stop(t + p.decay + 0.04);
    });

    // Crisp noise shimmer
    const n = ctx.createBufferSource();
    n.buffer = noiseBuf;
    const ng = ctx.createGain();
    ng.gain.value = 0.25 + p.tone * 0.65;
    n.connect(ng);
    ng.connect(metalBus);
    n.start(t);
    n.stop(t + p.decay + 0.04);
  }

  private synthTom(
    ctx: BaseAudioContext,
    t: number,
    freq: number,
    p: SoundParams,
    dest: AudioNode
  ) {
    const osc = ctx.createOscillator();
    const overtone = ctx.createOscillator();
    const env = ctx.createGain();
    osc.type = 'sine';
    overtone.type = 'triangle';
    const startF = freq * semitonesToRatio(p.pitchEnv || 12);
    osc.frequency.setValueAtTime(startF, t);
    osc.frequency.exponentialRampToValueAtTime(freq, t + Math.max(0.02, p.pitchDecay));
    overtone.frequency.setValueAtTime(startF * 1.5, t);
    overtone.frequency.exponentialRampToValueAtTime(freq * 1.48, t + Math.max(0.02, p.pitchDecay));

    const overG = ctx.createGain();
    overG.gain.value = p.tone * 0.35;

    env.gain.setValueAtTime(0.95, t);
    env.gain.exponentialRampToValueAtTime(0.0008, t + Math.max(0.06, p.decay));

    osc.connect(env);
    overtone.connect(overG);
    overG.connect(env);
    env.connect(dest);

    osc.start(t);
    overtone.start(t);
    osc.stop(t + p.decay + 0.05);
    overtone.stop(t + p.decay + 0.05);
  }

  private synthPerc(
    ctx: BaseAudioContext,
    t: number,
    freq: number,
    p: SoundParams,
    dest: AudioNode,
    noiseBuf: AudioBuffer
  ) {
    if (p.tone < 0.35) {
      // 808 Cowbell: dual detuned square oscillators through resonant bandpass
      const o1 = ctx.createOscillator();
      const o2 = ctx.createOscillator();
      o1.type = 'square';
      o2.type = 'square';
      o1.frequency.setValueAtTime(freq, t);
      o2.frequency.setValueAtTime(freq * 1.481, t);

      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(freq * 1.35, t);
      bp.Q.value = 3.2;

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.85, t);
      env.gain.exponentialRampToValueAtTime(0.24, t + 0.03);
      env.gain.exponentialRampToValueAtTime(0.0008, t + Math.max(0.06, p.decay));

      o1.connect(bp);
      o2.connect(bp);
      bp.connect(env);
      env.connect(dest);
      o1.start(t);
      o2.start(t);
      o1.stop(t + p.decay + 0.04);
      o2.stop(t + p.decay + 0.04);
    } else if (p.tone < 0.7) {
      // Clave / Woodblock
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq * 1.12, t);
      osc.frequency.exponentialRampToValueAtTime(freq, t + 0.012);
      const env = ctx.createGain();
      env.gain.setValueAtTime(0.95, t);
      env.gain.exponentialRampToValueAtTime(0.0008, t + Math.max(0.03, p.decay));
      osc.connect(env);
      env.connect(dest);
      osc.start(t);
      osc.stop(t + p.decay + 0.03);
    } else {
      // Studio Shaker
      const n = ctx.createBufferSource();
      n.buffer = noiseBuf;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(Math.max(3500, freq), t);
      bp.Q.value = 2.0;
      const env = ctx.createGain();
      env.gain.setValueAtTime(0.001, t);
      env.gain.linearRampToValueAtTime(0.8, t + Math.max(0.008, p.attack));
      env.gain.exponentialRampToValueAtTime(0.0008, t + Math.max(0.04, p.decay));
      n.connect(bp);
      bp.connect(env);
      env.connect(dest);
      n.start(t);
      n.stop(t + p.decay + 0.04);
    }
  }

  // ==================== TECHNO SYNTHS ====================
  private synthTechnoAcid(
    ctx: BaseAudioContext,
    t: number,
    freq: number,
    p: SoundParams,
    dest: AudioNode,
    voiceFilter: BiquadFilterNode
  ) {
    const osc = ctx.createOscillator();
    osc.type = p.waveform === 'sine' ? 'sawtooth' : p.waveform || 'sawtooth';
    if (Math.abs(p.pitchEnv) > 0.1) {
      osc.frequency.setValueAtTime(freq * semitonesToRatio(p.pitchEnv), t);
      osc.frequency.exponentialRampToValueAtTime(freq, t + Math.max(0.02, p.pitchDecay));
    } else {
      osc.frequency.setValueAtTime(freq, t);
    }

    // 24dB-style cascaded resonant filter sweep for authentic 303 squelch!
    const peakCut = Math.min(16000, p.cutoff * (1.8 + p.tone * 6.5));
    const baseCut = Math.max(120, p.cutoff * 0.55);

    const f1 = ctx.createBiquadFilter();
    f1.type = 'lowpass';
    f1.Q.setValueAtTime(Math.min(20, p.resonance * 0.7), t);
    f1.frequency.setValueAtTime(peakCut, t);
    f1.frequency.exponentialRampToValueAtTime(baseCut, t + Math.max(0.04, p.decay * 0.72));

    voiceFilter.frequency.setValueAtTime(peakCut, t);
    voiceFilter.frequency.exponentialRampToValueAtTime(baseCut, t + Math.max(0.04, p.decay * 0.72));

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.001, t);
    env.gain.linearRampToValueAtTime(0.9, t + Math.max(0.002, p.attack));
    env.gain.exponentialRampToValueAtTime(0.0008, t + Math.max(0.08, p.decay));

    osc.connect(f1);
    f1.connect(env);
    env.connect(dest);
    osc.start(t);
    osc.stop(t + p.decay + 0.05);
  }

  private synthTechnoStab(
    ctx: BaseAudioContext,
    t: number,
    freq: number,
    p: SoundParams,
    dest: AudioNode,
    voiceFilter: BiquadFilterNode
  ) {
    const intervals = CHORD_INTERVALS[p.chordType || 'minor'] ?? [0, 3, 7];
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.001, t);
    env.gain.linearRampToValueAtTime(0.75 / Math.sqrt(intervals.length), t + Math.max(0.003, p.attack));
    env.gain.exponentialRampToValueAtTime(0.0008, t + Math.max(0.08, p.decay));
    env.connect(dest);

    voiceFilter.frequency.setValueAtTime(Math.min(16000, p.cutoff * (1.5 + p.tone * 3)), t);
    voiceFilter.frequency.exponentialRampToValueAtTime(Math.max(180, p.cutoff * 0.35), t + Math.max(0.06, p.decay * 0.8));

    intervals.forEach((semi) => {
      [-7, 7].forEach((det) => {
        const osc = ctx.createOscillator();
        osc.type = p.waveform === 'sine' ? 'sawtooth' : p.waveform || 'sawtooth';
        osc.frequency.setValueAtTime(freq * semitonesToRatio(semi, det * (0.4 + p.tone)), t);
        osc.connect(env);
        osc.start(t);
        osc.stop(t + p.decay + 0.06);
      });
    });
  }

  private synthTechnoHoover(
    ctx: BaseAudioContext,
    t: number,
    freq: number,
    p: SoundParams,
    dest: AudioNode,
    voiceFilter: BiquadFilterNode
  ) {
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.001, t);
    env.gain.linearRampToValueAtTime(0.55, t + Math.max(0.01, p.attack));
    env.gain.exponentialRampToValueAtTime(0.001, t + Math.max(0.15, p.decay));
    env.connect(dest);

    voiceFilter.frequency.setValueAtTime(Math.min(14000, p.cutoff * 1.5), t);
    voiceFilter.frequency.exponentialRampToValueAtTime(Math.max(300, p.cutoff * 0.5), t + p.decay);

    const lfo = ctx.createOscillator();
    const lfoGain = ctx.createGain();
    lfo.frequency.setValueAtTime(Math.max(1, p.modRate || 7), t);
    lfoGain.gain.setValueAtTime(14 + p.tone * 28, t);
    lfo.connect(lfoGain);
    lfo.start(t);
    lfo.stop(t + p.decay + 0.08);

    const detunes = [-24, -8, 8, 24];
    const startF = freq * semitonesToRatio(p.pitchEnv || -7);
    detunes.forEach((cents, idx) => {
      const osc = ctx.createOscillator();
      osc.type = idx % 2 === 0 ? 'sawtooth' : 'square';
      const mult = idx === 3 ? 0.5 : 1; // sub layer
      osc.frequency.setValueAtTime(startF * mult, t);
      osc.frequency.exponentialRampToValueAtTime(freq * mult, t + Math.max(0.04, p.pitchDecay));
      osc.detune.setValueAtTime(cents * (0.4 + p.tone), t);
      lfoGain.connect(osc.detune);
      osc.connect(env);
      osc.start(t);
      osc.stop(t + p.decay + 0.08);
    });
  }

  private synthTechnoFm(
    ctx: BaseAudioContext,
    t: number,
    freq: number,
    p: SoundParams,
    dest: AudioNode
  ) {
    const carrier = ctx.createOscillator();
    const mod = ctx.createOscillator();
    const modGain = ctx.createGain();
    const env = ctx.createGain();

    carrier.type = 'sine';
    mod.type = 'triangle';
    carrier.frequency.setValueAtTime(freq * semitonesToRatio(p.pitchEnv || 0), t);
    carrier.frequency.exponentialRampToValueAtTime(freq, t + Math.max(0.02, p.pitchDecay));
    mod.frequency.setValueAtTime(freq * (1.414 + p.tone * 2.1), t);

    modGain.gain.setValueAtTime(freq * (1.5 + p.tone * 6.5), t);
    modGain.gain.exponentialRampToValueAtTime(10, t + Math.max(0.04, p.decay * 0.7));

    env.gain.setValueAtTime(0.001, t);
    env.gain.linearRampToValueAtTime(0.9, t + Math.max(0.002, p.attack));
    env.gain.exponentialRampToValueAtTime(0.0008, t + Math.max(0.06, p.decay));

    mod.connect(modGain);
    modGain.connect(carrier.frequency);
    carrier.connect(env);
    env.connect(dest);

    carrier.start(t);
    mod.start(t);
    carrier.stop(t + p.decay + 0.05);
    mod.stop(t + p.decay + 0.05);
  }

  // ==================== WAVE / SYNTHWAVE SYNTHS ====================
  private synthWavePad(
    ctx: BaseAudioContext,
    t: number,
    freq: number,
    p: SoundParams,
    dest: AudioNode,
    voiceFilter: BiquadFilterNode
  ) {
    const intervals = CHORD_INTERVALS[p.chordType || 'min7'] ?? [0, 3, 7, 10];
    const env = ctx.createGain();
    const att = Math.max(0.02, p.attack);
    const dur = Math.max(0.3, p.decay);
    env.gain.setValueAtTime(0.001, t);
    env.gain.linearRampToValueAtTime(0.55 / Math.sqrt(intervals.length), t + att);
    env.gain.exponentialRampToValueAtTime(0.0008, t + att + dur);
    env.connect(dest);

    // Warm filter swell
    voiceFilter.frequency.setValueAtTime(Math.max(250, p.cutoff * 0.45), t);
    voiceFilter.frequency.exponentialRampToValueAtTime(Math.min(12000, p.cutoff * 1.35), t + att * 1.2);
    voiceFilter.frequency.exponentialRampToValueAtTime(Math.max(250, p.cutoff * 0.5), t + att + dur);

    // Subtle analog chorus LFO
    const lfo = ctx.createOscillator();
    const lfoGain = ctx.createGain();
    lfo.frequency.setValueAtTime(Math.max(0.4, p.modRate || 1.8), t);
    lfoGain.gain.setValueAtTime(8 + p.tone * 14, t);
    lfo.connect(lfoGain);
    lfo.start(t);
    lfo.stop(t + att + dur + 0.1);

    intervals.forEach((semi) => {
      [-9, 9].forEach((det, idx) => {
        const osc = ctx.createOscillator();
        osc.type = idx === 0 ? p.waveform || 'sawtooth' : 'triangle';
        osc.frequency.setValueAtTime(freq * semitonesToRatio(semi), t);
        osc.detune.setValueAtTime(det * (0.4 + p.tone), t);
        lfoGain.connect(osc.detune);
        osc.connect(env);
        osc.start(t);
        osc.stop(t + att + dur + 0.1);
      });
    });
  }

  private synthWavePluck(
    ctx: BaseAudioContext,
    t: number,
    freq: number,
    p: SoundParams,
    dest: AudioNode,
    voiceFilter: BiquadFilterNode
  ) {
    const intervals = CHORD_INTERVALS[p.chordType || 'oct'] ?? [0, 12];
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.001, t);
    env.gain.linearRampToValueAtTime(0.75 / Math.sqrt(intervals.length), t + Math.max(0.002, p.attack));
    env.gain.exponentialRampToValueAtTime(0.0008, t + Math.max(0.08, p.decay));
    env.connect(dest);

    voiceFilter.frequency.setValueAtTime(Math.min(16000, p.cutoff * 2.4), t);
    voiceFilter.frequency.exponentialRampToValueAtTime(Math.max(240, p.cutoff * 0.25), t + Math.max(0.06, p.decay * 0.55));

    intervals.forEach((semi, idx) => {
      [-6, 6].forEach((det) => {
        const osc = ctx.createOscillator();
        osc.type = idx === 0 ? p.waveform || 'sawtooth' : 'triangle';
        osc.frequency.setValueAtTime(freq * semitonesToRatio(semi, det * (0.5 + p.tone)), t);
        osc.connect(env);
        osc.start(t);
        osc.stop(t + p.decay + 0.06);
      });
    });
  }

  private synthWaveBass(
    ctx: BaseAudioContext,
    t: number,
    freq: number,
    p: SoundParams,
    dest: AudioNode,
    voiceFilter: BiquadFilterNode
  ) {
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.001, t);
    env.gain.linearRampToValueAtTime(0.85, t + Math.max(0.005, p.attack));
    env.gain.exponentialRampToValueAtTime(0.0008, t + Math.max(0.12, p.decay));
    env.connect(dest);

    voiceFilter.frequency.setValueAtTime(Math.min(8000, p.cutoff * 1.9), t);
    voiceFilter.frequency.exponentialRampToValueAtTime(Math.max(120, p.cutoff * 0.45), t + p.decay * 0.8);

    // Detuned Reese saws + clean sub sine
    const spread = 8 + p.tone * 22;
    [-spread, spread].forEach((det) => {
      const osc = ctx.createOscillator();
      osc.type = p.waveform === 'sine' ? 'sawtooth' : p.waveform || 'sawtooth';
      osc.frequency.setValueAtTime(freq, t);
      osc.detune.setValueAtTime(det, t);
      osc.connect(env);
      osc.start(t);
      osc.stop(t + p.decay + 0.06);
    });

    const sub = ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(freq, t);
    const subG = ctx.createGain();
    subG.gain.value = 0.55;
    sub.connect(subG);
    subG.connect(env);
    sub.start(t);
    sub.stop(t + p.decay + 0.06);
  }

  private synthWaveBell(
    ctx: BaseAudioContext,
    t: number,
    freq: number,
    p: SoundParams,
    dest: AudioNode
  ) {
    const carrier = ctx.createOscillator();
    const mod = ctx.createOscillator();
    const modGain = ctx.createGain();
    const env = ctx.createGain();

    carrier.type = 'sine';
    mod.type = 'sine';
    carrier.frequency.setValueAtTime(freq, t);
    mod.frequency.setValueAtTime(freq * 3.5, t);

    modGain.gain.setValueAtTime(freq * (1.2 + p.tone * 3.2), t);
    modGain.gain.exponentialRampToValueAtTime(2, t + Math.max(0.1, p.decay * 0.65));

    env.gain.setValueAtTime(0.001, t);
    env.gain.linearRampToValueAtTime(0.82, t + 0.003);
    env.gain.exponentialRampToValueAtTime(0.0006, t + Math.max(0.15, p.decay));

    mod.connect(modGain);
    modGain.connect(carrier.frequency);
    carrier.connect(env);
    env.connect(dest);

    carrier.start(t);
    mod.start(t);
    carrier.stop(t + p.decay + 0.06);
    mod.stop(t + p.decay + 0.06);
  }

  // ==================== GHETTO WHISTLES ====================
  private synthWhistleGFunk(
    ctx: BaseAudioContext,
    t: number,
    freq: number,
    p: SoundParams,
    dest: AudioNode
  ) {
    // Classic West Coast G-Funk / Miami high portamento worm whistle
    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    osc1.type = 'sine';
    osc2.type = 'triangle';

    const startF = freq * semitonesToRatio(p.pitchEnv || -7);
    const glide = Math.max(0.02, p.pitchDecay || 0.16);
    osc1.frequency.setValueAtTime(startF, t);
    osc1.frequency.exponentialRampToValueAtTime(freq, t + glide);
    osc2.frequency.setValueAtTime(startF, t);
    osc2.frequency.exponentialRampToValueAtTime(freq, t + glide);
    osc2.detune.setValueAtTime(6, t);

    // Delayed silky vibrato
    const lfo = ctx.createOscillator();
    const lfoG = ctx.createGain();
    lfo.frequency.setValueAtTime(Math.max(1, p.modRate || 6.2), t);
    lfoG.gain.setValueAtTime(0.001, t);
    lfoG.gain.linearRampToValueAtTime(12 + p.tone * 32, t + glide + 0.08);
    lfo.connect(lfoG);
    lfoG.connect(osc1.detune);
    lfoG.connect(osc2.detune);

    const o2g = ctx.createGain();
    o2g.gain.value = 0.22;

    const env = ctx.createGain();
    const dur = Math.max(0.12, p.decay);
    env.gain.setValueAtTime(0.001, t);
    env.gain.linearRampToValueAtTime(0.72, t + Math.max(0.008, p.attack));
    env.gain.setValueAtTime(0.66, t + dur * 0.65);
    env.gain.exponentialRampToValueAtTime(0.0008, t + dur);

    osc1.connect(env);
    osc2.connect(o2g);
    o2g.connect(env);
    env.connect(dest);

    lfo.start(t);
    osc1.start(t);
    osc2.start(t);
    lfo.stop(t + dur + 0.06);
    osc1.stop(t + dur + 0.06);
    osc2.stop(t + dur + 0.06);
  }

  private synthWhistleRave(
    ctx: BaseAudioContext,
    t: number,
    freq: number,
    p: SoundParams,
    dest: AudioNode,
    noiseBuf: AudioBuffer
  ) {
    // Authentic 90s Ghetto Tech / Detroit / Rave Referee Pea-Whistle!
    // Dual high-freq resonant pipes + 30-40Hz pea-ball AM/FM flutter + breath air hiss
    const dur = Math.max(0.1, p.decay);
    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    osc1.type = 'sine';
    osc2.type = 'triangle';

    const startF = freq * semitonesToRatio(p.pitchEnv || -2);
    osc1.frequency.setValueAtTime(startF, t);
    osc1.frequency.exponentialRampToValueAtTime(freq, t + Math.max(0.02, p.pitchDecay));
    // Classic referee whistle harmonic beating interval (~1.09x)
    osc2.frequency.setValueAtTime(startF * 1.085, t);
    osc2.frequency.exponentialRampToValueAtTime(freq * 1.085, t + Math.max(0.02, p.pitchDecay));

    // Pea-ball flutter LFO (modulates both pitch & amplitude!)
    const trill = ctx.createOscillator();
    trill.type = 'sine';
    trill.frequency.setValueAtTime(Math.max(12, p.modRate || 34), t);

    const fmDepth = ctx.createGain();
    fmDepth.gain.setValueAtTime(freq * (0.018 + p.tone * 0.045), t);
    trill.connect(fmDepth);
    fmDepth.connect(osc1.frequency);
    fmDepth.connect(osc2.frequency);

    const amNode = ctx.createGain();
    amNode.gain.setValueAtTime(0.75, t);
    const amDepth = ctx.createGain();
    amDepth.gain.setValueAtTime(0.22 + p.tone * 0.35, t);
    trill.connect(amDepth);
    amDepth.connect(amNode.gain);

    // Breath air hiss filtered tightly around whistle pitch
    const breath = ctx.createBufferSource();
    breath.buffer = noiseBuf;
    const breathBp = ctx.createBiquadFilter();
    breathBp.type = 'bandpass';
    breathBp.frequency.setValueAtTime(freq * 1.15, t);
    breathBp.Q.value = 5.0;
    const breathG = ctx.createGain();
    breathG.gain.value = 0.25 + p.tone * 0.35;

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.001, t);
    env.gain.linearRampToValueAtTime(0.76, t + Math.max(0.008, p.attack));
    env.gain.setValueAtTime(0.72, t + dur * 0.72);
    env.gain.exponentialRampToValueAtTime(0.0008, t + dur);

    const o2g = ctx.createGain();
    o2g.gain.value = 0.38;

    osc1.connect(amNode);
    osc2.connect(o2g);
    o2g.connect(amNode);
    breath.connect(breathBp);
    breathBp.connect(breathG);
    breathG.connect(amNode);
    amNode.connect(env);
    env.connect(dest);

    trill.start(t);
    osc1.start(t);
    osc2.start(t);
    breath.start(t);
    trill.stop(t + dur + 0.05);
    osc1.stop(t + dur + 0.05);
    osc2.stop(t + dur + 0.05);
    breath.stop(t + dur + 0.05);
  }

  private synthWhistleSiren(
    ctx: BaseAudioContext,
    t: number,
    freq: number,
    p: SoundParams,
    dest: AudioNode
  ) {
    const dur = Math.max(0.15, p.decay);
    const osc = ctx.createOscillator();
    osc.type = p.waveform || 'triangle';
    const startF = freq * semitonesToRatio(p.pitchEnv || -14);
    osc.frequency.setValueAtTime(startF, t);
    osc.frequency.exponentialRampToValueAtTime(freq, t + Math.max(0.05, p.pitchDecay));

    const lfo = ctx.createOscillator();
    const lfoG = ctx.createGain();
    lfo.type = 'sine';
    lfo.frequency.setValueAtTime(Math.max(2, p.modRate || 9.5), t);
    lfoG.gain.setValueAtTime(freq * (0.04 + p.tone * 0.14), t);
    lfo.connect(lfoG);
    lfoG.connect(osc.frequency);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.001, t);
    env.gain.linearRampToValueAtTime(0.72, t + Math.max(0.008, p.attack));
    env.gain.exponentialRampToValueAtTime(0.0008, t + dur);

    osc.connect(env);
    env.connect(dest);
    lfo.start(t);
    osc.start(t);
    lfo.stop(t + dur + 0.06);
    osc.stop(t + dur + 0.06);
  }

  private synthWhistleSlide(
    ctx: BaseAudioContext,
    t: number,
    freq: number,
    p: SoundParams,
    dest: AudioNode,
    noiseBuf: AudioBuffer
  ) {
    const dur = Math.max(0.12, p.decay);
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    const startF = Math.max(120, freq * semitonesToRatio(p.pitchEnv || -14));
    osc.frequency.setValueAtTime(startF, t);
    osc.frequency.exponentialRampToValueAtTime(Math.max(120, freq), t + Math.max(0.04, p.pitchDecay));

    // Soft breathy overtone
    const breath = ctx.createBufferSource();
    breath.buffer = noiseBuf;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(startF * 1.2, t);
    bp.frequency.exponentialRampToValueAtTime(freq * 1.2, t + Math.max(0.04, p.pitchDecay));
    bp.Q.value = 6;
    const bg = ctx.createGain();
    bg.gain.value = 0.15 + p.tone * 0.35;

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.001, t);
    env.gain.linearRampToValueAtTime(0.78, t + Math.max(0.01, p.attack));
    env.gain.setValueAtTime(0.72, t + dur * 0.72);
    env.gain.exponentialRampToValueAtTime(0.0008, t + dur);

    osc.connect(env);
    breath.connect(bp);
    bp.connect(bg);
    bg.connect(env);
    env.connect(dest);

    osc.start(t);
    breath.start(t);
    osc.stop(t + dur + 0.05);
    breath.stop(t + dur + 0.05);
  }

  private synthWhistleChirp(
    ctx: BaseAudioContext,
    t: number,
    freq: number,
    p: SoundParams,
    dest: AudioNode
  ) {
    // Double-chirp club bird whistle
    const dur = Math.max(0.08, p.decay);
    const chirps = [0, dur * 0.42];
    chirps.forEach((off, idx) => {
      const cDur = dur * (idx === 0 ? 0.36 : 0.56);
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      const startF = freq * semitonesToRatio(p.pitchEnv || -8);
      const targetF = idx === 1 ? freq * 1.12 : freq;
      osc.frequency.setValueAtTime(startF, t + off);
      osc.frequency.exponentialRampToValueAtTime(targetF, t + off + cDur * 0.65);

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.001, t + off);
      env.gain.linearRampToValueAtTime(0.78, t + off + 0.006);
      env.gain.exponentialRampToValueAtTime(0.0008, t + off + cDur);

      osc.connect(env);
      env.connect(dest);
      osc.start(t + off);
      osc.stop(t + off + cDur + 0.03);
    });
  }

  private synthSample(
    ctx: BaseAudioContext,
    t: number,
    p: SoundParams,
    totalSemis: number,
    dest: AudioNode
  ) {
    if (!p.sampleId) return;
    const buffer = this.samples.get(p.sampleId);
    if (!buffer) return;

    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const rate = semitonesToRatio(totalSemis, p.fine || 0);
    src.playbackRate.setValueAtTime(Math.max(0.25, Math.min(4, rate)), t);

    const startRatio = Math.max(0, Math.min(0.95, p.sampleStart ?? 0));
    const endRatio = Math.max(startRatio + 0.02, Math.min(1, p.sampleEnd ?? 1));
    const offset = startRatio * buffer.duration;
    const playDur = Math.max(0.03, ((endRatio - startRatio) * buffer.duration) / rate);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.001, t);
    env.gain.linearRampToValueAtTime(1.0, t + Math.min(0.02, Math.max(0.002, p.attack)));
    env.gain.setValueAtTime(1.0, t + Math.max(0.02, playDur - 0.018));
    env.gain.exponentialRampToValueAtTime(0.0008, t + playDur);

    src.connect(env);
    env.connect(dest);
    src.start(t, offset, (endRatio - startRatio) * buffer.duration);
  }

  // ==================== AUDIO RECORDING (RESAMPLE / MIC / UPLOAD) ====================
  public async startAudioCapture(source: 'resample' | 'mic'): Promise<void> {
    const ctx = this.ensureContext();
    let stream: MediaStream;
    if (source === 'resample') {
      if (!this.mediaDest) throw new Error('Audio resample bus unavailable');
      stream = this.mediaDest.stream;
    } else {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      this.activeMicStream = stream;
    }

    this.recorderChunks = [];
    const recorder = new MediaRecorder(stream);
    this.activeRecorder = recorder;
    recorder.ondataavailable = (ev) => {
      if (ev.data.size > 0) this.recorderChunks.push(ev.data);
    };
    recorder.start(50);
    void ctx;
  }

  public async stopAudioCapture(
    name: string,
    source: 'resample' | 'mic'
  ): Promise<AudioSampleMeta | null> {
    const recorder = this.activeRecorder;
    if (!recorder) return null;

    const blob: Blob = await new Promise((resolve) => {
      recorder.onstop = () => {
        resolve(new Blob(this.recorderChunks, { type: recorder.mimeType || 'audio/webm' }));
      };
      recorder.stop();
    });

    this.activeRecorder = null;
    if (this.activeMicStream) {
      this.activeMicStream.getTracks().forEach((tr) => tr.stop());
      this.activeMicStream = null;
    }

    if (blob.size === 0) return null;
    const ctx = this.ensureContext();
    const arrayBuf = await blob.arrayBuffer();
    const decoded = await ctx.decodeAudioData(arrayBuf.slice(0));
    const id = `smp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    this.samples.set(id, decoded);

    return {
      id,
      name,
      durationSec: decoded.duration,
      peaks: computeWaveformPeaks(decoded, 64),
      source,
      createdAt: Date.now(),
    };
  }

  public async importAudioFile(file: File): Promise<AudioSampleMeta> {
    const ctx = this.ensureContext();
    const arrayBuf = await file.arrayBuffer();
    const decoded = await ctx.decodeAudioData(arrayBuf.slice(0));
    const id = `smp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    this.samples.set(id, decoded);
    return {
      id,
      name: file.name.replace(/\.[^.]+$/, ''),
      durationSec: decoded.duration,
      peaks: computeWaveformPeaks(decoded, 64),
      source: 'upload',
      createdAt: Date.now(),
    };
  }

  /**
   * Render the arranged Song Timeline offline to a studio-quality stereo WAV file!
   */
  public async renderSongToWav(
    bpm: number,
    totalBeats: number,
    tracks: TimelineTrack[],
    placements: TimelinePlacement[],
    clips: SamplingClip[]
  ): Promise<Blob> {
    const beatSec = 60 / bpm;
    const tailSec = 2.0;
    const durationSec = Math.max(4, totalBeats * beatSec + tailSec);
    const sampleRate = 44100;
    const offline = new OfflineAudioContext(2, Math.ceil(durationSec * sampleRate), sampleRate);

    const masterBus = offline.createGain();
    const drive = offline.createWaveShaper();
    drive.curve = makeDriveCurve(this.fx.drive);
    const comp = offline.createDynamicsCompressor();
    comp.threshold.value = this.fx.compThreshold;
    comp.ratio.value = 4;
    const masterGain = offline.createGain();
    masterGain.gain.value = this.fx.volume;

    masterBus.connect(drive);
    drive.connect(comp);
    comp.connect(masterGain);
    masterGain.connect(offline.destination);

    // Offline Reverb
    const revSend = offline.createGain();
    const revConv = offline.createConvolver();
    revConv.buffer = this.createReverbImpulse(offline, this.fx.reverbDecay);
    const revRet = offline.createGain();
    revRet.gain.value = this.fx.reverbMix;
    revSend.connect(revConv);
    revConv.connect(revRet);
    revRet.connect(masterBus);

    // Offline Delay
    const delSend = offline.createGain();
    const dL = offline.createDelay(2.0);
    const dR = offline.createDelay(2.0);
    const mult = this.fx.delayDivision === '1/8' ? 0.5 : this.fx.delayDivision === '3/16' ? 0.75 : 1.0;
    dL.delayTime.value = beatSec * mult;
    dR.delayTime.value = beatSec * mult * 0.75;
    const fb = offline.createGain();
    fb.gain.value = Math.min(0.8, this.fx.delayFeedback);
    const delRet = offline.createGain();
    delRet.gain.value = this.fx.delayMix;
    delSend.connect(dL);
    dL.connect(dR);
    dR.connect(fb);
    fb.connect(dL);
    dL.connect(delRet);
    dR.connect(delRet);
    delRet.connect(masterBus);

    const noiseBuf = this.createNoiseBuffer(offline, 2.0);
    const anySolo = tracks.some((tr) => tr.solo);

    placements.forEach((pl) => {
      const track = tracks.find((tr) => tr.id === pl.trackId);
      if (!track) return;
      if (track.muted) return;
      if (anySolo && !track.solo) return;

      const clip = clips.find((c) => c.id === pl.clipId);
      if (!clip) return;

      const clipBeats = Math.max(0.25, clip.bars * 4);
      const loops = Math.ceil(pl.lengthBeats / clipBeats);

      for (let loopIdx = 0; loopIdx < loops; loopIdx++) {
        const loopStartBeat = pl.startBeat + loopIdx * clipBeats;
        const maxBeat = pl.startBeat + pl.lengthBeats;

        if (clip.kind === 'audio' && clip.audioSampleId) {
          const buf = this.samples.get(clip.audioSampleId);
          if (buf && loopStartBeat < maxBeat) {
            const startTime = loopStartBeat * beatSec;
            const availSec = (maxBeat - loopStartBeat) * beatSec;
            const src = offline.createBufferSource();
            src.buffer = buf;
            const rate = semitonesToRatio(pl.pitchOffset || 0);
            src.playbackRate.value = rate;
            const g = offline.createGain();
            g.gain.value = track.volume * pl.gain;
            src.connect(g);
            g.connect(masterBus);
            src.start(startTime, 0, Math.min(buf.duration, availSec * rate));
          }
        } else if (clip.events) {
          const stepsPerBeat = (clip.stepsPerBar || 16) / 4;
          clip.events.forEach((evt) => {
            const evtBeat = loopStartBeat + evt.step / stepsPerBeat;
            if (evtBeat >= maxBeat - 0.001) return;
            const stepIn16th = Math.round(evt.step * 2) % 2;
            const swingDelay = stepIn16th === 1 ? this.fx.swing * (beatSec / 4) : 0;
            this.triggerSound(evt.engine, evt.params, {
              time: evtBeat * beatSec + swingDelay,
              velocity: evt.velocity * track.volume * pl.gain,
              pitchOffset: (evt.pitchOffset || 0) + (pl.pitchOffset || 0),
              targetCtx: offline,
              targetMaster: masterBus,
              targetReverb: revSend,
              targetDelay: delSend,
              targetNoise: noiseBuf,
            });
          });
        }
      }
    });

    const rendered = await offline.startRendering();
    return encodeWav(rendered);
  }
}

export const audioEngine = new ThumbAudioEngine();
