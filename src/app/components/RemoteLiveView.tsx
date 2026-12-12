import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { rectFromPoints, type Rect, type SeatArea, type SeatFrame } from '../../engine/seats';
import type { Vec2 } from '../../engine/types';
import { drawPoses, drawSeats } from '../../shared/drawPoses';
import { seatLabel } from '../cameras';
import type { LiveState } from '../live';
import type { RemoteCamera } from '../screens/Setup';

// 다른 기기 카메라 한 대의 실시간 영상 칸. 이 칸이 화면에 있는 동안만 두 기기를 직접 연결하고, 닫히면 끊는다.
// 영상은 <video>로 보여주기만 하고 저장하지 않는다. 좌석 영역을 겹쳐 그리고, draw가 있으면 끌어서 좌석·통로를 그린다 (인식 확인 화면).

export function RemoteLiveView({ cam, open, registered, flagged, hidden, seats, zones, draw, title = true, showPoses = true }: {
  /** 관절 점 표시 (좌표는 영상과 같은 직접 연결로 받음) */
  showPoses?: boolean;
  cam: RemoteCamera;
  /** 겹쳐 그릴 좌석·통로 (없으면 카메라 기기에서 받은 것) */
  seats?: SeatArea[];
  zones?: Rect[];
  draw?: { kind: 'seat' | 'zone'; onRect: (r: Rect) => void } | null;
  title?: boolean;
  open: (cameraId: string, onState: (s: LiveState) => void) => () => void;
  registered: string[];
  /** 주황 테두리로 보일 좌석 */
  flagged: string[];
  /** 가려진 좌석 (점선 + "안 보임") */
  hidden: string[];
}) {
  const [st, setSt] = useState<LiveState>({ phase: 'connecting', stream: null, error: null });
  const [attempt, setAttempt] = useState(0);
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const draftRef = useRef<{ start: Vec2; rect: Rect } | null>(null);
  const [stale, setStale] = useState(false);
  const staleRef = useRef(false);
  const props = useRef({ registered, flagged, hidden, cam, seats: seats ?? cam.seats, zones: zones ?? cam.zones, draw, showPoses, st });
  props.current = { registered, flagged, hidden, cam, seats: seats ?? cam.seats, zones: zones ?? cam.zones, draw, showPoses, st };

  useEffect(() => {
    if (!cam.on) {
      setSt({ phase: 'error', stream: null, error: '카메라 기기 연결이 끊겨 있습니다.' });
      return;
    }
    setSt({ phase: 'connecting', stream: null, error: null });
    return open(cam.cameraId, setSt);
  }, [cam.cameraId, cam.on, attempt]);

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    v.srcObject = st.stream;
    if (st.stream) void v.play().catch(() => undefined);
    return () => { v.srcObject = null; };
  }, [st.stream]);

  // 좌석 테두리: 상태가 바뀌어도 보이게 0.5초마다 다시 그린다
  useEffect(() => {
    const draw = () => {
      const c = canvasRef.current;
      const v = videoRef.current;
      if (!c) return;
      const p = props.current;
      const w = v?.videoWidth || p.cam.size.w || 640;
      const h = v?.videoHeight || p.cam.size.h || 480;
      if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
      const ctx = c.getContext('2d')!;
      ctx.clearRect(0, 0, w, h);
      const frames: SeatFrame[] = p.hidden.map((seatId) => ({ seatId, poseIndex: -1, status: 'missing' }));
      const d = draftRef.current;
      drawSeats(ctx, {
        seats: p.seats, zones: p.zones, frames,
        registered: new Set(p.registered.length ? p.registered : p.seats.map((s) => s.id)), flagged: new Set(p.flagged),
        draft: d && p.draw ? { rect: d.rect, kind: p.draw.kind } : null, mirror: false, label: seatLabel,
      });
      const ps = p.showPoses && p.st.phase === 'live' ? p.st.getPoses?.() : null;
      if (ps) drawPoses(ctx, ps.frame, ps.tracked, 0.6);
      // 관절 좌표가 3초 넘게 안 오면 알린다 (카메라 기기가 예전 버전이거나 사람이 안 보임)
      const stale = p.showPoses && p.st.phase === 'live' && (!ps || performance.now() - ps.at > 3000);
      if (stale !== staleRef.current) { staleRef.current = stale; setStale(stale); }
    };
    draw();
    const id = setInterval(draw, 100);
    return () => clearInterval(id);
  }, []);

  const w = cam.size.w || 640;
  const h = cam.size.h || 480;
  const toVideo = (e: PointerEvent<HTMLDivElement>): Vec2 => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
  };
  return (
    <div className="livetile">
      {title && (
        <div className="row" style={{ marginBottom: 4 }}>
          <strong>카메라 {cam.camNo} · {cam.name}</strong>
          <span className="muted">{st.phase === 'live' ? '직접 연결 · 저장 안 함' : st.phase === 'connecting' ? '연결 중…' : ''}</span>
        </div>
      )}
      {stale && <div className="warn" style={{ fontSize: 13, marginBottom: 4 }}>관절 정보가 오지 않습니다. 카메라 기기 앱을 완전히 껐다 켜 주세요.</div>}
      <div
        className="camview"
        style={{ aspectRatio: `${w} / ${h}`, background: '#111', cursor: draw ? 'crosshair' : undefined, touchAction: draw ? 'none' : undefined }}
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
        {st.phase !== 'live' && (
          <div className="liveover">
            {st.phase === 'connecting' ? '영상 연결 중…' : <>{st.error} {cam.on && <button onClick={() => setAttempt((n) => n + 1)}>다시 시도</button>}</>}
          </div>
        )}
      </div>
    </div>
  );
}
