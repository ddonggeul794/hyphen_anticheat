import { useEffect, useRef, useState } from 'react';
import type { SeatFrame } from '../../engine/seats';
import { drawSeats } from '../../shared/drawPoses';
import { seatLabel } from '../cameras';
import type { LiveState } from '../live';
import type { RemoteCamera } from '../screens/Setup';

// 다른 기기 카메라 한 대의 실시간 영상 칸. 이 칸이 화면에 있는 동안만 두 기기를 직접 연결하고, 닫히면 끊는다.
// 영상은 <video>로 보여주기만 하고 저장하지 않는다. 좌석 영역은 그 카메라 기기에서 그린 사각형을 겹쳐 그린다.

export function RemoteLiveView({ cam, open, registered, flagged, hidden }: {
  cam: RemoteCamera;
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
  const props = useRef({ registered, flagged, hidden, cam });
  props.current = { registered, flagged, hidden, cam };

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
      drawSeats(ctx, {
        seats: p.cam.seats, zones: p.cam.zones, frames,
        registered: new Set(p.registered), flagged: new Set(p.flagged), draft: null, mirror: false, label: seatLabel,
      });
    };
    draw();
    const id = setInterval(draw, 500);
    return () => clearInterval(id);
  }, []);

  const w = cam.size.w || 640;
  const h = cam.size.h || 480;
  return (
    <div className="livetile">
      <div className="row" style={{ marginBottom: 4 }}>
        <strong>카메라 {cam.camNo} · {cam.name}</strong>
        <span className="muted">{st.phase === 'live' ? '직접 연결 · 저장 안 함' : st.phase === 'connecting' ? '연결 중…' : ''}</span>
      </div>
      <div className="camview" style={{ aspectRatio: `${w} / ${h}`, background: '#111' }}>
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
