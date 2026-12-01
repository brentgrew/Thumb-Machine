import React, { useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Copy,
  Eye,
  EyeOff,
  Grid2x2Plus,
  LayoutGrid,
  Minus,
  Music2,
  Plus,
  Rows3,
  SlidersHorizontal,
  Square,
  Trash2,
  VolumeX,
} from 'lucide-react';
import { GridLayoutConfig, LayoutPreset, PadConfig } from '../types';
import { LAYOUT_PRESETS } from '../audio/presets';

interface PadMatrixProps {
  pads: PadConfig[];
  selectedPadId: string;
  activePadHits: Record<string, number>;
  soundingPadIds: Set<string>;
  layout: GridLayoutConfig;
  editLayoutMode: boolean;
  onToggleEditLayout: () => void;
  onTriggerPad: (pad: PadConfig, velocity?: number) => void;
  onStopPad: (padId: string) => void;
  onSelectPad: (padId: string) => void;
  onOpenSoundMenu: (padId: string) => void;
  onUpdatePad: (padId: string, patch: Partial<PadConfig>) => void;
  onAddPad: () => void;
  onAddRow: () => void;
  onRemoveRow: () => void;
  onDeletePad: (padId: string) => void;
  onDuplicatePad: (padId: string) => void;
  onReorderPad: (fromIndex: number, toIndex: number) => void;
  onChangeLayout: (layout: GridLayoutConfig) => void;
  onApplyLayoutPreset: (preset: LayoutPreset) => void;
}

const PAD_SWATCHES = [
  '#ff5c28',
  '#f59e0b',
  '#facc15',
  '#84cc16',
  '#10b981',
  '#22d3ee',
  '#3b82f6',
  '#8b5cf6',
  '#d946ef',
  '#f43f5e',
];

export const PadMatrix: React.FC<PadMatrixProps> = ({
  pads,
  selectedPadId,
  activePadHits,
  soundingPadIds,
  layout,
  editLayoutMode,
  onToggleEditLayout,
  onTriggerPad,
  onStopPad,
  onSelectPad,
  onOpenSoundMenu,
  onUpdatePad,
  onAddPad,
  onAddRow,
  onRemoveRow,
  onDeletePad,
  onDuplicatePad,
  onReorderPad,
  onChangeLayout,
  onApplyLayoutPreset,
}) => {
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [showPadOverlays, setShowPadOverlays] = useState<boolean>(true);

  const handlePadPointerDown = (
    e: React.PointerEvent<HTMLDivElement>,
    pad: PadConfig
  ) => {
    // Ignore clicks on embedded control buttons
    if ((e.target as HTMLElement).closest('button')) return;
    onSelectPad(pad.id);
    if (!editLayoutMode) {
      // Expressive velocity based on vertical strike position (bottom = harder, top = softer)
      const rect = e.currentTarget.getBoundingClientRect();
      const relY = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
      const velocity = 0.62 + relY * 0.42;
      onTriggerPad(pad, velocity);
    }
  };

  return (
    <section className="panel pad-matrix-panel">
      <div className="panel-toolbar">
        <div className="toolbar-left">
          <div className="panel-heading">
            <LayoutGrid size={15} />
            <span>THUMB PAD MATRIX</span>
            <span className="count-pill">{pads.length} PADS</span>
          </div>

          <button
            className={`btn-toggle ${editLayoutMode ? 'is-active' : ''}`}
            onClick={onToggleEditLayout}
            title="Resize individual pads, add rows, rearrange layout"
          >
            <SlidersHorizontal size={14} />
            {editLayoutMode ? 'Done Editing Layout' : 'Customize Layout'}
          </button>

          <button
            className={`btn-toggle ${!showPadOverlays ? 'is-active' : ''}`}
            onClick={() => setShowPadOverlays((v) => !v)}
            title="Hide or show the Stop and Sound buttons on each pad to prevent accidental clicks while playing"
          >
            {showPadOverlays ? <Eye size={14} /> : <EyeOff size={14} />}
            {showPadOverlays ? 'Pad Overlays: ON' : 'Pad Overlays: OFF'}
          </button>
        </div>

        <div className="toolbar-right">
          <select
            className="compact-select"
            value=""
            onChange={(e) => {
              const p = LAYOUT_PRESETS.find((x) => x.id === e.target.value);
              if (p) onApplyLayoutPreset(p);
            }}
            title="Apply a layout preset"
          >
            <option value="" disabled>
              Layout Presets...
            </option>
            {LAYOUT_PRESETS.map((lp) => (
              <option key={lp.id} value={lp.id}>
                {lp.name}
              </option>
            ))}
          </select>

          <div className="stepper-group" title="Grid Columns">
            <span className="stepper-label">COLS</span>
            <button
              className="stepper-btn"
              onClick={() =>
                onChangeLayout({ ...layout, columns: Math.max(2, layout.columns - 1) })
              }
            >
              <Minus size={12} />
            </button>
            <span className="stepper-val">{layout.columns}</span>
            <button
              className="stepper-btn"
              onClick={() =>
                onChangeLayout({ ...layout, columns: Math.min(8, layout.columns + 1) })
              }
            >
              <Plus size={12} />
            </button>
          </div>

          <div className="stepper-group" title="Base Pad Size">
            <span className="stepper-label">SIZE</span>
            <button
              className="stepper-btn"
              onClick={() =>
                onChangeLayout({ ...layout, padHeight: Math.max(54, layout.padHeight - 8) })
              }
              title="Make pads smaller"
            >
              <Minus size={12} />
            </button>
            <span className="stepper-val">{layout.padHeight}</span>
            <button
              className="stepper-btn"
              onClick={() =>
                onChangeLayout({ ...layout, padHeight: Math.min(126, layout.padHeight + 8) })
              }
              title="Make pads bigger"
            >
              <Plus size={12} />
            </button>
          </div>

          <button className="btn-chip" onClick={onAddPad} title="Add one new pad">
            <Grid2x2Plus size={13} /> +Pad
          </button>
          <button className="btn-chip" onClick={onAddRow} title="Add a full row of pads">
            <Rows3 size={13} /> +Row
          </button>
          <button
            className="btn-chip btn-chip-dim"
            onClick={onRemoveRow}
            disabled={pads.length <= layout.columns}
            title="Remove last row"
          >
            -Row
          </button>
        </div>
      </div>

      {editLayoutMode && (
        <div className="layout-edit-banner">
          <span>
            <strong>Layout Studio Active:</strong> Resize any pad (Width / Height), drag pads to reorder, pick colors, or click <strong>Sound</strong> to assign instruments.
          </span>
        </div>
      )}

      <div
        className={`pad-grid ${editLayoutMode ? 'is-editing' : ''}`}
        style={{
          gridTemplateColumns: `repeat(${layout.columns}, minmax(0, 1fr))`,
          gridAutoRows: editLayoutMode
            ? `minmax(${Math.max(layout.padHeight, 118)}px, auto)`
            : `${layout.padHeight}px`,
        }}
      >
        {pads.map((pad, idx) => {
          const isSelected = pad.id === selectedPadId;
          const isHit = Boolean(activePadHits[pad.id]);
          const isSounding = soundingPadIds.has(pad.id);
          const clampedColSpan = Math.min(pad.colSpan, layout.columns);

          return (
            <div
              key={pad.id}
              draggable={editLayoutMode}
              onDragStart={() => setDragIdx(idx)}
              onDragOver={(e) => {
                if (editLayoutMode) e.preventDefault();
              }}
              onDrop={() => {
                if (editLayoutMode && dragIdx !== null && dragIdx !== idx) {
                  onReorderPad(dragIdx, idx);
                }
                setDragIdx(null);
              }}
              onPointerDown={(e) => handlePadPointerDown(e, pad)}
              className={`drum-pad ${isSelected ? 'is-selected' : ''} ${
                isHit ? 'is-hit' : ''
              } ${isSounding ? 'is-sounding' : ''} ${pad.muted ? 'is-muted' : ''}`}
              style={{
                gridColumn: `span ${clampedColSpan}`,
                gridRow: `span ${pad.rowSpan}`,
                '--pad-color': pad.color,
              } as React.CSSProperties}
            >
              <div className="pad-led-bar" />

              <div className="pad-top-row">
                <span className="pad-key-badge">
                  {isSounding && <span className="sounding-dot" />}
                  {pad.keyBind || `#${idx + 1}`}
                </span>
                <div className="pad-top-actions">
                  {pad.muted && (
                    <span className="pad-muted-icon" title="Muted">
                      <VolumeX size={11} />
                    </span>
                  )}
                  {(showPadOverlays || editLayoutMode) && (
                    <>
                      {showPadOverlays && (
                        <button
                          className={`pad-stop-btn ${isSounding ? 'is-active' : ''}`}
                          title={`Stop ${pad.label} sound immediately`}
                          aria-label={`Stop ${pad.label}`}
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            onStopPad(pad.id);
                          }}
                        >
                          <Square size={9} fill="currentColor" />
                        </button>
                      )}
                      <button
                        className="pad-sound-btn"
                        title="Assign sound from Sound Library"
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectPad(pad.id);
                          onOpenSoundMenu(pad.id);
                        }}
                      >
                        <Music2 size={11} />
                        {clampedColSpan > 1 || editLayoutMode ? <span>Sound</span> : null}
                      </button>
                    </>
                  )}
                </div>
              </div>

              <div className="pad-center-info">
                <div className="pad-label">{pad.label}</div>
                <div className="pad-group-sub">
                  {pad.instrumentGroup}
                  {pad.params.tune !== 0
                    ? ` · ${pad.params.tune > 0 ? '+' : ''}${pad.params.tune}st`
                    : ''}
                </div>
              </div>

              {editLayoutMode && (
                <div className="pad-edit-overlay" onClick={(e) => e.stopPropagation()}>
                  <div className="pad-resize-row">
                    <div className="mini-dim-ctrl">
                      <span>W</span>
                      <button
                        onClick={() =>
                          onUpdatePad(pad.id, { colSpan: Math.max(1, pad.colSpan - 1) })
                        }
                        title="Narrower"
                      >
                        -
                      </button>
                      <strong>{clampedColSpan}</strong>
                      <button
                        onClick={() =>
                          onUpdatePad(pad.id, {
                            colSpan: Math.min(layout.columns, pad.colSpan + 1),
                          })
                        }
                        title="Wider"
                      >
                        +
                      </button>
                    </div>
                    <div className="mini-dim-ctrl">
                      <span>H</span>
                      <button
                        onClick={() =>
                          onUpdatePad(pad.id, { rowSpan: Math.max(1, pad.rowSpan - 1) })
                        }
                        title="Shorter"
                      >
                        -
                      </button>
                      <strong>{pad.rowSpan}</strong>
                      <button
                        onClick={() =>
                          onUpdatePad(pad.id, { rowSpan: Math.min(3, pad.rowSpan + 1) })
                        }
                        title="Taller"
                      >
                        +
                      </button>
                    </div>
                  </div>

                  <div className="pad-edit-bottom">
                    <button
                      title="Move Left"
                      disabled={idx === 0}
                      onClick={() => onReorderPad(idx, idx - 1)}
                    >
                      <ArrowLeft size={11} />
                    </button>
                    <button
                      title="Move Right"
                      disabled={idx === pads.length - 1}
                      onClick={() => onReorderPad(idx, idx + 1)}
                    >
                      <ArrowRight size={11} />
                    </button>
                    <button
                      title="Cycle Color"
                      onClick={() => {
                        const curr = PAD_SWATCHES.indexOf(pad.color);
                        const next = PAD_SWATCHES[(curr + 1) % PAD_SWATCHES.length];
                        onUpdatePad(pad.id, { color: next });
                      }}
                    >
                      <span className="swatch-dot" style={{ background: pad.color }} />
                    </button>
                    <button title="Duplicate Pad" onClick={() => onDuplicatePad(pad.id)}>
                      <Copy size={11} />
                    </button>
                    <button
                      className="danger"
                      title="Delete Pad"
                      disabled={pads.length <= 1}
                      onClick={() => onDeletePad(pad.id)}
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
};
