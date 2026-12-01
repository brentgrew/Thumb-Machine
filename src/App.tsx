import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AudioWaveform,
  FolderOpen,
  Grid2x2,
  Music,
  Save,
  SlidersHorizontal,
  Sparkles,
  Square,
  Volume2,
} from 'lucide-react';
import {
  AudioSampleMeta,
  GridLayoutConfig,
  KitPreset,
  LayoutPreset,
  MasterFxSettings,
  PadConfig,
  SamplingClip,
  SoundCategory,
  SoundParams,
  SoundPreset,
  TimelinePlacement,
  TimelineTrack,
} from './types';
import {
  buildPadsFromKit,
  createStarterPlacements,
  createStarterSamplings,
  createStarterTracks,
  DEFAULT_KEY_BINDS,
  FACTORY_PRESETS,
  KIT_PRESETS,
} from './audio/presets';
import { audioEngine } from './audio/engine';
import { Oscilloscope } from './components/Oscilloscope';
import { PadMatrix } from './components/PadMatrix';
import { SoundInspector } from './components/SoundInspector';
import { SoundMenuModal } from './components/SoundMenuModal';
import { SamplerStudio } from './components/SamplerStudio';
import { MusicSheetTimeline } from './components/MusicSheetTimeline';

type WorkspaceTab = 'pads' | 'sampler' | 'sheet';

const STORAGE_CUSTOM_SOUNDS = 'thumb_machine_custom_sounds_v1';
const STORAGE_PROJECT = 'thumb_machine_project_v1';

const DEFAULT_FX: MasterFxSettings = {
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

function loadSavedCustomSounds(): SoundPreset[] {
  try {
    const raw = localStorage.getItem(STORAGE_CUSTOM_SOUNDS);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export const App: React.FC = () => {
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('pads');
  const [customPresets, setCustomPresets] = useState<SoundPreset[]>(() => loadSavedCustomSounds());
  const [recordedPresets, setRecordedPresets] = useState<SoundPreset[]>([]);

  const allPresets = useMemo(
    () => [...FACTORY_PRESETS, ...customPresets, ...recordedPresets],
    [customPresets, recordedPresets]
  );

  const [currentKitId, setCurrentKitId] = useState<string>(KIT_PRESETS[0].id);
  const [bpm, setBpm] = useState<number>(KIT_PRESETS[0].bpm);
  const [metronomeOn, setMetronomeOn] = useState<boolean>(false);
  const [fx, setFx] = useState<MasterFxSettings>(DEFAULT_FX);
  const [fxOpen, setFxOpen] = useState<boolean>(false);

  const [layout, setLayout] = useState<GridLayoutConfig>({
    columns: KIT_PRESETS[0].columns,
    padHeight: KIT_PRESETS[0].padHeight,
  });
  const [pads, setPads] = useState<PadConfig[]>(() =>
    buildPadsFromKit(KIT_PRESETS[0], FACTORY_PRESETS)
  );
  const [selectedPadId, setSelectedPadId] = useState<string>('pad-13'); // 909 Kick
  const [editLayoutMode, setEditLayoutMode] = useState<boolean>(false);
  const [soundMenuPadId, setSoundMenuPadId] = useState<string | null>(null);
  const [activePadHits, setActivePadHits] = useState<Record<string, number>>({});
  const [soundingPadIds, setSoundingPadIds] = useState<Set<string>>(() => new Set());

  // Samplings & Music Sheet Timeline state
  const [samplings, setSamplings] = useState<SamplingClip[]>(() =>
    createStarterSamplings(FACTORY_PRESETS)
  );
  const [tracks, setTracks] = useState<TimelineTrack[]>(() => createStarterTracks());
  const [placements, setPlacements] = useState<TimelinePlacement[]>(() =>
    createStarterPlacements()
  );

  const [toast, setToast] = useState<string | null>(null);
  const tapTimesRef = useRef<number[]>([]);
  const livePadHitRef = useRef<((pad: PadConfig, velocity: number) => void) | null>(null);
  const importProjectRef = useRef<HTMLInputElement | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((curr) => (curr === msg ? null : curr));
    }, 2600);
  }, []);

  // Sync BPM & Master FX to Web Audio Engine
  useEffect(() => {
    audioEngine.setBpm(bpm);
  }, [bpm]);

  useEffect(() => {
    audioEngine.setMasterFx(fx);
  }, [fx]);

  // Persist custom sounds
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_CUSTOM_SOUNDS, JSON.stringify(customPresets));
    } catch {
      // ignore storage quota
    }
  }, [customPresets]);

  // Subscribe to real-time active sounding pads from audioEngine
  useEffect(() => {
    return audioEngine.subscribeActivePads((ids) => {
      setSoundingPadIds(new Set(ids));
    });
  }, []);

  // Trigger a pad sound + visual LED flash + forward to live recorder
  const triggerPad = useCallback((pad: PadConfig, velocity = 0.92) => {
    if (pad.muted) return;
    audioEngine.triggerSound(pad.engine, pad.params, { padId: pad.id, velocity });
    livePadHitRef.current?.(pad, velocity);

    const hitToken = Date.now() + Math.random();
    setActivePadHits((prev) => ({ ...prev, [pad.id]: hitToken }));
    window.setTimeout(() => {
      setActivePadHits((prev) => {
        if (prev[pad.id] !== hitToken) return prev;
        const copy = { ...prev };
        delete copy[pad.id];
        return copy;
      });
    }, 140);
  }, []);

  const stopPad = useCallback((padId: string) => {
    audioEngine.stopPad(padId);
  }, []);

  // Global keyboard drumming hotkeys (ignores when typing in input/textarea/select)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat) return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      const key = e.key.toUpperCase();
      const matched = pads.find((p) => p.keyBind.toUpperCase() === key);
      if (matched) {
        e.preventDefault();
        setSelectedPadId(matched.id);
        triggerPad(matched, 0.94);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pads, triggerPad]);

  const handleTapTempo = () => {
    const now = performance.now();
    const list = tapTimesRef.current.filter((t) => now - t < 2400);
    list.push(now);
    tapTimesRef.current = list.slice(-5);
    if (list.length >= 2) {
      let sum = 0;
      for (let i = 1; i < list.length; i++) sum += list[i] - list[i - 1];
      const avg = sum / (list.length - 1);
      const nextBpm = Math.round(Math.max(60, Math.min(200, 60000 / avg)));
      setBpm(nextBpm);
    }
  };

  // Load Kit Preset
  const handleLoadKit = (kit: KitPreset) => {
    setCurrentKitId(kit.id);
    setBpm(kit.bpm);
    setLayout({ columns: kit.columns, padHeight: kit.padHeight });
    const nextPads = buildPadsFromKit(kit, allPresets);
    setPads(nextPads);
    setSelectedPadId(nextPads[0]?.id ?? '');
    showToast(`Loaded kit: ${kit.name} (${kit.bpm} BPM)`);
  };

  // Pad updates
  const handleUpdatePad = useCallback((padId: string, patch: Partial<PadConfig>) => {
    setPads((prev) => prev.map((p) => (p.id === padId ? { ...p, ...patch } : p)));
  }, []);

  const handleUpdateParams = useCallback((padId: string, patch: Partial<SoundParams>) => {
    setPads((prev) =>
      prev.map((p) => (p.id === padId ? { ...p, params: { ...p.params, ...patch } } : p))
    );
  }, []);

  const handleApplyPresetToPad = useCallback(
    (padId: string, preset: SoundPreset) => {
      setPads((prev) =>
        prev.map((p) =>
          p.id === padId
            ? {
                ...p,
                label: preset.shortName,
                presetId: preset.id,
                engine: preset.engine,
                category: preset.category,
                instrumentGroup: preset.instrumentGroup,
                color: preset.color,
                params: { ...preset.params },
              }
            : p
        )
      );
      audioEngine.triggerSound(preset.engine, preset.params, { velocity: 0.92 });
    },
    []
  );

  // Add / Remove / Duplicate / Reorder Pads & Rows
  const createDefaultPad = (index: number): PadConfig => {
    const preset = FACTORY_PRESETS[index % FACTORY_PRESETS.length];
    return {
      id: `pad-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      label: preset.shortName,
      presetId: preset.id,
      engine: preset.engine,
      category: preset.category,
      instrumentGroup: preset.instrumentGroup,
      params: { ...preset.params },
      colSpan: 1,
      rowSpan: 1,
      color: preset.color,
      keyBind: DEFAULT_KEY_BINDS[index] ?? '',
    };
  };

  const handleAddPad = () => {
    const newPad = createDefaultPad(pads.length);
    setPads((prev) => [...prev, newPad]);
    setSelectedPadId(newPad.id);
    showToast('Added new pad to Thumb Machine');
  };

  const handleAddRow = () => {
    const added: PadConfig[] = [];
    for (let i = 0; i < layout.columns; i++) {
      added.push(createDefaultPad(pads.length + i));
    }
    setPads((prev) => [...prev, ...added]);
    showToast(`Added row (+${layout.columns} pads)`);
  };

  const handleRemoveRow = () => {
    if (pads.length <= layout.columns) return;
    setPads((prev) => prev.slice(0, Math.max(1, prev.length - layout.columns)));
    showToast('Removed bottom row');
  };

  const handleDeletePad = (padId: string) => {
    setPads((prev) => {
      if (prev.length <= 1) return prev;
      const next = prev.filter((p) => p.id !== padId);
      if (selectedPadId === padId) setSelectedPadId(next[0].id);
      return next;
    });
  };

  const handleDuplicatePad = (padId: string) => {
    setPads((prev) => {
      const idx = prev.findIndex((p) => p.id === padId);
      if (idx === -1) return prev;
      const orig = prev[idx];
      const copy: PadConfig = {
        ...orig,
        id: `pad-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        label: `${orig.label} 2`,
        params: { ...orig.params },
        keyBind: DEFAULT_KEY_BINDS[prev.length] ?? '',
      };
      const out = [...prev];
      out.splice(idx + 1, 0, copy);
      return out;
    });
  };

  const handleReorderPad = (fromIdx: number, toIdx: number) => {
    setPads((prev) => {
      if (toIdx < 0 || toIdx >= prev.length) return prev;
      const next = [...prev];
      const [moved] = next.splice(fromIdx, 1);
      next.splice(toIdx, 0, moved);
      return next;
    });
  };

  const handleApplyLayoutPreset = (lp: LayoutPreset) => {
    setLayout({ columns: lp.columns, padHeight: lp.padHeight });
    setPads((prev) => {
      const targetCount = lp.padSpans.length;
      const next = [...prev];
      while (next.length < targetCount) {
        next.push(createDefaultPad(next.length));
      }
      return next.slice(0, targetCount).map((pad, idx) => ({
        ...pad,
        colSpan: lp.padSpans[idx].colSpan,
        rowSpan: lp.padSpans[idx].rowSpan,
      }));
    });
    showToast(`Applied layout: ${lp.name}`);
  };

  // Save custom sound preset
  const handleSaveCustomSound = (pad: PadConfig, name: string, category: SoundCategory) => {
    const newPreset: SoundPreset = {
      id: `custom-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name,
      shortName: name.toUpperCase().slice(0, 10),
      category,
      instrumentGroup: category === 'custom' ? 'Saved Sounds' : pad.instrumentGroup,
      engine: pad.engine,
      color: pad.color,
      description: `Custom tweaked ${pad.instrumentGroup} (${pad.params.tune >= 0 ? '+' : ''}${pad.params.tune}st, cutoff ${Math.round(pad.params.cutoff)}Hz).`,
      params: { ...pad.params },
      isCustom: true,
    };
    setCustomPresets((prev) => [newPreset, ...prev]);
    handleUpdatePad(pad.id, { presetId: newPreset.id, label: newPreset.shortName });
    showToast(`Saved "${name}" to Sound Library!`);
  };

  const handleDeleteCustomSound = (presetId: string) => {
    setCustomPresets((prev) => prev.filter((p) => p.id !== presetId));
    showToast('Deleted saved sound');
  };

  // Samplings & Audio Sample Registration
  const handleSaveSampling = (clip: SamplingClip, alsoInsert?: boolean) => {
    setSamplings((prev) => [clip, ...prev]);
    if (alsoInsert) {
      const targetTrack = tracks[0]?.id ?? 'trk-drums';
      const maxEnd = placements
        .filter((p) => p.trackId === targetTrack)
        .reduce((m, p) => Math.max(m, p.startBeat + p.lengthBeats), 0);
      setPlacements((prev) => [
        ...prev,
        {
          id: `pl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          clipId: clip.id,
          trackId: targetTrack,
          startBeat: maxEnd,
          lengthBeats: Math.max(1, clip.bars * 4),
          gain: 1.0,
          pitchOffset: 0,
        },
      ]);
    }
  };

  const handleRegisterAudioSample = (meta: AudioSampleMeta, alsoInsert?: boolean) => {
    const beatSec = 60 / bpm;
    const bars = Math.max(0.25, Math.ceil((meta.durationSec / beatSec) * 4) / 16);

    // 1. Add as a reusable Audio Sampling clip
    const clip: SamplingClip = {
      id: `clip-audio-${meta.id}`,
      name: meta.name,
      kind: 'audio',
      bars,
      stepsPerBar: 16,
      color: '#06b6d4',
      audioSampleId: meta.id,
      waveformPeaks: meta.peaks,
      durationSec: meta.durationSec,
      createdAt: meta.createdAt,
    };
    setSamplings((prev) => [clip, ...prev]);

    // 2. Also register as a playable Sound Preset for any pad!
    const preset: SoundPreset = {
      id: `rec-${meta.id}`,
      name: meta.name,
      shortName: meta.name.toUpperCase().slice(0, 10),
      category: 'recorded',
      instrumentGroup: 'Recorded Audio',
      engine: 'sample',
      color: '#06b6d4',
      description: `Captured ${meta.source} audio sampling (${meta.durationSec.toFixed(1)}s).`,
      params: {
        baseFreq: 261.63,
        tune: 0,
        fine: 0,
        attack: 0.004,
        decay: meta.durationSec,
        pitchEnv: 0,
        pitchDecay: 0.05,
        cutoff: 18000,
        resonance: 0.8,
        drive: 0,
        tone: 0.5,
        modRate: 4,
        pan: 0,
        gain: 1.0,
        reverbSend: 0.05,
        delaySend: 0,
        waveform: 'sine',
        chordType: 'none',
        sampleId: meta.id,
        sampleStart: 0,
        sampleEnd: 1,
      },
      isCustom: true,
    };
    setRecordedPresets((prev) => [preset, ...prev]);

    if (alsoInsert) {
      const sampleTrack =
        tracks.find((t) => t.id === 'trk-samples')?.id ?? tracks[tracks.length - 1]?.id ?? 'trk-drums';
      const maxEnd = placements
        .filter((p) => p.trackId === sampleTrack)
        .reduce((m, p) => Math.max(m, p.startBeat + p.lengthBeats), 0);
      setPlacements((prev) => [
        ...prev,
        {
          id: `pl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          clipId: clip.id,
          trackId: sampleTrack,
          startBeat: maxEnd,
          lengthBeats: Math.max(1, bars * 4),
          gain: 1.0,
          pitchOffset: 0,
        },
      ]);
    }
  };

  const handleCreateOneShotSampling = (pad: PadConfig) => {
    const clip: SamplingClip = {
      id: `clip-hit-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      name: `${pad.label} Hit`,
      kind: 'oneshot',
      bars: 0.25,
      stepsPerBar: 16,
      color: pad.color,
      events: [
        {
          id: `ev-one-${Date.now()}`,
          padId: pad.id,
          presetId: pad.presetId,
          engine: pad.engine,
          params: { ...pad.params },
          label: pad.label,
          color: pad.color,
          step: 0,
          velocity: 0.95,
          pitchOffset: 0,
        },
      ],
      createdAt: Date.now(),
    };
    setSamplings((prev) => [clip, ...prev]);
    showToast(`Added "${clip.name}" one-shot to Samplings Bin!`);
  };

  // Preview any Sampling Clip cleanly
  const handlePreviewSampling = (clip: SamplingClip) => {
    const ctx = audioEngine.ensureContext();
    const t0 = ctx.currentTime + 0.03;
    if (clip.kind === 'audio' && clip.audioSampleId) {
      const buf = audioEngine.getSampleBuffer(clip.audioSampleId);
      if (buf) {
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.connect(ctx.destination);
        src.start(t0);
      }
      return;
    }
    const stepSec = 60 / bpm / 4;
    (clip.events ?? []).forEach((ev) => {
      audioEngine.triggerSound(ev.engine, ev.params, {
        time: t0 + ev.step * stepSec,
        velocity: ev.velocity,
        pitchOffset: ev.pitchOffset || 0,
      });
    });
  };

  const handleDeleteSampling = (clipId: string) => {
    setSamplings((prev) => prev.filter((c) => c.id !== clipId));
    setPlacements((prev) => prev.filter((p) => p.clipId !== clipId));
  };

  // Project Save / Export / Import
  const handleSaveProject = () => {
    const payload = {
      version: 1,
      bpm,
      fx,
      layout,
      pads,
      customPresets,
      samplings: samplings.filter((s) => s.kind !== 'audio'),
      tracks,
      placements,
    };
    try {
      localStorage.setItem(STORAGE_PROJECT, JSON.stringify(payload));
    } catch {
      // ignore
    }
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `thumb-machine-project.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('Project saved & exported as JSON!');
  };

  const handleImportProject = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const data = JSON.parse(text);
      if (data.bpm) setBpm(data.bpm);
      if (data.fx) setFx(data.fx);
      if (data.layout) setLayout(data.layout);
      if (Array.isArray(data.pads) && data.pads.length) setPads(data.pads);
      if (Array.isArray(data.customPresets)) setCustomPresets(data.customPresets);
      if (Array.isArray(data.samplings)) setSamplings(data.samplings);
      if (Array.isArray(data.tracks)) setTracks(data.tracks);
      if (Array.isArray(data.placements)) setPlacements(data.placements);
      showToast('Loaded Thumb Machine project!');
    } catch {
      showToast('Invalid project file');
    }
    e.target.value = '';
  };

  const selectedPad = pads.find((p) => p.id === selectedPadId) ?? pads[0];
  const menuPad = pads.find((p) => p.id === soundMenuPadId);

  return (
    <div className="tm-shell">
      {/* Top Studio Hardware Console Header */}
      <header className="tm-header">
        <div className="brand-cluster">
          <div className="brand-badge">
            <img
              src="./favicon.svg"
              alt="Thumb Machine Icon"
              className="brand-icon"
              width={32}
              height={32}
            />
            <div>
              <h1 className="brand-title">THUMB MACHINE</h1>
              <div className="brand-sub">STUDIO DRUM · SYNTH · WHISTLE WORKSTATION</div>
            </div>
          </div>

          <nav className="mode-tabs" aria-label="Studio Workspaces">
            <button
              className={`mode-tab ${activeTab === 'pads' ? 'active' : ''}`}
              onClick={() => setActiveTab('pads')}
            >
              <Grid2x2 size={14} />
              Pads &amp; Synth
            </button>
            <button
              className={`mode-tab ${activeTab === 'sampler' ? 'active' : ''}`}
              onClick={() => setActiveTab('sampler')}
            >
              <AudioWaveform size={14} />
              Sampler Studio
              <span className="tab-badge">{samplings.length}</span>
            </button>
            <button
              className={`mode-tab ${activeTab === 'sheet' ? 'active' : ''}`}
              onClick={() => setActiveTab('sheet')}
            >
              <Music size={14} />
              Music Sheet
              <span className="tab-badge">{placements.length}</span>
            </button>
          </nav>
        </div>

        <div className="transport-cluster">
          {/* Kit Preset Switcher */}
          <div className="console-field">
            <span className="field-tag">KIT</span>
            <select
              className="kit-select"
              value={currentKitId}
              onChange={(e) => {
                const kit = KIT_PRESETS.find((k) => k.id === e.target.value);
                if (kit) handleLoadKit(kit);
              }}
            >
              {KIT_PRESETS.map((k) => (
                <option key={k.id} value={k.id}>
                  {k.name}
                </option>
              ))}
            </select>
          </div>

          {/* BPM + Tap Tempo */}
          <div className="console-field bpm-field">
            <span className="field-tag">BPM</span>
            <input
              type="number"
              min={55}
              max={210}
              value={bpm}
              onChange={(e) => setBpm(Math.max(55, Math.min(210, Number(e.target.value) || 120)))}
            />
            <button className="tap-btn" onClick={handleTapTempo} title="Tap repeatedly to set tempo">
              TAP
            </button>
          </div>

          <button
            className={`btn-console ${metronomeOn ? 'is-active' : ''}`}
            onClick={() => setMetronomeOn((m) => !m)}
            title="Toggle Metronome Click"
          >
            METRO
          </button>

          {/* Master FX Popover Trigger */}
          <div className="fx-popover-anchor">
            <button
              className={`btn-console ${fxOpen ? 'is-active' : ''}`}
              onClick={() => setFxOpen((v) => !v)}
            >
              <SlidersHorizontal size={13} /> MASTER FX
            </button>
            {fxOpen && (
              <div className="fx-popover">
                <div className="fx-pop-title">
                  <Sparkles size={13} /> MASTER BUS &amp; SEND FX
                </div>
                <label className="fx-slider-row">
                  <span>Master Vol</span>
                  <input
                    type="range"
                    min={0}
                    max={1.2}
                    step={0.02}
                    value={fx.volume}
                    onChange={(e) => setFx({ ...fx, volume: Number(e.target.value) })}
                  />
                  <em>{Math.round(fx.volume * 100)}%</em>
                </label>
                <label className="fx-slider-row">
                  <span>Analog Drive</span>
                  <input
                    type="range"
                    min={0}
                    max={0.85}
                    step={0.02}
                    value={fx.drive}
                    onChange={(e) => setFx({ ...fx, drive: Number(e.target.value) })}
                  />
                  <em>{Math.round(fx.drive * 100)}%</em>
                </label>
                <label className="fx-slider-row">
                  <span>Reverb Mix</span>
                  <input
                    type="range"
                    min={0}
                    max={0.9}
                    step={0.02}
                    value={fx.reverbMix}
                    onChange={(e) => setFx({ ...fx, reverbMix: Number(e.target.value) })}
                  />
                  <em>{Math.round(fx.reverbMix * 100)}%</em>
                </label>
                <label className="fx-slider-row">
                  <span>Reverb Size</span>
                  <input
                    type="range"
                    min={0.4}
                    max={4.2}
                    step={0.1}
                    value={fx.reverbDecay}
                    onChange={(e) => setFx({ ...fx, reverbDecay: Number(e.target.value) })}
                  />
                  <em>{fx.reverbDecay.toFixed(1)}s</em>
                </label>
                <label className="fx-slider-row">
                  <span>Delay Mix</span>
                  <input
                    type="range"
                    min={0}
                    max={0.85}
                    step={0.02}
                    value={fx.delayMix}
                    onChange={(e) => setFx({ ...fx, delayMix: Number(e.target.value) })}
                  />
                  <em>{Math.round(fx.delayMix * 100)}%</em>
                </label>
                <label className="fx-slider-row">
                  <span>Delay Fdbk</span>
                  <input
                    type="range"
                    min={0}
                    max={0.78}
                    step={0.02}
                    value={fx.delayFeedback}
                    onChange={(e) => setFx({ ...fx, delayFeedback: Number(e.target.value) })}
                  />
                  <em>{Math.round(fx.delayFeedback * 100)}%</em>
                </label>
                <label className="fx-slider-row">
                  <span>Groove Swing</span>
                  <input
                    type="range"
                    min={0}
                    max={0.42}
                    step={0.02}
                    value={fx.swing}
                    onChange={(e) => setFx({ ...fx, swing: Number(e.target.value) })}
                  />
                  <em>{Math.round(fx.swing * 100)}%</em>
                </label>
                <div className="fx-slider-row">
                  <span>Delay Sync</span>
                  <div className="seg-group">
                    {(['1/8', '3/16', '1/4'] as const).map((div) => (
                      <button
                        key={div}
                        className={fx.delayDivision === div ? 'active' : ''}
                        onClick={() => setFx({ ...fx, delayDivision: div })}
                      >
                        {div}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>

          <button
            className={`btn-console ${soundingPadIds.size > 0 ? 'is-active' : ''}`}
            onClick={() => audioEngine.stopAll()}
            title="Stop All Sounds & Flush FX (Panic)"
          >
            <Square size={11} fill="currentColor" /> STOP ALL
          </button>

          <Oscilloscope accent="#22d3ee" />

          <div className="project-btns">
            <button className="icon-btn" onClick={handleSaveProject} title="Save / Export Project JSON">
              <Save size={15} />
            </button>
            <button
              className="icon-btn"
              onClick={() => importProjectRef.current?.click()}
              title="Load Project JSON"
            >
              <FolderOpen size={15} />
            </button>
            <input
              ref={importProjectRef}
              type="file"
              accept="application/json"
              hidden
              onChange={handleImportProject}
            />
          </div>
        </div>
      </header>

      {/* Main Studio Body */}
      <main className="tm-main">
        {activeTab === 'pads' && (
          <div className="pads-workspace">
            <PadMatrix
              pads={pads}
              selectedPadId={selectedPad?.id ?? ''}
              activePadHits={activePadHits}
              soundingPadIds={soundingPadIds}
              layout={layout}
              editLayoutMode={editLayoutMode}
              onToggleEditLayout={() => setEditLayoutMode((v) => !v)}
              onTriggerPad={triggerPad}
              onStopPad={stopPad}
              onSelectPad={setSelectedPadId}
              onOpenSoundMenu={setSoundMenuPadId}
              onUpdatePad={handleUpdatePad}
              onAddPad={handleAddPad}
              onAddRow={handleAddRow}
              onRemoveRow={handleRemoveRow}
              onDeletePad={handleDeletePad}
              onDuplicatePad={handleDuplicatePad}
              onReorderPad={handleReorderPad}
              onChangeLayout={setLayout}
              onApplyLayoutPreset={handleApplyLayoutPreset}
            />

            <SoundInspector
              pad={selectedPad}
              allPresets={allPresets}
              onUpdatePad={handleUpdatePad}
              onUpdateParams={handleUpdateParams}
              onApplyPresetToPad={handleApplyPresetToPad}
              onSaveCustomSound={handleSaveCustomSound}
              onTriggerPad={triggerPad}
              onOpenSoundMenu={setSoundMenuPadId}
            />
          </div>
        )}

        {activeTab === 'sampler' && (
          <SamplerStudio
            pads={pads}
            bpm={bpm}
            swing={fx.swing}
            metronomeOn={metronomeOn}
            samplings={samplings}
            onTriggerPad={triggerPad}
            onSaveSampling={handleSaveSampling}
            onRegisterAudioSample={handleRegisterAudioSample}
            onPreviewSampling={handlePreviewSampling}
            onDeleteSampling={handleDeleteSampling}
            livePadHitRef={livePadHitRef}
          />
        )}

        {activeTab === 'sheet' && (
          <MusicSheetTimeline
            bpm={bpm}
            swing={fx.swing}
            metronomeOn={metronomeOn}
            pads={pads}
            tracks={tracks}
            samplings={samplings}
            placements={placements}
            onAddTrack={() =>
              setTracks((prev) => [
                ...prev,
                {
                  id: `trk-${Date.now()}`,
                  name: `Staff ${prev.length + 1}`,
                  color: ['#ff5c28', '#8b5cf6', '#facc15', '#22d3ee', '#10b981'][prev.length % 5],
                  volume: 0.95,
                  muted: false,
                  solo: false,
                },
              ])
            }
            onUpdateTrack={(trackId, patch) =>
              setTracks((prev) => prev.map((t) => (t.id === trackId ? { ...t, ...patch } : t)))
            }
            onDeleteTrack={(trackId) => {
              setTracks((prev) => (prev.length <= 1 ? prev : prev.filter((t) => t.id !== trackId)));
              setPlacements((prev) => prev.filter((p) => p.trackId !== trackId));
            }}
            onAddPlacement={(pl) => setPlacements((prev) => [...prev, pl])}
            onUpdatePlacement={(id, patch) =>
              setPlacements((prev) => prev.map((p) => (p.id === id ? { ...p, ...patch } : p)))
            }
            onDeletePlacement={(id) =>
              setPlacements((prev) => prev.filter((p) => p.id !== id))
            }
            onCreateOneShotSampling={handleCreateOneShotSampling}
            onUpdateSampling={(clipId, patch) =>
              setSamplings((prev) =>
                prev.map((c) => (c.id === clipId ? { ...c, ...patch } : c))
              )
            }
            onPreviewSampling={handlePreviewSampling}
          />
        )}
      </main>

      {/* Subtle Bottom Performance Hint Bar */}
      <footer className="tm-footer">
        <div className="footer-left">
          <Volume2 size={13} />
          <span>
            Play pads with mouse, touch, or keyboard (<strong>1–6, Q–Y, A–H, Z–N</strong>). Click
            near bottom of a pad for harder velocity.
          </span>
        </div>
        <div className="footer-right">
          <span>{allPresets.length} Studio Sounds</span>
          <span>·</span>
          <span>{customPresets.length} Saved Custom</span>
          <span>·</span>
          <span>{samplings.length} Samplings</span>
        </div>
      </footer>

      {/* Sound Assignment Menu Modal */}
      <SoundMenuModal
        open={Boolean(soundMenuPadId)}
        padLabel={menuPad?.label ?? 'Pad'}
        currentPresetId={menuPad?.presetId ?? ''}
        presets={allPresets}
        onSelect={(preset) => {
          if (soundMenuPadId) {
            handleApplyPresetToPad(soundMenuPadId, preset);
            showToast(`Assigned "${preset.name}" to ${menuPad?.label ?? 'pad'}`);
          }
          setSoundMenuPadId(null);
        }}
        onDeleteCustom={handleDeleteCustomSound}
        onClose={() => setSoundMenuPadId(null)}
      />

      {toast && <div className="floating-toast">{toast}</div>}
    </div>
  );
};
