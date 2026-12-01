import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Copy,
  Download,
  GripVertical,
  Minus,
  Music,
  Play,
  Plus,
  Repeat,
  Square,
  Trash2,
  Volume2,
  VolumeX,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { PadConfig, SamplingClip, TimelinePlacement, TimelineTrack } from '../types';
import { audioEngine } from '../audio/engine';

interface MusicSheetTimelineProps {
  bpm: number;
  swing: number;
  metronomeOn: boolean;
  pads: PadConfig[];
  tracks: TimelineTrack[];
  samplings: SamplingClip[];
  placements: TimelinePlacement[];
  onAddTrack: () => void;
  onUpdateTrack: (trackId: string, patch: Partial<TimelineTrack>) => void;
  onDeleteTrack: (trackId: string) => void;
  onAddPlacement: (placement: TimelinePlacement) => void;
  onUpdatePlacement: (id: string, patch: Partial<TimelinePlacement>) => void;
  onDeletePlacement: (id: string) => void;
  onCreateOneShotSampling: (pad: PadConfig) => void;
  onUpdateSampling: (clipId: string, patch: Partial<SamplingClip>) => void;
  onPreviewSampling: (clip: SamplingClip) => void;
}

const TRACK_HEIGHT = 86;

export const MusicSheetTimeline: React.FC<MusicSheetTimelineProps> = ({
  bpm,
  swing,
  metronomeOn,
  pads,
  tracks,
  samplings,
  placements,
  onAddTrack,
  onUpdateTrack,
  onDeleteTrack,
  onAddPlacement,
  onUpdatePlacement,
  onDeletePlacement,
  onCreateOneShotSampling,
  onUpdateSampling,
  onPreviewSampling,
}) => {
  const [totalBars, setTotalBars] = useState(12);
  const [pxPerBeat, setPxPerBeat] = useState(34);
  const [snapBeats, setSnapBeats] = useState<number>(1); // 4 = Bar, 1 = Beat, 0.25 = 16th
  const [sheetStyle, setSheetStyle] = useState<'hybrid' | 'staff' | 'daw'>('hybrid');
  const [loopSong, setLoopSong] = useState(true);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playheadBeat, setPlayheadBeat] = useState(0);
  const [selectedPlacementId, setSelectedPlacementId] = useState<string | null>(
    placements[0]?.id ?? null
  );
  const [exporting, setExporting] = useState(false);
  const [draggingClipId, setDraggingClipId] = useState<string | null>(null);
  const [editingStaffClipId, setEditingStaffClipId] = useState<string | null>(null);
  const [selectedNoteId, setSelectedNoteId] = useState<string | null>(null);
  const noteDragRef = useRef<{
    clipId: string;
    noteId: string;
    startY: number;
    origPitch: number;
    lastPitch: number;
  } | null>(null);

  // Dragging / resizing placed blocks
  const dragStateRef = useRef<{
    mode: 'move' | 'resize';
    placementId: string;
    startX: number;
    startY: number;
    origStartBeat: number;
    origLengthBeats: number;
    origTrackIdx: number;
  } | null>(null);

  const totalBeats = totalBars * 4;
  const timelineWidth = totalBeats * pxPerBeat;

  // Refs for accurate Web Audio song playback
  const tracksRef = useRef(tracks);
  tracksRef.current = tracks;
  const placementsRef = useRef(placements);
  placementsRef.current = placements;
  const clipsRef = useRef(samplings);
  clipsRef.current = samplings;
  const bpmRef = useRef(bpm);
  bpmRef.current = bpm;
  const swingRef = useRef(swing);
  swingRef.current = swing;
  const metroRef = useRef(metronomeOn);
  metroRef.current = metronomeOn;
  const loopRef = useRef(loopSong);
  loopRef.current = loopSong;
  const totalBeatsRef = useRef(totalBeats);
  totalBeatsRef.current = totalBeats;
  const playheadRef = useRef(playheadBeat);
  playheadRef.current = playheadBeat;

  const activeAudioNodesRef = useRef<AudioBufferSourceNode[]>([]);

  const stopSong = () => {
    setIsPlaying(false);
    activeAudioNodesRef.current.forEach((n) => {
      try {
        n.stop();
      } catch {
        // already stopped
      }
    });
    activeAudioNodesRef.current = [];
  };

  // Song timeline Web Audio lookahead playback engine
  useEffect(() => {
    if (!isPlaying) return;

    const ctx = audioEngine.ensureContext();
    let cursorBeat = playheadRef.current >= totalBeatsRef.current ? 0 : playheadRef.current;
    let nextTickTime = ctx.currentTime + 0.04;
    // Schedule in 16th-note (0.25 beat) precision ticks
    const stepBeats = 0.25;
    let cancelled = false;

    const timer = window.setInterval(() => {
      if (cancelled) return;
      const lookahead = 0.12;

      while (nextTickTime < ctx.currentTime + lookahead) {
        const beatNow = cursorBeat;
        const beatSec = 60 / bpmRef.current;
        const tickDur = beatSec * stepBeats;
        const isOdd16th = Math.round(beatNow * 4) % 2 === 1;
        const fireTime = nextTickTime + (isOdd16th ? swingRef.current * tickDur : 0);

        // Metronome
        if (metroRef.current && Math.abs(beatNow - Math.round(beatNow)) < 0.001) {
          audioEngine.triggerMetronome(Math.round(beatNow) % 4 === 0, fireTime);
        }

        const currTracks = tracksRef.current;
        const anySolo = currTracks.some((tr) => tr.solo);

        placementsRef.current.forEach((pl) => {
          const track = currTracks.find((tr) => tr.id === pl.trackId);
          if (!track || track.muted || (anySolo && !track.solo)) return;
          if (beatNow < pl.startBeat - 0.0001 || beatNow >= pl.startBeat + pl.lengthBeats - 0.0001) {
            return;
          }

          const clip = clipsRef.current.find((c) => c.id === pl.clipId);
          if (!clip) return;

          const clipBeats = Math.max(0.25, clip.bars * 4);
          const relBeat = (beatNow - pl.startBeat) % clipBeats;

          if (clip.kind === 'audio' && clip.audioSampleId) {
            // Fire audio sample right at start of each loop cycle
            if (relBeat < 0.001) {
              const buf = audioEngine.getSampleBuffer(clip.audioSampleId);
              if (buf) {
                const availBeats = pl.startBeat + pl.lengthBeats - beatNow;
                const src = ctx.createBufferSource();
                src.buffer = buf;
                const rate = Math.pow(2, (pl.pitchOffset || 0) / 12);
                src.playbackRate.setValueAtTime(rate, fireTime);
                const g = ctx.createGain();
                g.gain.setValueAtTime(track.volume * pl.gain, fireTime);
                src.connect(g);
                g.connect(ctx.destination);
                src.start(fireTime, 0, Math.min(buf.duration, availBeats * beatSec * rate));
                activeAudioNodesRef.current.push(src);
              }
            }
          } else if (clip.events) {
            const stepsPerBeat = (clip.stepsPerBar || 16) / 4;
            const targetStep = relBeat * stepsPerBeat;
            clip.events.forEach((evt) => {
              if (evt.step >= targetStep - 0.001 && evt.step < targetStep + 1 - 0.001) {
                const subOffset = ((evt.step - targetStep) / stepsPerBeat) * beatSec;
                audioEngine.triggerSound(evt.engine, evt.params, {
                  time: fireTime + Math.max(0, subOffset),
                  velocity: evt.velocity * track.volume * pl.gain,
                  pitchOffset: (evt.pitchOffset || 0) + (pl.pitchOffset || 0),
                });
              }
            });
          }
        });

        const uiBeat = beatNow;
        const delayMs = Math.max(0, (fireTime - ctx.currentTime) * 1000);
        window.setTimeout(() => {
          if (!cancelled) setPlayheadBeat(uiBeat);
        }, delayMs);

        cursorBeat = Number((cursorBeat + stepBeats).toFixed(4));
        nextTickTime += tickDur;

        if (cursorBeat >= totalBeatsRef.current) {
          if (loopRef.current) {
            cursorBeat = 0;
          } else {
            cancelled = true;
            window.setTimeout(() => stopSong(), delayMs + 80);
            break;
          }
        }
      }
    }, 25);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [isPlaying]);

  // Pointer drag/resize handlers for timeline placements
  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const ds = dragStateRef.current;
      if (!ds) return;
      const dx = e.clientX - ds.startX;
      const dy = e.clientY - ds.startY;
      const deltaBeats = Math.round(dx / pxPerBeat / snapBeats) * snapBeats;

      if (ds.mode === 'move') {
        const nextBeat = Math.max(0, Math.min(totalBeats - 0.25, ds.origStartBeat + deltaBeats));
        const rowShift = Math.round(dy / TRACK_HEIGHT);
        const nextTrackIdx = Math.max(0, Math.min(tracks.length - 1, ds.origTrackIdx + rowShift));
        onUpdatePlacement(ds.placementId, {
          startBeat: nextBeat,
          trackId: tracks[nextTrackIdx].id,
        });
      } else {
        const nextLen = Math.max(
          Math.max(0.25, snapBeats),
          Math.min(totalBeats - ds.origStartBeat, ds.origLengthBeats + deltaBeats)
        );
        onUpdatePlacement(ds.placementId, { lengthBeats: nextLen });
      }
    };

    const onUp = () => {
      dragStateRef.current = null;
      noteDragRef.current = null;
    };

    const onNoteMove = (e: PointerEvent) => {
      const nd = noteDragRef.current;
      if (!nd) return;
      const dy = nd.startY - e.clientY;
      const deltaSemis = Math.round(dy / 7);
      const nextPitch = Math.max(-12, Math.min(18, nd.origPitch + deltaSemis));
      if (nextPitch === nd.lastPitch) return;
      nd.lastPitch = nextPitch;

      const clip = clipsRef.current.find((c) => c.id === nd.clipId);
      if (!clip || !clip.events) return;
      const targetEvt = clip.events.find((ev) => ev.id === nd.noteId);
      if (targetEvt) {
        audioEngine.triggerSound(targetEvt.engine, targetEvt.params, {
          velocity: targetEvt.velocity,
          pitchOffset: nextPitch,
        });
      }
      onUpdateSampling(nd.clipId, {
        events: clip.events.map((ev) =>
          ev.id === nd.noteId ? { ...ev, pitchOffset: nextPitch } : ev
        ),
      });
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointermove', onNoteMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointermove', onNoteMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [pxPerBeat, snapBeats, totalBeats, tracks, onUpdatePlacement, onUpdateSampling]);

  const selectedPlacement = useMemo(
    () => placements.find((p) => p.id === selectedPlacementId) ?? null,
    [placements, selectedPlacementId]
  );

  const selectedClip = useMemo(
    () => (selectedPlacement ? samplings.find((c) => c.id === selectedPlacement.clipId) : null),
    [selectedPlacement, samplings]
  );

  const insertClipAt = (clip: SamplingClip, trackId: string, startBeat: number) => {
    const snapped = Math.max(0, Math.round(startBeat / snapBeats) * snapBeats);
    const defaultLen = Math.max(0.5, clip.bars * 4);
    const id = `pl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    onAddPlacement({
      id,
      clipId: clip.id,
      trackId,
      startBeat: snapped,
      lengthBeats: defaultLen,
      gain: 1.0,
      pitchOffset: 0,
    });
    setSelectedPlacementId(id);
  };

  const handleExportWav = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const endBeat = Math.max(
        16,
        ...placements.map((p) => p.startBeat + p.lengthBeats)
      );
      const wavBlob = await audioEngine.renderSongToWav(
        bpm,
        endBeat,
        tracks,
        placements,
        samplings
      );
      const url = URL.createObjectURL(wavBlob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `thumb-machine-${bpm}bpm.wav`;
      a.click();
      URL.revokeObjectURL(url);
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="sheet-workspace">
      {/* Left Sampling Bin (Drag onto the Music Sheet!) */}
      <aside className="panel sheet-bin">
        <div className="panel-toolbar">
          <div className="panel-heading">
            <Music size={14} />
            <span>SAMPLINGS BIN</span>
          </div>
          <span className="count-pill">{samplings.length}</span>
        </div>

        <div className="bin-hint">
          Drag any sampling onto the Music Sheet, or click <strong>+</strong> to place at the playhead.
        </div>

        <div className="sheet-bin-scroll">
          {samplings.map((clip) => (
            <div
              key={clip.id}
              draggable
              onDragStart={(e) => {
                setDraggingClipId(clip.id);
                e.dataTransfer.setData('text/plain', clip.id);
              }}
              onDragEnd={() => setDraggingClipId(null)}
              className="bin-clip-item"
              style={{ '--clip-color': clip.color } as React.CSSProperties}
            >
              <div className="bin-clip-left">
                <GripVertical size={13} className="grip-ico" />
                <div>
                  <div className="bin-clip-name">{clip.name}</div>
                  <div className="bin-clip-meta">
                    {clip.kind === 'audio'
                      ? `Audio · ${(clip.durationSec ?? 1).toFixed(1)}s`
                      : `${clip.bars} Bar${clip.bars > 1 ? 's' : ''} · ${
                          clip.events?.length ?? 0
                        } notes`}
                  </div>
                </div>
              </div>
              <div className="bin-clip-btns">
                <button
                  className="mini-sq-btn"
                  title="Audition sampling"
                  onClick={() => onPreviewSampling(clip)}
                >
                  <Play size={11} />
                </button>
                <button
                  className="mini-sq-btn accent"
                  title="Insert on first track at playhead"
                  onClick={() => insertClipAt(clip, tracks[0]?.id ?? 'trk-drums', playheadBeat)}
                >
                  <Plus size={12} />
                </button>
              </div>
            </div>
          ))}

          {/* Quick one-shot samplings from current pads */}
          <div className="bin-subsection-title">QUICK ONE-SHOT FROM PADS</div>
          <div className="oneshot-pad-chips">
            {pads.slice(0, 12).map((pad) => (
              <button
                key={pad.id}
                className="oneshot-chip"
                style={{ '--chip-color': pad.color } as React.CSSProperties}
                onClick={() => onCreateOneShotSampling(pad)}
                title={`Create a 1-beat sampling of ${pad.label} and add to bin`}
              >
                <span className="lane-dot" style={{ background: pad.color }} />
                + {pad.label}
              </button>
            ))}
          </div>
        </div>
      </aside>

      {/* Main Music Sheet & Multi-Track Song Timeline */}
      <section className="panel sheet-main">
        <div className="panel-toolbar">
          <div className="toolbar-left">
            <div className="panel-heading">
              <span>MUSIC SHEET &amp; SONG TIMELINE</span>
            </div>

            <button
              className={`btn-transport ${isPlaying ? 'is-playing' : ''}`}
              onClick={() => (isPlaying ? stopSong() : setIsPlaying(true))}
            >
              {isPlaying ? <Square size={13} /> : <Play size={13} />}
              {isPlaying ? 'Stop Song' : 'Play Song'}
            </button>

            <button
              className={`btn-chip ${loopSong ? 'btn-accent' : ''}`}
              onClick={() => setLoopSong((l) => !l)}
              title="Loop song arrangement"
            >
              <Repeat size={12} /> Loop
            </button>

            <span className="lcd-readout">
              BAR {Math.floor(playheadBeat / 4) + 1}.{Math.floor(playheadBeat % 4) + 1}
            </span>
          </div>

          <div className="toolbar-right">
            <div className="seg-group" title="Sheet visual style">
              <button
                className={sheetStyle === 'hybrid' ? 'active' : ''}
                onClick={() => setSheetStyle('hybrid')}
              >
                Hybrid Sheet
              </button>
              <button
                className={sheetStyle === 'staff' ? 'active' : ''}
                onClick={() => setSheetStyle('staff')}
              >
                Staff Notation
              </button>
              <button
                className={sheetStyle === 'daw' ? 'active' : ''}
                onClick={() => setSheetStyle('daw')}
              >
                Timeline
              </button>
            </div>

            <select
              className="compact-select"
              value={snapBeats}
              onChange={(e) => setSnapBeats(Number(e.target.value))}
              title="Snap grid resolution"
            >
              <option value={4}>Snap: 1 Bar</option>
              <option value={2}>Snap: ½ Bar</option>
              <option value={1}>Snap: 1 Beat</option>
              <option value={0.25}>Snap: 16th</option>
            </select>

            <button
              className="btn-chip"
              onClick={() => setPxPerBeat((z) => Math.max(18, z - 6))}
              title="Zoom out"
            >
              <ZoomOut size={13} />
            </button>
            <button
              className="btn-chip"
              onClick={() => setPxPerBeat((z) => Math.min(64, z + 6))}
              title="Zoom in"
            >
              <ZoomIn size={13} />
            </button>

            <div className="stepper-group" title="Adjust total bars on the Music Sheet (1–128)">
              <span className="stepper-label">BARS</span>
              <button
                className="stepper-btn"
                onClick={() => {
                  const next = Math.max(1, totalBars - 1);
                  setTotalBars(next);
                  setPlayheadBeat((pb) => Math.min(pb, next * 4 - 0.25));
                }}
                disabled={totalBars <= 1}
                title="Subtract 1 bar"
              >
                <Minus size={12} />
              </button>
              <span className="stepper-val">{totalBars}</span>
              <button
                className="stepper-btn"
                onClick={() => setTotalBars((b) => Math.min(128, b + 1))}
                disabled={totalBars >= 128}
                title="Add 1 bar"
              >
                <Plus size={12} />
              </button>
            </div>
            <button
              className="btn-chip"
              onClick={() => {
                const next = Math.max(1, totalBars - 4);
                setTotalBars(next);
                setPlayheadBeat((pb) => Math.min(pb, next * 4 - 0.25));
              }}
              disabled={totalBars <= 1}
              title="Subtract 4 bars"
            >
              -4
            </button>
            <button
              className="btn-chip"
              onClick={() => setTotalBars((b) => Math.min(128, b + 4))}
              disabled={totalBars >= 128}
              title="Add 4 bars"
            >
              +4
            </button>
            <button className="btn-chip" onClick={onAddTrack} title="Add a new staff track">
              +Track
            </button>
            <button
              className="btn-primary-sm"
              onClick={handleExportWav}
              disabled={exporting || placements.length === 0}
              title="Render entire song arrangement to stereo WAV"
            >
              <Download size={13} /> {exporting ? 'Rendering...' : 'Export WAV'}
            </button>
          </div>
        </div>

        {/* Scrollable Sheet + Tracks Canvas */}
        <div className="sheet-scroll-area">
          <div className="sheet-grid-inner" style={{ width: `${188 + timelineWidth}px` }}>
            {/* Measure Ruler */}
            <div className="sheet-ruler-row">
              <div className="track-header-corner">
                <span className="time-sig">4/4</span>
                <span className="tempo-sig">♩ = {bpm}</span>
              </div>
              <div
                className="measure-ruler"
                style={{ width: `${timelineWidth}px` }}
                onClick={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  const beat = Math.max(0, (e.clientX - rect.left) / pxPerBeat);
                  setPlayheadBeat(Math.floor(beat * 4) / 4);
                }}
              >
                {Array.from({ length: totalBars }, (_, barIdx) => (
                  <div
                    key={barIdx}
                    className="ruler-bar"
                    style={{ left: `${barIdx * 4 * pxPerBeat}px`, width: `${4 * pxPerBeat}px` }}
                  >
                    <span className="ruler-bar-num">Bar {barIdx + 1}</span>
                    <div className="ruler-subticks">
                      <span>·</span>
                      <span>2</span>
                      <span>3</span>
                      <span>4</span>
                    </div>
                  </div>
                ))}
                <div
                  className="playhead-cap"
                  style={{ left: `${playheadBeat * pxPerBeat}px` }}
                />
              </div>
            </div>

            {/* Tracks & Staff Lanes */}
            <div className="sheet-tracks-wrap">
              {tracks.map((track, trackIdx) => {
                const trackPlacements = placements.filter((p) => p.trackId === track.id);
                return (
                  <div
                    key={track.id}
                    className={`sheet-track-row style-${sheetStyle}`}
                    style={{ height: `${TRACK_HEIGHT}px` }}
                  >
                    {/* Track Header */}
                    <div
                      className="track-header"
                      style={{ '--track-color': track.color } as React.CSSProperties}
                    >
                      <div className="track-header-top">
                        <span className="clef-glyph" title="Music Staff Track">
                          {trackIdx === 0 ? '𝄥' : '𝄞'}
                        </span>
                        <input
                          className="track-name-input"
                          value={track.name}
                          onChange={(e) => onUpdateTrack(track.id, { name: e.target.value })}
                        />
                        {tracks.length > 1 && (
                          <button
                            className="track-del-btn"
                            onClick={() => onDeleteTrack(track.id)}
                            title="Delete track"
                          >
                            <Trash2 size={11} />
                          </button>
                        )}
                      </div>
                      <div className="track-header-controls">
                        <button
                          className={`trk-btn ${track.muted ? 'is-muted' : ''}`}
                          onClick={() => onUpdateTrack(track.id, { muted: !track.muted })}
                        >
                          {track.muted ? <VolumeX size={11} /> : <Volume2 size={11} />} M
                        </button>
                        <button
                          className={`trk-btn ${track.solo ? 'is-solo' : ''}`}
                          onClick={() => onUpdateTrack(track.id, { solo: !track.solo })}
                        >
                          S
                        </button>
                        <input
                          type="range"
                          className="trk-vol"
                          min={0}
                          max={1.2}
                          step={0.05}
                          value={track.volume}
                          onChange={(e) =>
                            onUpdateTrack(track.id, { volume: Number(e.target.value) })
                          }
                          title={`Track Volume: ${Math.round(track.volume * 100)}%`}
                        />
                      </div>
                    </div>

                    {/* Track Lane Canvas (Music Staff + Drop Target + Clips) */}
                    <div
                      className={`track-lane ${draggingClipId ? 'is-drop-ready' : ''}`}
                      style={{ width: `${timelineWidth}px` }}
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={(e) => {
                        e.preventDefault();
                        const clipId = e.dataTransfer.getData('text/plain') || draggingClipId;
                        const clip = samplings.find((c) => c.id === clipId);
                        if (!clip) return;
                        const rect = e.currentTarget.getBoundingClientRect();
                        const beat = (e.clientX - rect.left) / pxPerBeat;
                        insertClipAt(clip, track.id, beat);
                        setDraggingClipId(null);
                      }}
                    >
                      {/* 5-Line Musical Staff Background */}
                      {sheetStyle !== 'daw' && (
                        <div className="staff-lines" aria-hidden="true">
                          <span />
                          <span />
                          <span />
                          <span />
                          <span />
                        </div>
                      )}

                      {/* Barlines & Beat Subdivisions */}
                      {Array.from({ length: totalBars }, (_, barIdx) => (
                        <div
                          key={barIdx}
                          className="lane-bar-bg"
                          style={{
                            left: `${barIdx * 4 * pxPerBeat}px`,
                            width: `${4 * pxPerBeat}px`,
                          }}
                        />
                      ))}

                      {/* Placed Sampling Clips */}
                      {trackPlacements.map((pl) => {
                        const clip = samplings.find((c) => c.id === pl.clipId);
                        if (!clip) return null;
                        const leftPx = pl.startBeat * pxPerBeat;
                        const widthPx = Math.max(18, pl.lengthBeats * pxPerBeat);
                        const clipBeats = Math.max(0.25, clip.bars * 4);
                        const numLoops = Math.ceil(pl.lengthBeats / clipBeats);
                        const isSelected = pl.id === selectedPlacementId;

                        return (
                          <div
                            key={pl.id}
                            className={`placed-clip ${isSelected ? 'is-selected' : ''} style-${sheetStyle}`}
                            style={{
                              left: `${leftPx}px`,
                              width: `${widthPx}px`,
                              '--clip-color': clip.color,
                            } as React.CSSProperties}
                            onDoubleClick={(e) => {
                              e.stopPropagation();
                              if (clip.kind !== 'audio') {
                                setEditingStaffClipId(clip.id);
                                setSelectedNoteId(clip.events?.[0]?.id ?? null);
                              }
                            }}
                            onPointerDown={(e) => {
                              if ((e.target as HTMLElement).dataset.resizeHandle) return;
                              e.stopPropagation();
                              setSelectedPlacementId(pl.id);
                              dragStateRef.current = {
                                mode: 'move',
                                placementId: pl.id,
                                startX: e.clientX,
                                startY: e.clientY,
                                origStartBeat: pl.startBeat,
                                origLengthBeats: pl.lengthBeats,
                                origTrackIdx: trackIdx,
                              };
                            }}
                          >
                            <div className="placed-clip-header">
                              <span className="placed-clip-title">{clip.name}</span>
                              {pl.pitchOffset !== 0 && (
                                <span className="placed-pitch-badge">
                                  {pl.pitchOffset > 0 ? `+${pl.pitchOffset}st` : `${pl.pitchOffset}st`}
                                </span>
                              )}
                            </div>

                            {/* Visual Musical Notation / Waveform Content */}
                            <div className="placed-clip-body">
                              {clip.kind === 'audio' && clip.waveformPeaks ? (
                                <svg
                                  className="clip-svg"
                                  viewBox={`0 0 ${Math.max(100, widthPx)} 54`}
                                  preserveAspectRatio="none"
                                >
                                  {Array.from({ length: numLoops }, (_, lIdx) => {
                                    const segW = (clipBeats / pl.lengthBeats) * Math.max(100, widthPx);
                                    const segX = lIdx * segW;
                                    const peaks = clip.waveformPeaks!;
                                    return (
                                      <g key={lIdx}>
                                        {peaks.map((pk, pi) => {
                                          const bx = segX + (pi / peaks.length) * segW;
                                          const bh = Math.max(3, pk * 42);
                                          return (
                                            <rect
                                              key={pi}
                                              x={bx}
                                              y={27 - bh / 2}
                                              width={Math.max(1.4, segW / peaks.length - 0.8)}
                                              height={bh}
                                              fill={clip.color}
                                              opacity={0.85}
                                              rx={1}
                                            />
                                          );
                                        })}
                                      </g>
                                    );
                                  })}
                                </svg>
                              ) : (
                                <svg
                                  className="clip-svg"
                                  viewBox={`0 0 ${Math.max(60, widthPx)} 54`}
                                  preserveAspectRatio="none"
                                >
                                  {Array.from({ length: numLoops }, (_, lIdx) => {
                                    const loopBeatStart = lIdx * clipBeats;
                                    const stepsPerBeat = (clip.stepsPerBar || 16) / 4;
                                    return (
                                      <g key={lIdx}>
                                        {lIdx > 0 && (
                                          <line
                                            x1={(loopBeatStart / pl.lengthBeats) * Math.max(60, widthPx)}
                                            y1={0}
                                            x2={(loopBeatStart / pl.lengthBeats) * Math.max(60, widthPx)}
                                            y2={54}
                                            stroke="rgba(255,255,255,0.22)"
                                            strokeDasharray="3 3"
                                          />
                                        )}
                                        {(clip.events ?? []).map((ev) => {
                                          const evBeat = loopBeatStart + ev.step / stepsPerBeat;
                                          if (evBeat >= pl.lengthBeats - 0.01) return null;
                                          const x =
                                            (evBeat / pl.lengthBeats) * Math.max(60, widthPx) + 4;
                                          // Place notehead vertically on staff according to instrument pitch
                                          const pitchHash =
                                            ev.engine === 'kick'
                                              ? 44
                                              : ev.engine === 'snare' || ev.engine === 'clap'
                                              ? 29
                                              : ev.engine === 'hihat' || ev.engine === 'cymbal'
                                              ? 13
                                              : Math.max(
                                                  10,
                                                  Math.min(
                                                    44,
                                                    30 - (ev.pitchOffset || 0) * 1.6
                                                  )
                                                );

                                          return (
                                            <g key={`${lIdx}-${ev.id}`}>
                                              {/* Stem */}
                                              <line
                                                x1={x + 3.2}
                                                y1={pitchHash}
                                                x2={x + 3.2}
                                                y2={Math.max(4, pitchHash - 18)}
                                                stroke={ev.color}
                                                strokeWidth={1.35}
                                                opacity={0.9}
                                              />
                                              {/* Notehead (x-head for hi-hats, oval notehead for pitched/drums) */}
                                              {ev.engine === 'hihat' || ev.engine === 'cymbal' ? (
                                                <g stroke={ev.color} strokeWidth={1.6}>
                                                  <line x1={x - 3} y1={pitchHash - 3} x2={x + 3} y2={pitchHash + 3} />
                                                  <line x1={x - 3} y1={pitchHash + 3} x2={x + 3} y2={pitchHash - 3} />
                                                </g>
                                              ) : (
                                                <ellipse
                                                  cx={x}
                                                  cy={pitchHash}
                                                  rx={3.8}
                                                  ry={2.8}
                                                  fill={ev.color}
                                                  transform={`rotate(-18 ${x} ${pitchHash})`}
                                                />
                                              )}
                                            </g>
                                          );
                                        })}
                                      </g>
                                    );
                                  })}
                                </svg>
                              )}
                            </div>

                            {/* Right-edge drag handle to loop / trim sampling */}
                            <div
                              className="clip-resize-handle"
                              data-resize-handle="true"
                              title="Drag to loop or trim sampling"
                              onPointerDown={(e) => {
                                e.stopPropagation();
                                setSelectedPlacementId(pl.id);
                                dragStateRef.current = {
                                  mode: 'resize',
                                  placementId: pl.id,
                                  startX: e.clientX,
                                  startY: e.clientY,
                                  origStartBeat: pl.startBeat,
                                  origLengthBeats: pl.lengthBeats,
                                  origTrackIdx: trackIdx,
                                };
                              }}
                            />
                          </div>
                        );
                      })}

                      {/* Live Vertical Playhead Line */}
                      <div
                        className="playhead-line"
                        style={{ left: `${playheadBeat * pxPerBeat}px` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* Interactive Staff Note Editor Drawer (Drag individual notes up/down on the staff!) */}
        {editingStaffClipId && (() => {
          const editClip = samplings.find((c) => c.id === editingStaffClipId);
          if (!editClip || !editClip.events) return null;
          const totalClipSteps = Math.max(4, Math.round(editClip.bars * (editClip.stepsPerBar || 16)));
          const selNote = editClip.events.find((ev) => ev.id === selectedNoteId) ?? null;

          const nudgeSelected = (delta: number) => {
            if (!selNote) return;
            const nextPitch = Math.max(-12, Math.min(18, (selNote.pitchOffset || 0) + delta));
            audioEngine.triggerSound(selNote.engine, selNote.params, {
              velocity: selNote.velocity,
              pitchOffset: nextPitch,
            });
            onUpdateSampling(editClip.id, {
              events: editClip.events!.map((ev) =>
                ev.id === selNote.id ? { ...ev, pitchOffset: nextPitch } : ev
              ),
            });
          };

          const deleteSelectedNote = () => {
            if (!selNote) return;
            onUpdateSampling(editClip.id, {
              events: editClip.events!.filter((ev) => ev.id !== selNote.id),
            });
            setSelectedNoteId(null);
          };

          return (
            <div className="staff-editor-drawer">
              <div className="staff-editor-header">
                <div className="panel-heading">
                  <span className="lane-dot" style={{ background: editClip.color }} />
                  <span>STAFF NOTE EDITOR — {editClip.name}</span>
                  <span className="muted-meta">
                    Drag any notehead UP or DOWN on the staff to change its pitch
                  </span>
                </div>
                <div className="toolbar-right">
                  {selNote && (
                    <>
                      <span className="lcd-readout">
                        {selNote.label}: {(selNote.pitchOffset || 0) >= 0 ? `+${selNote.pitchOffset || 0}` : selNote.pitchOffset}st
                      </span>
                      <button className="btn-chip" onClick={() => nudgeSelected(1)}>
                        ▲ Pitch +1
                      </button>
                      <button className="btn-chip" onClick={() => nudgeSelected(-1)}>
                        ▼ Pitch -1
                      </button>
                      <button className="btn-danger-xs" onClick={deleteSelectedNote}>
                        <Trash2 size={12} /> Del Note
                      </button>
                    </>
                  )}
                  <button className="btn-chip" onClick={() => onPreviewSampling(editClip)}>
                    <Play size={12} /> Preview
                  </button>
                  <button className="btn-chip" onClick={() => setEditingStaffClipId(null)}>
                    Done
                  </button>
                </div>
              </div>

              <div className="staff-editor-canvas">
                <svg className="staff-editor-svg" viewBox="0 0 920 140" preserveAspectRatio="none">
                  {/* 5 Musical Staff Lines */}
                  {[32, 50, 68, 86, 104].map((y) => (
                    <line
                      key={y}
                      x1={0}
                      y1={y}
                      x2={920}
                      y2={y}
                      stroke="rgba(255,255,255,0.18)"
                      strokeWidth={1}
                    />
                  ))}
                  {/* Beat vertical guides */}
                  {Array.from({ length: totalClipSteps }, (_, s) => (
                    <line
                      key={s}
                      x1={32 + (s / totalClipSteps) * 868}
                      y1={12}
                      x2={32 + (s / totalClipSteps) * 868}
                      y2={128}
                      stroke={s % 4 === 0 ? 'rgba(255,255,255,0.16)' : 'rgba(255,255,255,0.05)'}
                      strokeWidth={1}
                    />
                  ))}
                  {/* Draggable Noteheads */}
                  {editClip.events.map((ev) => {
                    const x = 32 + (ev.step / totalClipSteps) * 868 + 10;
                    const pitch = ev.pitchOffset || 0;
                    const y = Math.max(14, Math.min(126, 74 - pitch * 4.2));
                    const isSel = ev.id === selectedNoteId;
                    return (
                      <g
                        key={ev.id}
                        className="draggable-staff-note"
                        onPointerDown={(e) => {
                          e.stopPropagation();
                          setSelectedNoteId(ev.id);
                          audioEngine.triggerSound(ev.engine, ev.params, {
                            velocity: ev.velocity,
                            pitchOffset: pitch,
                          });
                          noteDragRef.current = {
                            clipId: editClip.id,
                            noteId: ev.id,
                            startY: e.clientY,
                            origPitch: pitch,
                            lastPitch: pitch,
                          };
                        }}
                      >
                        <line
                          x1={x + 6}
                          y1={y}
                          x2={x + 6}
                          y2={Math.max(8, y - 28)}
                          stroke={isSel ? '#fff' : ev.color}
                          strokeWidth={2}
                        />
                        <ellipse
                          cx={x}
                          cy={y}
                          rx={7.5}
                          ry={5.5}
                          fill={ev.color}
                          stroke={isSel ? '#fff' : 'rgba(0,0,0,0.6)'}
                          strokeWidth={isSel ? 2.2 : 1}
                          transform={`rotate(-18 ${x} ${y})`}
                        />
                        <text
                          x={x}
                          y={y + 17}
                          textAnchor="middle"
                          fill="#cbd5e1"
                          fontSize="9.5"
                          fontFamily="JetBrains Mono, monospace"
                        >
                          {pitch === 0 ? '0' : pitch > 0 ? `+${pitch}` : pitch}
                        </text>
                      </g>
                    );
                  })}
                </svg>
              </div>
            </div>
          );
        })()}

        {/* Bottom Selected Placement Bar */}
        <div className="sheet-footer-bar">
          {selectedPlacement && selectedClip ? (
            <>
              <div className="footer-clip-info">
                <span className="lane-dot" style={{ background: selectedClip.color }} />
                <strong>{selectedClip.name}</strong>
                <span className="muted-meta">
                  Start: Bar {Math.floor(selectedPlacement.startBeat / 4) + 1}.
                  {(selectedPlacement.startBeat % 4) + 1} · Length:{' '}
                  {(selectedPlacement.lengthBeats / 4).toFixed(2)} bars
                </span>
              </div>
              <div className="footer-clip-controls">
                <label className="inline-ctrl">
                  Transpose
                  <input
                    type="range"
                    min={-12}
                    max={12}
                    step={1}
                    value={selectedPlacement.pitchOffset}
                    onChange={(e) =>
                      onUpdatePlacement(selectedPlacement.id, {
                        pitchOffset: Number(e.target.value),
                      })
                    }
                  />
                  <span>
                    {selectedPlacement.pitchOffset > 0 ? '+' : ''}
                    {selectedPlacement.pitchOffset}st
                  </span>
                </label>

                <label className="inline-ctrl">
                  Gain
                  <input
                    type="range"
                    min={0.1}
                    max={1.3}
                    step={0.05}
                    value={selectedPlacement.gain}
                    onChange={(e) =>
                      onUpdatePlacement(selectedPlacement.id, { gain: Number(e.target.value) })
                    }
                  />
                  <span>{Math.round(selectedPlacement.gain * 100)}%</span>
                </label>

                {selectedClip.kind !== 'audio' && (
                  <button
                    className={`btn-chip ${editingStaffClipId === selectedClip.id ? 'btn-accent' : ''}`}
                    onClick={() => {
                      setEditingStaffClipId((curr) =>
                        curr === selectedClip.id ? null : selectedClip.id
                      );
                      setSelectedNoteId(selectedClip.events?.[0]?.id ?? null);
                    }}
                    title="Open Staff Note Editor to drag individual notes up/down"
                  >
                    <Music size={12} /> Edit Staff Notes
                  </button>
                )}

                <button
                  className="btn-chip"
                  onClick={() => {
                    const dup: TimelinePlacement = {
                      ...selectedPlacement,
                      id: `pl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                      startBeat: Math.min(
                        totalBeats - 0.5,
                        selectedPlacement.startBeat + selectedPlacement.lengthBeats
                      ),
                    };
                    onAddPlacement(dup);
                    setSelectedPlacementId(dup.id);
                  }}
                >
                  <Copy size={12} /> Duplicate
                </button>
                <button
                  className="btn-danger-xs"
                  onClick={() => {
                    onDeletePlacement(selectedPlacement.id);
                    setSelectedPlacementId(null);
                  }}
                >
                  <Trash2 size={12} /> Remove
                </button>
              </div>
            </>
          ) : (
            <div className="muted-meta">
              Click any placed sampling on the Music Sheet to transpose, adjust volume, loop, duplicate, or remove it.
            </div>
          )}
        </div>
      </section>
    </div>
  );
};
