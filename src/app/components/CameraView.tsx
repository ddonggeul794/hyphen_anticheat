import { useEffect, useRef, type PointerEvent } from 'react';
import { rectFromPoints, type Rect, type SeatArea } from '../../engine/seats';
import type { Vec2 } from '../../engine/types';
import { drawPoses, drawSeats } from '../../shared/drawPoses';
import { seatLabel } from '../cameras';
import type { CameraNode } from '../CameraNode';

// 카메라 영상 위에 관절 점과 좌석 영역을 그린다. 영상은 화면에 보여주기만 하고 저장하지 않는다.
// draw가 있으면 끌어서 사각형을 그린다 (좌석 영역·통로·자리 이동 조정).

export function CameraView({
  node,
  seats,
  zones,
  registered = [],
  flagged = [],
  hidden = [],
  mirror,
  draw,
  showPoses = true,
}: {
  node: CameraNode;
  seats: SeatArea[];
  zones: Rect[];
  registered?: string[];
  flagged?: string[];
  /** 가려진 좌석 (점선 + "가려짐") */
  hidden?: string[];
  mirror: boolean;
  draw?: { kind: 'seat' | 'zone'; onRect: (r: Rect) => void } | null;
  showPoses?: boolean;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const draftRef = useRef<{ start: Vec2; rect: Rect } | null>(null);
  const props = useRef({ seats, zones, registered, flagged, hidden, mirror, draw, showPoses });
  props.current = { seats, zones, registered, flagged, hidden, mirror, draw, showPoses };

  // 같은 카메라 stream을 화면용 video에 붙인다 (분석용 video와 별개, 저장 안 함)
  useEffect(() => {
    const v = videoRef.current!;
    v.srcObject = node.mediaStream;
    void v.play().catch(() => undefined);
    return () => {
      v.srcObject = null;
    };
  }, [node, node.mediaStream]);

  useEffect(() => {
    const canvas = canvasRef.current!;
    const ctx = canvas.getContext('2d')!;
    const render = () => {
      const p = props.current;
      if (canvas.width !== node.size.w || canvas.height !== node.size.h) {
        canvas.width = node.size.w;
        canvas.height = node.size.h;
      }
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const d = draftRef.current;
      const frames = node.lastSeatFrames.map((f) =>
        p.hidden.includes(f.seatId) ? { ...f, status: 'missing' as const } : f,
      );
      drawSeats(ctx, {
        seats: p.seats,
        zones: p.zones,
        frames,
        registered: new Set(p.registered.length ? p.registered : p.seats.map((s) => s.id)),
        flagged: new Set(p.flagged),
        draft: d && p.draw ? { rect: d.rect, kind: p.draw.kind } : null,
        mirror: p.mirror,
        label: seatLabel,
      });
      if (p.showPoses) drawPoses(ctx, node.lastFrame, node.lastSeatFrames.filter((f) => f.poseIndex >= 0).map((f) => f.poseIndex));
    };
    const off = node.onFrame(render);
    // 프레임이 없을 때(그리는 중)도 갱신
    const timer = setInterval(() => draftRef.current && render(), 50);
    render();
    return () => {
      off();
      clearInterval(timer);
    };
  }, [node]);

  const toVideo = (e: PointerEvent<HTMLDivElement>): Vec2 => {
    const r = e.currentTarget.getBoundingClientRect();
    const vx = (e.clientX - r.left) / r.width;
    return { x: props.current.mirror ? 1 - vx : vx, y: (e.clientY - r.top) / r.height };
  };

  return (
    <div
      className="camview"
      style={{ aspectRatio: `${node.size.w} / ${node.size.h}`, transform: mirror ? 'scaleX(-1)' : undefined, cursor: draw ? 'crosshair' : undefined, touchAction: draw ? 'none' : undefined }}
      onPointerDown={(e) => {
        if (!draw) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        const p = toVideo(e);
        draftRef.current = { start: p, rect: rectFromPoints(p, p) };
      }}
      onPointerMove={(e) => {
        const d = draftRef.current;
        if (d) d.rect = rectFromPoints(d.start, toVideo(e));
      }}
      onPointerUp={() => {
        const d = draftRef.current;
        draftRef.current = null;
        if (d && draw && d.rect.w > 0.02 && d.rect.h > 0.02) draw.onRect(d.rect);
      }}
    >
      <video ref={videoRef} muted playsInline />
      <canvas ref={canvasRef} />
    </div>
  );
}
