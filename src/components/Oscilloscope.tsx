import React, { useEffect, useRef } from 'react';
import { audioEngine } from '../audio/engine';

export const Oscilloscope: React.FC<{ accent?: string }> = ({ accent = '#22d3ee' }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    let raf = 0;
    const draw = () => {
      const canvas = canvasRef.current;
      if (canvas) {
        const ctx = canvas.getContext('2d');
        if (ctx) {
          const w = canvas.width;
          const h = canvas.height;
          ctx.clearRect(0, 0, w, h);

          // Center grid line
          ctx.strokeStyle = 'rgba(255,255,255,0.08)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(0, h / 2);
          ctx.lineTo(w, h / 2);
          ctx.stroke();

          const analyser = audioEngine.getAnalyser();
          if (analyser) {
            const buf = new Uint8Array(analyser.fftSize);
            analyser.getByteTimeDomainData(buf);
            ctx.strokeStyle = accent;
            ctx.lineWidth = 1.8;
            ctx.shadowColor = accent;
            ctx.shadowBlur = 6;
            ctx.beginPath();
            const slice = w / buf.length;
            for (let i = 0; i < buf.length; i++) {
              const y = (buf[i] / 255) * h;
              const x = i * slice;
              if (i === 0) ctx.moveTo(x, y);
              else ctx.lineTo(x, y);
            }
            ctx.stroke();
            ctx.shadowBlur = 0;
          }
        }
      }
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [accent]);

  return (
    <div className="scope-display" title="Master Output Waveform">
      <canvas ref={canvasRef} width={144} height={34} />
    </div>
  );
};
