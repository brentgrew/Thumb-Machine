import React, { useMemo, useState } from 'react';
import {
  BookmarkPlus,
  Check,
  Music2,
  Play,
  RotateCcw,
  Sliders,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { ChordType, PadConfig, SoundCategory, SoundParams, SoundPreset, WaveformType } from '../types';
import { RotaryKnob } from './RotaryKnob';

interface SoundInspectorProps {
  pad: PadConfig | undefined;
  allPresets: SoundPreset[];
  onUpdatePad: (padId: string, patch: Partial<PadConfig>) => void;
  onUpdateParams: (padId: string, patch: Partial<SoundParams>) => void;
  onApplyPresetToPad: (padId: string, preset: SoundPreset) => void;
  onSaveCustomSound: (pad: PadConfig, name: string, category: SoundCategory) => void;
  onTriggerPad: (pad: PadConfig, velocity?: number) => void;
  onOpenSoundMenu: (padId: string) => void;
}

function getToneLabel(engine: PadConfig['engine']): string {
  switch (engine) {
    case 'kick':
      return 'Click';
    case 'snare':
      return 'Wire';
    case 'hihat':
    case 'cymbal':
      return 'Noise';
    case 'techno_acid':
      return 'Env Mod';
    case 'techno_fm':
    case 'wave_bell':
      return 'FM Depth';
    case 'whistle_rave':
      return 'Trill/Air';
    case 'whistle_gfunk':
      return 'Vibrato';
    case 'whistle_siren':
      return 'Wobble';
    case 'whistle_slide':
      return 'Breath';
    default:
      return 'Tone';
  }
}

function getModLabel(engine: PadConfig['engine']): string {
  if (engine === 'whistle_rave') return 'Pea Rate';
  if (engine === 'whistle_gfunk') return 'Vib Rate';
  if (engine === 'whistle_siren') return 'Siren Hz';
  if (engine === 'wave_pad' || engine === 'techno_hoover') return 'Chorus';
  return 'Mod Hz';
}

export const SoundInspector: React.FC<SoundInspectorProps> = ({
  pad,
  allPresets,
  onUpdatePad,
  onUpdateParams,
  onApplyPresetToPad,
  onSaveCustomSound,
  onTriggerPad,
  onOpenSoundMenu,
}) => {
  const [savingOpen, setSavingOpen] = useState(false);
  const [saveName, setSaveName] = useState('');
  const [saveCategory, setSaveCategory] = useState<SoundCategory>('custom');
  const [justSaved, setJustSaved] = useState(false);

  const siblingPresets = useMemo(() => {
    if (!pad) return [];
    return allPresets.filter((p) => p.instrumentGroup === pad.instrumentGroup);
  }, [pad, allPresets]);

  const originalPreset = useMemo(() => {
    if (!pad) return undefined;
    return allPresets.find((p) => p.id === pad.presetId);
  }, [pad, allPresets]);

  if (!pad) {
    return (
      <aside className="panel inspector-panel">
        <div className="empty-state">Select a pad to sculpt its sound.</div>
      </aside>
    );
  }

  const p = pad.params;
  const isSynth =
    pad.engine.startsWith('techno_') ||
    pad.engine.startsWith('wave_') ||
    pad.engine.startsWith('whistle_');
  const isChordCapable =
    pad.engine === 'techno_stab' || pad.engine === 'wave_pad' || pad.engine === 'wave_pluck';
  const isSample = pad.engine === 'sample';

  const handleSaveSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = saveName.trim() || `${pad.label} Custom`;
    onSaveCustomSound(pad, cleaned, saveCategory);
    setSavingOpen(false);
    setSaveName('');
    setJustSaved(true);
    window.setTimeout(() => setJustSaved(false), 1800);
  };

  return (
    <aside className="panel inspector-panel">
      <div className="panel-toolbar inspector-header">
        <div className="panel-heading">
          <Sliders size={15} />
          <span>SOUND SCULPTOR</span>
        </div>
        <div className="inspector-header-btns">
          <button
            className="btn-chip"
            onClick={() => onTriggerPad(pad, 0.95)}
            title="Audition current pad sound"
          >
            <Play size={12} /> Test
          </button>
          <button
            className="btn-chip btn-accent"
            onClick={() => {
              setSaveName(`${pad.label} Mod`);
              setSavingOpen((v) => !v);
            }}
            title="Save your customized sound to the Sound Library"
          >
            {justSaved ? <Check size={13} /> : <BookmarkPlus size={13} />}
            {justSaved ? 'Saved!' : 'Save Sound'}
          </button>
        </div>
      </div>

      {savingOpen && (
        <form className="save-sound-drawer" onSubmit={handleSaveSubmit}>
          <div className="save-drawer-title">Save Tweaked Sound to Library</div>
          <div className="save-drawer-row">
            <input
              type="text"
              value={saveName}
              onChange={(e) => setSaveName(e.target.value)}
              placeholder="Sound preset name..."
              autoFocus
            />
            <select
              value={saveCategory}
              onChange={(e) => setSaveCategory(e.target.value as SoundCategory)}
            >
              <option value="custom">Saved Sounds</option>
              <option value="drums">Drums</option>
              <option value="techno">Techno Synths</option>
              <option value="wave">Wave Synths</option>
              <option value="whistles">Ghetto Whistles</option>
            </select>
          </div>
          <div className="save-drawer-actions">
            <button type="button" className="btn-ghost-xs" onClick={() => setSavingOpen(false)}>
              Cancel
            </button>
            <button type="submit" className="btn-assign-xs">
              Save Preset
            </button>
          </div>
        </form>
      )}

      {/* Selected Pad Identity */}
      <div className="inspector-identity" style={{ '--pad-accent': pad.color } as React.CSSProperties}>
        <div className="identity-top">
          <input
            className="pad-name-input"
            value={pad.label}
            maxLength={18}
            onChange={(e) => onUpdatePad(pad.id, { label: e.target.value })}
            title="Rename pad label"
          />
          <button className="btn-sound-picker" onClick={() => onOpenSoundMenu(pad.id)}>
            <Music2 size={13} />
            Change Sound
          </button>
        </div>

        <div className="identity-meta-row">
          <span className="meta-badge" style={{ borderColor: pad.color, color: pad.color }}>
            {pad.instrumentGroup}
          </span>
          <label className="keybind-inline" title="Keyboard trigger key">
            KEY
            <input
              value={pad.keyBind}
              maxLength={1}
              onChange={(e) =>
                onUpdatePad(pad.id, { keyBind: e.target.value.toUpperCase().slice(0, 1) })
              }
            />
          </label>
          <button
            className={`mini-icon-toggle ${pad.muted ? 'is-on' : ''}`}
            onClick={() => onUpdatePad(pad.id, { muted: !pad.muted })}
            title={pad.muted ? 'Unmute pad' : 'Mute pad'}
          >
            {pad.muted ? <VolumeX size={13} /> : <Volume2 size={13} />}
          </button>
          {originalPreset && (
            <button
              className="mini-icon-toggle"
              onClick={() => onUpdateParams(pad.id, { ...originalPreset.params })}
              title="Reset knobs to preset defaults"
            >
              <RotateCcw size={13} />
            </button>
          )}
        </div>
      </div>

      {/* Common Settings Presets for this Instrument Group */}
      {siblingPresets.length > 1 && (
        <div className="inspector-section">
          <div className="section-caption">COMMON {pad.instrumentGroup.toUpperCase()} PRESETS</div>
          <div className="quick-preset-pills">
            {siblingPresets.map((sp) => (
              <button
                key={sp.id}
                className={`quick-preset-pill ${sp.id === pad.presetId ? 'active' : ''}`}
                onClick={() => {
                  onApplyPresetToPad(pad.id, sp);
                }}
              >
                {sp.name}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Pitch & Envelope */}
      <div className="inspector-section">
        <div className="section-caption">PITCH &amp; ENVELOPE</div>
        <div className="knob-grid">
          <RotaryKnob
            label="Pitch"
            value={p.tune}
            min={-24}
            max={24}
            step={1}
            color={pad.color}
            formatValue={(v) => `${v > 0 ? '+' : ''}${Math.round(v)}st`}
            onChange={(tune) => onUpdateParams(pad.id, { tune })}
          />
          <RotaryKnob
            label="Fine"
            value={p.fine}
            min={-100}
            max={100}
            step={1}
            color={pad.color}
            formatValue={(v) => `${v > 0 ? '+' : ''}${Math.round(v)}¢`}
            onChange={(fine) => onUpdateParams(pad.id, { fine })}
          />
          {!isSample ? (
            <>
              <RotaryKnob
                label="Sweep"
                value={p.pitchEnv}
                min={-36}
                max={48}
                step={1}
                color={pad.color}
                formatValue={(v) => `${v > 0 ? '+' : ''}${Math.round(v)}st`}
                onChange={(pitchEnv) => onUpdateParams(pad.id, { pitchEnv })}
              />
              <RotaryKnob
                label="Decay"
                value={p.decay}
                min={0.03}
                max={2.6}
                step={0.01}
                logarithmic
                color={pad.color}
                formatValue={(v) => `${Math.round(v * 1000)}ms`}
                onChange={(decay) => onUpdateParams(pad.id, { decay })}
              />
            </>
          ) : (
            <>
              <RotaryKnob
                label="Start"
                value={p.sampleStart ?? 0}
                min={0}
                max={0.9}
                step={0.01}
                color={pad.color}
                formatValue={(v) => `${Math.round(v * 100)}%`}
                onChange={(sampleStart) => onUpdateParams(pad.id, { sampleStart })}
              />
              <RotaryKnob
                label="End"
                value={p.sampleEnd ?? 1}
                min={0.1}
                max={1}
                step={0.01}
                color={pad.color}
                formatValue={(v) => `${Math.round(v * 100)}%`}
                onChange={(sampleEnd) => onUpdateParams(pad.id, { sampleEnd })}
              />
            </>
          )}
        </div>
      </div>

      {/* Filter & Character */}
      <div className="inspector-section">
        <div className="section-caption">FILTER &amp; CHARACTER</div>
        <div className="knob-grid">
          <RotaryKnob
            label="Cutoff"
            value={p.cutoff}
            min={140}
            max={18000}
            step={10}
            logarithmic
            color="#22d3ee"
            formatValue={(v) => (v >= 1000 ? `${(v / 1000).toFixed(1)}k` : `${Math.round(v)}Hz`)}
            onChange={(cutoff) => onUpdateParams(pad.id, { cutoff })}
          />
          <RotaryKnob
            label="Reso"
            value={p.resonance}
            min={0.5}
            max={20}
            step={0.1}
            color="#22d3ee"
            formatValue={(v) => `${v.toFixed(1)}Q`}
            onChange={(resonance) => onUpdateParams(pad.id, { resonance })}
          />
          <RotaryKnob
            label="Drive"
            value={p.drive}
            min={0}
            max={1}
            step={0.01}
            color="#f59e0b"
            formatValue={(v) => `${Math.round(v * 100)}%`}
            onChange={(drive) => onUpdateParams(pad.id, { drive })}
          />
          <RotaryKnob
            label={getToneLabel(pad.engine)}
            value={p.tone}
            min={0}
            max={1}
            step={0.01}
            color={pad.color}
            formatValue={(v) => `${Math.round(v * 100)}%`}
            onChange={(tone) => onUpdateParams(pad.id, { tone })}
          />
        </div>

        {(isSynth || pad.engine === 'kick') && (
          <div className="synth-mini-row">
            {isSynth && (
              <div className="mini-select-wrap">
                <span>WAVE</span>
                <select
                  value={p.waveform}
                  onChange={(e) =>
                    onUpdateParams(pad.id, { waveform: e.target.value as WaveformType })
                  }
                >
                  <option value="sine">Sine</option>
                  <option value="triangle">Triangle</option>
                  <option value="sawtooth">Sawtooth</option>
                  <option value="square">Square</option>
                </select>
              </div>
            )}
            {isChordCapable && (
              <div className="mini-select-wrap">
                <span>CHORD</span>
                <select
                  value={p.chordType}
                  onChange={(e) =>
                    onUpdateParams(pad.id, { chordType: e.target.value as ChordType })
                  }
                >
                  <option value="none">Single</option>
                  <option value="oct">Octave</option>
                  <option value="fifth">Fifth</option>
                  <option value="minor">Minor</option>
                  <option value="major">Major</option>
                  <option value="min7">Min 7th</option>
                </select>
              </div>
            )}
            {(pad.engine.startsWith('whistle_') ||
              pad.engine === 'wave_pad' ||
              pad.engine === 'techno_hoover') && (
              <div className="mini-slider-wrap">
                <span>
                  {getModLabel(pad.engine)}: {p.modRate.toFixed(1)}Hz
                </span>
                <input
                  type="range"
                  min={0.5}
                  max={48}
                  step={0.5}
                  value={p.modRate}
                  onChange={(e) => onUpdateParams(pad.id, { modRate: Number(e.target.value) })}
                />
              </div>
            )}
          </div>
        )}
      </div>

      {/* Mix & Sends */}
      <div className="inspector-section">
        <div className="section-caption">MIX &amp; SPACE</div>
        <div className="knob-grid">
          <RotaryKnob
            label="Level"
            value={p.gain}
            min={0}
            max={1.35}
            step={0.01}
            color="#10b981"
            formatValue={(v) => `${Math.round(v * 100)}%`}
            onChange={(gain) => onUpdateParams(pad.id, { gain })}
          />
          <RotaryKnob
            label="Pan"
            value={p.pan}
            min={-1}
            max={1}
            step={0.02}
            color="#a78bfa"
            formatValue={(v) =>
              Math.abs(v) < 0.04 ? 'C' : v < 0 ? `L${Math.round(-v * 100)}` : `R${Math.round(v * 100)}`
            }
            onChange={(pan) => onUpdateParams(pad.id, { pan })}
          />
          <RotaryKnob
            label="Reverb"
            value={p.reverbSend}
            min={0}
            max={1}
            step={0.01}
            color="#38bdf8"
            formatValue={(v) => `${Math.round(v * 100)}%`}
            onChange={(reverbSend) => onUpdateParams(pad.id, { reverbSend })}
          />
          <RotaryKnob
            label="Delay"
            value={p.delaySend}
            min={0}
            max={1}
            step={0.01}
            color="#f472b6"
            formatValue={(v) => `${Math.round(v * 100)}%`}
            onChange={(delaySend) => onUpdateParams(pad.id, { delaySend })}
          />
        </div>
      </div>
    </aside>
  );
};
