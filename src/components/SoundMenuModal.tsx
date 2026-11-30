import React, { useMemo, useState } from 'react';
import { Check, Play, Search, Sparkles, Trash2, Volume2, X } from 'lucide-react';
import { SoundCategory, SoundPreset } from '../types';
import { audioEngine } from '../audio/engine';

interface SoundMenuModalProps {
  open: boolean;
  padLabel: string;
  currentPresetId: string;
  presets: SoundPreset[];
  onSelect: (preset: SoundPreset) => void;
  onDeleteCustom?: (presetId: string) => void;
  onClose: () => void;
}

const CATEGORIES: Array<{ id: SoundCategory | 'all'; label: string }> = [
  { id: 'all', label: 'All Sounds' },
  { id: 'drums', label: 'Drums' },
  { id: 'percussion', label: 'Percussion' },
  { id: 'techno', label: 'Techno Synths' },
  { id: 'wave', label: 'Wave Synths' },
  { id: 'whistles', label: 'Ghetto Whistles' },
  { id: 'custom', label: 'Saved Sounds' },
  { id: 'recorded', label: 'Recorded Samples' },
];

export const SoundMenuModal: React.FC<SoundMenuModalProps> = ({
  open,
  padLabel,
  currentPresetId,
  presets,
  onSelect,
  onDeleteCustom,
  onClose,
}) => {
  const [category, setCategory] = useState<SoundCategory | 'all'>('all');
  const [search, setSearch] = useState('');
  const [previewId, setPreviewId] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return presets.filter((p) => {
      if (category !== 'all' && p.category !== category) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.instrumentGroup.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q)
      );
    });
  }, [presets, category, search]);

  const grouped = useMemo(() => {
    const map = new Map<string, SoundPreset[]>();
    filtered.forEach((p) => {
      const list = map.get(p.instrumentGroup) ?? [];
      list.push(p);
      map.set(p.instrumentGroup, list);
    });
    return Array.from(map.entries());
  }, [filtered]);

  if (!open) return null;

  const audition = (preset: SoundPreset, e?: React.MouseEvent) => {
    e?.stopPropagation();
    setPreviewId(preset.id);
    audioEngine.triggerSound(preset.engine, preset.params, { velocity: 0.92 });
    window.setTimeout(() => {
      setPreviewId((curr) => (curr === preset.id ? null : curr));
    }, 240);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-panel sound-menu-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div>
            <div className="modal-eyebrow">ASSIGN SOUND TO PAD</div>
            <h2 className="modal-title">
              Sound Library <span className="tag-chip">{padLabel}</span>
            </h2>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>

        <div className="sound-menu-controls">
          <div className="search-field">
            <Search size={15} />
            <input
              type="text"
              placeholder="Search kicks, snares, acid 303, wave synth, ghetto whistles..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              autoFocus
            />
          </div>
          <div className="category-pills">
            {CATEGORIES.map((cat) => {
              const count =
                cat.id === 'all'
                  ? presets.length
                  : presets.filter((p) => p.category === cat.id).length;
              return (
                <button
                  key={cat.id}
                  className={`cat-pill ${category === cat.id ? 'active' : ''}`}
                  onClick={() => setCategory(cat.id)}
                >
                  {cat.label}
                  <span className="pill-count">{count}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="sound-menu-list">
          {grouped.length === 0 ? (
            <div className="empty-state">
              <Sparkles size={24} />
              <p>No sounds match your filter. Try another category or save a custom sound!</p>
            </div>
          ) : (
            grouped.map(([groupName, items]) => (
              <div key={groupName} className="sound-group">
                <div className="sound-group-title">{groupName}</div>
                <div className="sound-cards-grid">
                  {items.map((preset) => {
                    const isCurrent = preset.id === currentPresetId;
                    const isPlaying = previewId === preset.id;
                    return (
                      <div
                        key={preset.id}
                        className={`sound-card ${isCurrent ? 'is-current' : ''} ${
                          isPlaying ? 'is-playing' : ''
                        }`}
                        style={{ '--pad-accent': preset.color } as React.CSSProperties}
                        onClick={() => audition(preset)}
                        onDoubleClick={() => {
                          audition(preset);
                          onSelect(preset);
                        }}
                      >
                        <div className="sound-card-top">
                          <span className="sound-dot" style={{ background: preset.color }} />
                          <span className="sound-card-name">{preset.name}</span>
                          {preset.isCustom && <span className="mini-badge">CUSTOM</span>}
                        </div>
                        <p className="sound-card-desc">{preset.description}</p>
                        <div className="sound-card-actions">
                          <button
                            className="btn-ghost-xs"
                            onClick={(e) => audition(preset, e)}
                            title="Preview sound"
                          >
                            {isPlaying ? <Volume2 size={13} /> : <Play size={13} />}
                            Preview
                          </button>
                          <div className="sound-card-right-btns">
                            {preset.isCustom && onDeleteCustom && (
                              <button
                                className="btn-danger-xs"
                                title="Delete saved sound"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onDeleteCustom(preset.id);
                                }}
                              >
                                <Trash2 size={12} />
                              </button>
                            )}
                            <button
                              className="btn-assign-xs"
                              onClick={(e) => {
                                e.stopPropagation();
                                audition(preset);
                                onSelect(preset);
                              }}
                            >
                              {isCurrent ? <Check size={13} /> : null}
                              {isCurrent ? 'Assigned' : 'Assign'}
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
