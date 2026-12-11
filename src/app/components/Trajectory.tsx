import { useEffect, useRef } from 'react';
import type { Group } from '../../engine/types';
import { centroidPath } from '../model';

// 의심 신호의 반복 동작 궤적 (중심 벡터의 손목 또는 코 x·y). 영상이 아니라 좌표에서 계산한 숫자만 그린다.
// 값은 정규화된 상대값이라 크기보다 모양을 본다. 화면 좌우는 카메라 기준.

export function Trajectory({ group, centroid }: { group: Group; centroid: number[] }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current!;
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const ctx = canvas.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#f6f7f9';
    ctx.fillRect(0, 0, w, h);
    const pts = centroidPath(group, centroid);
    if (pts.length < 2) return;
    const xs = pts.map((p) => p.x);
    const ys = pts.map((p) => p.y);
    const span = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys), 1e-6);
    const cx = (Math.max(...xs) + Math.min(...xs)) / 2;
    const cy = (Math.max(...ys) + Math.min(...ys)) / 2;
    const s = (Math.min(w, h) - 24) / span;
    const X = (x: number) => w / 2 + (x - cx) * s;
    const Y = (y: number) => h / 2 + (y - cy) * s; // y는 아래로 커짐 (영상 좌표와 같은 방향)
    pts.forEach((p, i) => {
      if (i === 0) return;
      const q = pts[i - 1]!;
      ctx.strokeStyle = `hsl(${30 + (i / pts.length) * 180}, 80%, 45%)`;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(X(q.x), Y(q.y));
      ctx.lineTo(X(p.x), Y(p.y));
      ctx.stroke();
    });
    ctx.fillStyle = '#1d2129';
    ctx.beginPath();
    ctx.arc(X(pts[0]!.x), Y(pts[0]!.y), 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.font = '11px system-ui';
    ctx.fillText('시작', X(pts[0]!.x) + 6, Y(pts[0]!.y) - 4);
  }, [group, centroid]);
  return <canvas ref={ref} style={{ width: '100%', height: 150, display: 'block', borderRadius: 6 }} />;
}
