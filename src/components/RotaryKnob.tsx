import React, { useRef, useState } from 'react';

interface RotaryKnobProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  color?: string;
  size?: number;
  logarithmic?: boolean;
  formatValue?: (v: number) => string;
  onChange: (value: number) => void;
}

export const RotaryKnob: React.FC<RotaryKnobProps> = ({
  label,
  value,
  min,
  max,
  step = 0.01,
  unit = '',
  color = '#ff5c28',
  size = 46,
  logarithmic = false,
  formatValue,
  onChange,
}) => {
  const [dragging, setDragging] = useState(false);
  const startY = useRef(0);
  const startNorm = useRef(0);

  const toNorm = (v: number) => {
    const clamped = Math.max(min, Math.min(max, v));
    if (logarithmic && min > 0) {
      return Math.log(clamped / min) / Math.log(max / min);
    }
    return (clamped - min) / (max - min);
  };

  const fromNorm = (n: number) => {
    const c = Math.max(0, Math.min(1, n));
    let raw: number;
    if (logarithmic && min > 0) {
      raw = min * Math.pow(max / min, c);
    } else {
      raw = min + c * (max - min);
    }
    const stepped = Math.round(raw / step) * step;
    return Math.max(min, Math.min(max, Number(stepped.toFixed(4))));
  };

  const norm = toNorm(value);
  const angle = -135 + norm * 270;

  const handlePointerDown = (e: React.PointerEvent) => {
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setDragging(true);
    startY.current = e.clientY;
    startNorm.current = norm;
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!dragging) return;
    const dy = startY.current - e.clientY;
    const sensitivity = e.shiftKey ? 450 : 145;
    const next = fromNorm(startNorm.current + dy / sensitivity);
    onChange(next);
  };

  const handlePointerUp = () => {
    setDragging(false);
  };

  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const delta = e.deltaY < 0 ? 0.035 : -0.035;
    onChange(fromNorm(norm + delta));
  };

  const handleDoubleClick = () => {
    // Reset to midpoint / neutral
    const mid = min < 0 && max > 0 ? 0 : fromNorm(0.5);
    onChange(mid);
  };

  const display = formatValue
    ? formatValue(value)
    : `${step >= 1 ? Math.round(value) : value.toFixed(step >= 0.1 ? 1 : 2)}${unit}`;

  const r = size * 0.39;
  const cx = size / 2;
  const cy = size / 2;
  const circumference = 2 * Math.PI * r;
  const arcTotal = circumference * (270 / 360);
  const arcFilled = arcTotal * norm;

  return (
    <div className="knob-wrap" title={`${label}: ${display} (drag up/down or scroll)`}>
      <div
        className={`knob-dial ${dragging ? 'is-dragging' : ''}`}
        style={{ width: size, height: size }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onWheel={handleWheel}
        onDoubleClick={handleDoubleClick}
      >
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
          {/* Track Arc */}
          <circle
            cx={cx}
            cy={cy}
            r={r}
            fill="none"
            stroke="#262a35"
            strokeWidth={3.2}
            strokeDasharray={`${arcTotal} ${circumference}`}
            strokeLinecap="round"
            transform={`rotate(135 ${cx} ${cy})`}
          />
          {/* Value Arc */}
          <circle
            cx={cx}
            cy={cy}
            r={r}
            fill="none"
            stroke={color}
            strokeWidth={3.2}
            strokeDasharray={`${arcFilled} ${circumference}`}
            strokeLinecap="round"
            transform={`rotate(135 ${cx} ${cy})`}
          />
          {/* Cap */}
          <circle
            cx={cx}
            cy={cy}
            r={size * 0.28}
            fill="#191c24"
            stroke="#323746"
            strokeWidth={1.2}
          />
          {/* Indicator Line */}
          <g transform={`rotate(${angle} ${cx} ${cy})`}>
            <line
              x1={cx}
              y1={cy - size * 0.08}
              x2={cx}
              y2={cy - size * 0.24}
              stroke={color}
              strokeWidth={2.2}
              strokeLinecap="round"
            />
          </g>
        </svg>
      </div>
      <div className="knob-label">{label}</div>
      <div className="knob-val">{display}</div>
    </div>
  );
};
