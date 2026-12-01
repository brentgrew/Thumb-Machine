import React, { useEffect, useRef, useState } from 'react';
import {
  AudioWaveform,
  Circle,
  Disc,
  Mic,
  Play,
  Plus,
  Sparkles,
  Square,
  Trash2,
  Upload,
  Wand2,
} from 'lucide-react';
import { AudioSampleMeta, PadConfig, PatternEvent, SamplingClip } from '../types';
import { audioEngine } from '../audio/engine';

interface SamplerStudioProps {
  pads: PadConfig[];
  bpm: number;
  swing: number;
  metronomeOn: boolean;
  samplings: SamplingClip[];
  onTriggerPad: (pad: PadConfig, velocity?: number) => void;
  onSaveSampling: (clip: SamplingClip, alsoInsertToTimeline?: boolean) => void;
  onRegisterAudioSample: (meta: AudioSampleMeta, alsoInsertToTimeline?: boolean) => void;
  onPreviewSampling: (clip: SamplingClip) => void;
  onDeleteSampling: (clipId: string) => void;
  livePadHitRef: React.MutableRefObject<((pad: PadConfig, velocity: number) => void) | null>;
}

interface StepCell {
  velocity: number; // 0 = off, 0.55 = soft, 0.85 = med, 1.0 = accent
  pitchOffset: number; // semitones (-12 to +24)
}

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const PIANO_ROLL_OFFSETS = Array.from({ length: 25 }, (_, i) => 12 - i); // +12 down to -12

function formatSemitoneNote(offset: number): string {
  const idx = ((offset % 12) + 12) % 12;
  const octShift = Math.floor(offset / 12);
  const name = NOTE_NAMES[idx];
  return octShift === 0 ? name : `${name}${octShift > 0 ? `+${octShift}` : octShift}`;
}

function isBlackKey(offset: number): boolean {
  const idx = ((offset % 12) + 12) % 12;
  return idx === 1 || idx === 3 || idx === 6 || idx === 8 || idx === 10;
}

export const SamplerStudio: React.FC<SamplerStudioProps> = ({
  pads,
  bpm,
  swing,
  metronomeOn,
  samplings,
  onTriggerPad,
  onSaveSampling,
  onRegisterAudioSample,
  onPreviewSampling,
  onDeleteSampling,
  livePadHitRef,
}) => {
  const [bars, setBars] = useState<number>(1);
  const totalSteps = Math.round(bars * 16);

  // grid[padId][step] = StepCell
  const [grid, setGrid] = useState<Record<string, Record<number, StepCell>>>({});
  const [clipName, setClipName] = useState('My Custom Loop');
  const [isPlaying, setIsPlaying] = useState(false);
  const [isRecordingSteps, setIsRecordingSteps] = useState(false);
  const [currentStep, setCurrentStep] = useState(-1);
  const [pitchEditMode, setPitchEditMode] = useState(false);
  const [pianoRollPadId, setPianoRollPadId] = useState<string | null>(null);

  // Audio capture states
  const [captureMode, setCaptureMode] = useState<'none' | 'resample' | 'mic'>('none');
  const [captureTimer, setCaptureTimer] = useState(0);
  const [captureStatus, setCaptureStatus] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Keep refs for tight Web Audio lookahead scheduler
  const gridRef = useRef(grid);
  gridRef.current = grid;
  const padsRef = useRef(pads);
  padsRef.current = pads;
  const bpmRef = useRef(bpm);
  bpmRef.current = bpm;
  const swingRef = useRef(swing);
  swingRef.current = swing;
  const metroRef = useRef(metronomeOn);
  metroRef.current = metronomeOn;
  const totalStepsRef = useRef(totalSteps);
  totalStepsRef.current = totalSteps;
  const stepRef = useRef(0);
  const isPlayingRef = useRef(isPlaying);
  isPlayingRef.current = isPlaying;
  const isRecordingRef = useRef(isRecordingSteps);
  isRecordingRef.current = isRecordingSteps;

  // Hook live pad strikes into step recording when REC is active!
  useEffect(() => {
    livePadHitRef.current = (pad: PadConfig, velocity: number) => {
      if (!isPlayingRef.current || !isRecordingRef.current) return;
      const step = Math.max(0, Math.min(totalStepsRef.current - 1, stepRef.current));
      setGrid((prev) => ({
        ...prev,
        [pad.id]: {
          ...(prev[pad.id] ?? {}),
          [step]: { velocity: Math.max(0.6, Math.min(1, velocity)), pitchOffset: 0 },
        },
      }));
    };
    return () => {
      livePadHitRef.current = null;
    };
  }, [livePadHitRef]);

  // Lookahead scheduler for pattern preview & live recording
  useEffect(() => {
    if (!isPlaying) {
      setCurrentStep(-1);
      return;
    }

    const ctx = audioEngine.ensureContext();
    let nextStepTime = ctx.currentTime + 0.04;
    let schedStep = 0;

    const timer = window.setInterval(() => {
      const lookahead = 0.11;
      while (nextStepTime < ctx.currentTime + lookahead) {
        const s = schedStep % totalStepsRef.current;
        const stepDur = 60 / bpmRef.current / 4;
        const swingOffset = s % 2 === 1 ? swingRef.current * stepDur : 0;
        const fireTime = nextStepTime + swingOffset;

        if (metroRef.current && s % 4 === 0) {
          audioEngine.triggerMetronome(s % 16 === 0, fireTime);
        }

        const currentGrid = gridRef.current;
        padsRef.current.forEach((pad) => {
          if (pad.muted) return;
          const cell = currentGrid[pad.id]?.[s];
          if (cell && cell.velocity > 0) {
            audioEngine.triggerSound(pad.engine, pad.params, {
              padId: pad.id,
              time: fireTime,
              velocity: cell.velocity,
              pitchOffset: cell.pitchOffset,
            });
          }
        });

        const visualStep = s;
        const delayMs = Math.max(0, (fireTime - ctx.currentTime) * 1000);
        window.setTimeout(() => {
          if (isPlayingRef.current) {
            stepRef.current = visualStep;
            setCurrentStep(visualStep);
          }
        }, delayMs);

        nextStepTime += stepDur;
        schedStep++;
      }
    }, 25);

    return () => window.clearInterval(timer);
  }, [isPlaying]);

  // Capture duration stopwatch
  useEffect(() => {
    if (captureMode === 'none') {
      setCaptureTimer(0);
      return;
    }
    const started = Date.now();
    const id = window.setInterval(() => {
      setCaptureTimer((Date.now() - started) / 1000);
    }, 100);
    return () => window.clearInterval(id);
  }, [captureMode]);

  const toggleCell = (pad: PadConfig, step: number, shiftKey: boolean) => {
    setGrid((prev) => {
      const row = { ...(prev[pad.id] ?? {}) };
      const existing = row[step];
      if (pitchEditMode && existing) {
        const nextPitch = existing.pitchOffset >= 12 ? -12 : existing.pitchOffset + 1;
        row[step] = { ...existing, pitchOffset: nextPitch };
        audioEngine.triggerSound(pad.engine, pad.params, {
          padId: pad.id,
          velocity: existing.velocity,
          pitchOffset: nextPitch,
        });
      } else if (!existing) {
        row[step] = { velocity: shiftKey ? 1.0 : 0.85, pitchOffset: 0 };
        onTriggerPad(pad, shiftKey ? 1.0 : 0.85);
      } else if (shiftKey) {
        // Cycle velocity: 0.85 -> 1.0 -> 0.5
        const nextVel = existing.velocity < 0.95 ? 1.0 : 0.52;
        row[step] = { ...existing, velocity: nextVel };
      } else {
        delete row[step];
      }
      return { ...prev, [pad.id]: row };
    });
  };

  const nudgeStepPitch = (pad: PadConfig, step: number, delta: number) => {
    setGrid((prev) => {
      const row = { ...(prev[pad.id] ?? {}) };
      const existing = row[step];
      if (!existing) return prev;
      const nextPitch = Math.max(-12, Math.min(24, existing.pitchOffset + delta));
      row[step] = { ...existing, pitchOffset: nextPitch };
      audioEngine.triggerSound(pad.engine, pad.params, {
        padId: pad.id,
        velocity: existing.velocity,
        pitchOffset: nextPitch,
      });
      return { ...prev, [pad.id]: row };
    });
  };

  const setPianoRollNote = (pad: PadConfig, step: number, pitchOffset: number) => {
    setGrid((prev) => {
      const row = { ...(prev[pad.id] ?? {}) };
      const existing = row[step];
      if (existing && existing.pitchOffset === pitchOffset) {
        delete row[step];
      } else {
        row[step] = { velocity: existing?.velocity ?? 0.9, pitchOffset };
        audioEngine.triggerSound(pad.engine, pad.params, {
          padId: pad.id,
          velocity: 0.9,
          pitchOffset,
        });
      }
      return { ...prev, [pad.id]: row };
    });
  };

  const generateQuickGroove = (style: 'techno' | 'electro' | 'whistle') => {
    const next: Record<string, Record<number, StepCell>> = {};
    const findBy = (pred: (p: PadConfig) => boolean) => pads.find(pred);
    const kick = findBy((p) => p.engine === 'kick') ?? pads[0];
    const snare = findBy((p) => p.engine === 'snare' || p.engine === 'clap') ?? pads[1];
    const hat = findBy((p) => p.engine === 'hihat') ?? pads[2];
    const synth =
      findBy((p) => p.category === 'techno' || p.category === 'wave') ?? pads[3];
    const whistle = findBy((p) => p.category === 'whistles') ?? pads[0];

    const put = (pad: PadConfig | undefined, steps: number[], vel = 0.88, pitches?: number[]) => {
      if (!pad) return;
      next[pad.id] = next[pad.id] ?? {};
      steps.forEach((s, i) => {
        if (s < totalSteps) {
          next[pad.id][s] = { velocity: vel, pitchOffset: pitches ? pitches[i % pitches.length] : 0 };
        }
      });
    };

    if (style === 'techno') {
      put(kick, [0, 4, 8, 12, 16, 20, 24, 28], 1.0);
      put(snare, [4, 12, 20, 28], 0.88);
      put(hat, [2, 6, 10, 14, 15, 18, 22, 26, 30, 31], 0.72);
      put(synth, [0, 3, 6, 8, 11, 14, 16, 19, 22, 24, 27, 30], 0.85, [0, 0, 3, 7, 5, 10]);
      setClipName('Berlin Acid Loop');
    } else if (style === 'electro') {
      put(kick, [0, 6, 10, 16, 22, 26], 1.0);
      put(snare, [4, 12, 20, 28], 0.92);
      put(hat, [0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 26, 28, 30], 0.65);
      put(synth, [0, 6, 12, 16, 22, 28], 0.86, [0, 5, 7]);
      setClipName('Miami Electro Bounce');
    } else {
      put(whistle, [0, 3, 6, 8, 12, 14, 16, 19, 24, 28], 0.9, [0, 2, 0, 5, 3, 0]);
      put(snare, [4, 12, 20, 28], 0.82);
      setClipName('Ghetto Whistle Riff');
    }
    setGrid(next);
  };

  const buildSamplingFromGrid = (): SamplingClip | null => {
    const events: PatternEvent[] = [];
    pads.forEach((pad) => {
      const row = grid[pad.id];
      if (!row) return;
      Object.entries(row).forEach(([stepStr, cell]) => {
        const step = Number(stepStr);
        if (step < totalSteps && cell.velocity > 0) {
          events.push({
            id: `ev-${pad.id}-${step}-${Math.random().toString(36).slice(2, 6)}`,
            padId: pad.id,
            presetId: pad.presetId,
            engine: pad.engine,
            params: { ...pad.params },
            label: pad.label,
            color: pad.color,
            step,
            velocity: cell.velocity,
            pitchOffset: cell.pitchOffset,
          });
        }
      });
    });

    if (events.length === 0) return null;
    const dominantColor = events[0].color || '#ff5c28';
    return {
      id: `clip-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: clipName.trim() || `Sampling ${samplings.length + 1}`,
      kind: 'pattern',
      bars,
      stepsPerBar: 16,
      color: dominantColor,
      events,
      createdAt: Date.now(),
    };
  };

  const handleSavePattern = (alsoInsert: boolean) => {
    const clip = buildSamplingFromGrid();
    if (!clip) {
      setCaptureStatus('Add at least one step or record a hit first!');
      window.setTimeout(() => setCaptureStatus(null), 2200);
      return;
    }
    onSaveSampling(clip, alsoInsert);
    setCaptureStatus(
      alsoInsert
        ? `Saved "${clip.name}" & inserted on Music Sheet!`
        : `Saved "${clip.name}" to your Sampling Bin!`
    );
    window.setTimeout(() => setCaptureStatus(null), 2600);
  };

  const handleToggleAudioCapture = async (mode: 'resample' | 'mic') => {
    if (captureMode === mode) {
      try {
        const meta = await audioEngine.stopAudioCapture(
          clipName.trim() || (mode === 'resample' ? 'Live Resample' : 'Mic Recording'),
          mode
        );
        setCaptureMode('none');
        if (meta) {
          onRegisterAudioSample(meta, true);
          setCaptureStatus(`Captured "${meta.name}" (${meta.durationSec.toFixed(1)}s) & added to Sheet!`);
          window.setTimeout(() => setCaptureStatus(null), 3000);
        }
      } catch (err) {
        setCaptureMode('none');
        setCaptureStatus(`Capture failed: ${(err as Error).message}`);
      }
      return;
    }

    try {
      await audioEngine.startAudioCapture(mode);
      setCaptureMode(mode);
      setCaptureStatus(
        mode === 'resample'
          ? 'Resampling machine output — tap pads or hit Play, then click Stop!'
          : 'Recording microphone — perform now, then click Stop!'
      );
    } catch (err) {
      setCaptureStatus(`Could not start ${mode}: ${(err as Error).message}`);
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const meta = await audioEngine.importAudioFile(file);
      onRegisterAudioSample(meta, false);
      setCaptureStatus(`Imported "${meta.name}" (${meta.durationSec.toFixed(1)}s) to Sampling Bin!`);
      window.setTimeout(() => setCaptureStatus(null), 3000);
    } catch {
      setCaptureStatus('Could not decode audio file. Please use WAV, MP3, or OGG.');
    }
    e.target.value = '';
  };

  const activeStepCount = Object.values(grid).reduce(
    (acc, row) => acc + Object.keys(row).filter((s) => Number(s) < totalSteps).length,
    0
  );

  return (
    <div className="sampler-workspace">
      {/* Top Pattern Sequencer / Sampling Creator */}
      <section className="panel sampler-main-panel">
        <div className="panel-toolbar">
          <div className="toolbar-left">
            <div className="panel-heading">
              <AudioWaveform size={15} />
              <span>SAMPLING STUDIO &amp; STEP SEQUENCER</span>
            </div>

            <button
              className={`btn-transport ${isPlaying ? 'is-playing' : ''}`}
              onClick={() => setIsPlaying((p) => !p)}
            >
              {isPlaying ? <Square size={13} /> : <Play size={13} />}
              {isPlaying ? 'Stop Loop' : 'Play Loop'}
            </button>

            <button
              className={`btn-transport btn-rec ${isRecordingSteps ? 'is-recording' : ''}`}
              onClick={() => {
                if (!isRecordingSteps && !isPlaying) setIsPlaying(true);
                setIsRecordingSteps((r) => !r);
              }}
              title="Record live pad taps (keyboard or clicks) directly into this sampling"
            >
              <Circle size={12} fill="currentColor" />
              {isRecordingSteps ? 'Rec Live Pads: ON' : 'Rec Live Pads'}
            </button>
          </div>

          <div className="toolbar-right">
            <div className="seg-group">
              {[0.5, 1, 2].map((b) => (
                <button
                  key={b}
                  className={bars === b ? 'active' : ''}
                  onClick={() => setBars(b)}
                >
                  {b === 0.5 ? '½ Bar' : `${b} Bar${b > 1 ? 's' : ''}`}
                </button>
              ))}
            </div>

            <button
              className={`btn-chip ${pitchEditMode ? 'btn-accent' : ''}`}
              onClick={() => setPitchEditMode((v) => !v)}
              title="Click active steps to shift pitch in semitones"
            >
              Pitch Steps {pitchEditMode ? 'ON' : 'OFF'}
            </button>

            <button
              className="btn-chip"
              onClick={() => generateQuickGroove('techno')}
              title="Fill a 909 Techno + Acid groove"
            >
              <Wand2 size={12} /> Techno
            </button>
            <button
              className="btn-chip"
              onClick={() => generateQuickGroove('electro')}
              title="Fill an Electro / Miami Bass groove"
            >
              <Sparkles size={12} /> Electro
            </button>
            <button
              className="btn-chip"
              onClick={() => generateQuickGroove('whistle')}
              title="Fill a Ghetto Whistle hook"
            >
              Whistle Hook
            </button>
            <button
              className="btn-chip btn-chip-dim"
              onClick={() => setGrid({})}
              title="Clear all steps"
            >
              <Trash2 size={12} /> Clear
            </button>
          </div>
        </div>

        {/* Save / Capture Control Strip */}
        <div className="sampler-action-strip">
          <div className="sampling-name-group">
            <span className="strip-label">SAMPLING NAME</span>
            <input
              type="text"
              value={clipName}
              onChange={(e) => setClipName(e.target.value)}
              placeholder="Name your small sampling..."
            />
            <span className="step-counter">{activeStepCount} notes</span>
            <button
              className="btn-primary-sm"
              onClick={() => handleSavePattern(false)}
              title="Save this loop into your Sampling Bin"
            >
              <Plus size={14} /> Save Sampling
            </button>
            <button
              className="btn-cyan-sm"
              onClick={() => handleSavePattern(true)}
              title="Save sampling AND drop it onto the Music Sheet timeline"
            >
              Save &amp; Add to Sheet
            </button>
          </div>

          <div className="audio-capture-group">
            <button
              className={`btn-capture ${captureMode === 'resample' ? 'is-live' : ''}`}
              onClick={() => handleToggleAudioCapture('resample')}
              title="Record live audio coming out of Thumb Machine into an audio sampling"
            >
              <Disc size={13} />
              {captureMode === 'resample'
                ? `Stop Resample (${captureTimer.toFixed(1)}s)`
                : 'Resample Live Audio'}
            </button>
            <button
              className={`btn-capture ${captureMode === 'mic' ? 'is-live' : ''}`}
              onClick={() => handleToggleAudioCapture('mic')}
              title="Record vocals, beatbox, or live whistles from your microphone"
            >
              <Mic size={13} />
              {captureMode === 'mic' ? `Stop Mic (${captureTimer.toFixed(1)}s)` : 'Record Mic'}
            </button>
            <button
              className="btn-capture"
              onClick={() => fileInputRef.current?.click()}
              title="Import a WAV / MP3 sample"
            >
              <Upload size={13} /> Import Audio
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="audio/*"
              hidden
              onChange={handleFileUpload}
            />
          </div>
        </div>

        {captureStatus && <div className="status-toast-inline">{captureStatus}</div>}

        {/* Step Sequencer Matrix */}
        <div className="sequencer-scroll">
          <div
            className="seq-header-row"
            style={{
              gridTemplateColumns: `170px repeat(${totalSteps}, minmax(26px, 1fr))`,
            }}
          >
            <div className="seq-lane-head-spacer">PAD / INSTRUMENT</div>
            {Array.from({ length: totalSteps }, (_, s) => (
              <div
                key={s}
                className={`seq-step-num ${s % 4 === 0 ? 'is-beat' : ''} ${
                  currentStep === s ? 'is-now' : ''
                }`}
              >
                {s % 4 === 0 ? `${Math.floor(s / 4) + 1}` : '·'}
              </div>
            ))}
          </div>

          {pads.map((pad) => {
            const row = grid[pad.id] ?? {};
            return (
              <div
                key={pad.id}
                className="seq-row"
                style={{
                  gridTemplateColumns: `170px repeat(${totalSteps}, minmax(26px, 1fr))`,
                }}
              >
                <div className="seq-lane-label-wrap">
                  <button
                    className="seq-lane-label"
                    onClick={() => onTriggerPad(pad, 0.92)}
                    title={`Click to audition ${pad.label}`}
                  >
                    <span className="lane-dot" style={{ background: pad.color }} />
                    <span className="lane-name">{pad.label}</span>
                  </button>
                  <button
                    className={`seq-piano-btn ${pianoRollPadId === pad.id ? 'active' : ''}`}
                    onClick={() =>
                      setPianoRollPadId((curr) => (curr === pad.id ? null : pad.id))
                    }
                    title={`Open Piano Roll to set musical notes for ${pad.label}`}
                  >
                    Notes
                  </button>
                </div>

                {Array.from({ length: totalSteps }, (_, s) => {
                  const cell = row[s];
                  const isDownbeat = s % 4 === 0;
                  const isNow = currentStep === s;
                  return (
                    <button
                      key={s}
                      className={`seq-cell ${isDownbeat ? 'is-beat' : ''} ${
                        cell ? 'is-on' : ''
                      } ${isNow ? 'is-now' : ''}`}
                      style={
                        cell
                          ? ({
                              '--cell-color': pad.color,
                              opacity: 0.45 + cell.velocity * 0.55,
                            } as React.CSSProperties)
                          : undefined
                      }
                      onClick={(e) => toggleCell(pad, s, e.shiftKey)}
                      onWheel={(e) => {
                        if (!cell) return;
                        e.preventDefault();
                        nudgeStepPitch(pad, s, e.deltaY < 0 ? 1 : -1);
                      }}
                      title={
                        cell
                          ? `Step ${s + 1} · Note ${formatSemitoneNote(cell.pitchOffset)} (${
                              cell.pitchOffset >= 0 ? `+${cell.pitchOffset}` : cell.pitchOffset
                            }st) · Scroll wheel to change pitch`
                          : `Add ${pad.label} on step ${s + 1}`
                      }
                    >
                      {cell && cell.pitchOffset !== 0 ? (
                        <span className="step-pitch-tag">
                          {formatSemitoneNote(cell.pitchOffset)}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            );
          })}
        </div>

        {/* Interactive 2-Octave Piano Roll Drawer for setting exact musical notes */}
        {pianoRollPadId && (() => {
          const activePad = pads.find((p) => p.id === pianoRollPadId);
          if (!activePad) return null;
          const padRow = grid[activePad.id] ?? {};
          return (
            <div className="piano-roll-drawer">
              <div className="piano-roll-header">
                <div className="panel-heading">
                  <span className="lane-dot" style={{ background: activePad.color }} />
                  <span>PIANO ROLL — {activePad.label}</span>
                  <span className="muted-meta">
                    Click any grid cell to place/move a note · Click keys on left to preview
                  </span>
                </div>
                <button
                  className="btn-chip"
                  onClick={() => setPianoRollPadId(null)}
                >
                  Close Piano Roll
                </button>
              </div>
              <div className="piano-roll-scroll">
                {PIANO_ROLL_OFFSETS.map((semi) => {
                  const black = isBlackKey(semi);
                  const isRoot = semi === 0;
                  return (
                    <div
                      key={semi}
                      className={`pr-row ${black ? 'is-black' : ''} ${isRoot ? 'is-root' : ''}`}
                      style={{
                        gridTemplateColumns: `72px repeat(${totalSteps}, minmax(24px, 1fr))`,
                      }}
                    >
                      <button
                        className={`pr-key ${black ? 'is-black' : ''} ${isRoot ? 'is-root' : ''}`}
                        onClick={() =>
                          audioEngine.triggerSound(activePad.engine, activePad.params, {
                            padId: activePad.id,
                            velocity: 0.9,
                            pitchOffset: semi,
                          })
                        }
                        title={`Preview ${formatSemitoneNote(semi)} (${semi >= 0 ? `+${semi}` : semi}st)`}
                      >
                        <span>{formatSemitoneNote(semi)}</span>
                        <em>{semi === 0 ? 'ROOT' : semi > 0 ? `+${semi}` : semi}</em>
                      </button>
                      {Array.from({ length: totalSteps }, (_, s) => {
                        const cell = padRow[s];
                        const isHere = Boolean(cell && cell.pitchOffset === semi);
                        return (
                          <button
                            key={s}
                            className={`pr-cell ${s % 4 === 0 ? 'is-beat' : ''} ${
                              isHere ? 'is-on' : ''
                            } ${currentStep === s ? 'is-now' : ''}`}
                            style={
                              isHere
                                ? ({ '--cell-color': activePad.color } as React.CSSProperties)
                                : undefined
                            }
                            onClick={() => setPianoRollNote(activePad, s, semi)}
                            title={`Step ${s + 1} · ${formatSemitoneNote(semi)}`}
                          />
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })()}
      </section>

      {/* Right Sampling Bin Preview */}
      <aside className="panel sampling-bin-side">
        <div className="panel-toolbar">
          <div className="panel-heading">
            <span>SAVED SAMPLINGS</span>
            <span className="count-pill">{samplings.length}</span>
          </div>
        </div>
        <div className="sampling-bin-list">
          {samplings.map((clip) => (
            <div
              key={clip.id}
              className="sampling-card"
              style={{ '--clip-color': clip.color } as React.CSSProperties}
            >
              <div className="sampling-card-head">
                <span className="sampling-dot" style={{ background: clip.color }} />
                <span className="sampling-title">{clip.name}</span>
                <span className="sampling-badge">
                  {clip.kind === 'audio'
                    ? `${(clip.durationSec ?? 1).toFixed(1)}s`
                    : `${clip.bars}B`}
                </span>
              </div>
              <div className="sampling-mini-viz">
                {clip.kind === 'audio' && clip.waveformPeaks ? (
                  <div className="mini-wave-bars">
                    {clip.waveformPeaks.slice(0, 32).map((pk, idx) => (
                      <span
                        key={idx}
                        style={{
                          height: `${Math.max(12, Math.round(pk * 100))}%`,
                          background: clip.color,
                        }}
                      />
                    ))}
                  </div>
                ) : (
                  <div className="mini-pattern-dots">
                    {(clip.events ?? []).slice(0, 40).map((ev) => (
                      <span
                        key={ev.id}
                        className="mini-note-dot"
                        style={{
                          left: `${(ev.step / (clip.bars * clip.stepsPerBar)) * 96}%`,
                          top: `${16 + ((ev.padId.charCodeAt(ev.padId.length - 1) * 19) % 68)}%`,
                          background: ev.color,
                        }}
                      />
                    ))}
                  </div>
                )}
              </div>
              <div className="sampling-card-foot">
                <button className="btn-ghost-xs" onClick={() => onPreviewSampling(clip)}>
                  <Play size={12} /> Audition
                </button>
                <button
                  className="btn-danger-xs"
                  onClick={() => onDeleteSampling(clip.id)}
                  title="Delete sampling"
                >
                  <Trash2 size={12} />
                </button>
              </div>
            </div>
          ))}
        </div>
      </aside>
    </div>
  );
};
