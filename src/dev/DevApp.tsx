import { useCallback, useEffect, useRef, useState } from 'react';
import { axisCount, config, landmarkIndices } from '../engine/config';
import { createPoseDetector, visibleCount, type PoseDetector } from '../engine/pose';
import type { PoseFrame } from '../engine/types';
import { EnvCheck } from '../shared/EnvCheck';
import { FpsCounter } from '../shared/fps';
import { listCameras, openCamera, RESOLUTIONS, stopStream, type CameraChoice } from './camera';
import { drawPoses, personColor } from './drawPoses';

// 개발 빌드 단계 1: 카메라 선택, 관절 11개 표시, 처리 FPS.
// 영상 프레임은 <video>로 보여주고 MediaPipe에 넘기기만 한다. 캔버스·저장소·서버 어디에도 쓰지 않는다.

const MODELS = ['pose_landmarker_lite.task', 'pose_landmarker_full.task'];

type Stats = {
  fps: number;
  inferMs: number;
  people: number[]; // 사람별 보이는 관절 수
  videoSize: string;
};

export function DevApp() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const detectorRef = useRef<PoseDetector | null>(null);
  const frameRef = useRef<PoseFrame | null>(null);
  const fpsRef = useRef(new FpsCounter());
  const inferRef = useRef<number[]>([]);

  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const [choice, setChoice] = useState<CameraChoice>('facing:user');
  const [resIdx, setResIdx] = useState(0);
  const [model, setModel] = useState<string>(config.model.pose);
  const [mirror, setMirror] = useState(true);
  const [running, setRunning] = useState(false);
  const [modelInfo, setModelInfo] = useState('모델 불러오는 중…');
  const [error, setError] = useState<string | null>(null);
  const [stats, setStats] = useState<Stats>({ fps: 0, inferMs: 0, people: [], videoSize: '-' });

  // 모델 준비 (모델을 바꾸면 다시 만든다)
  useEffect(() => {
    let cancelled = false;
    setModelInfo('모델 불러오는 중…');
    createPoseDetector({ baseUrl: import.meta.env.BASE_URL, model })
      .then((d) => {
        if (cancelled) return d.close();
        detectorRef.current?.close();
        detectorRef.current = d;
        setModelInfo(`${d.model} · ${d.delegate}`);
      })
      .catch((e: unknown) => {
        if (!cancelled) setModelInfo(`모델 불러오기 실패: ${String(e)}`);
      });
    return () => {
      cancelled = true;
    };
  }, [model]);

  // 페이지를 떠날 때 정리
  useEffect(
    () => () => {
      stopStream(streamRef.current);
      detectorRef.current?.close();
      detectorRef.current = null;
    },
    [],
  );

  const start = useCallback(async () => {
    setError(null);
    stopStream(streamRef.current);
    streamRef.current = null;
    const res = RESOLUTIONS[resIdx] ?? RESOLUTIONS[0];
    try {
      const stream = await openCamera(choice, res.width, res.height);
      streamRef.current = stream;
      const video = videoRef.current!;
      video.srcObject = stream;
      await video.play();
      setRunning(true);
      setCameras(await listCameras());
    } catch (e) {
      setRunning(false);
      setError(`카메라를 열 수 없습니다: ${String(e)}`);
    }
  }, [choice, resIdx]);

  const stop = useCallback(() => {
    stopStream(streamRef.current);
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    frameRef.current = null;
    setRunning(false);
  }, []);

  // 카메라나 해상도를 바꾸면 켜져 있을 때 다시 연다
  useEffect(() => {
    if (running) void start();
  }, [choice, resIdx]);

  // 프레임 처리 루프: 새 비디오 프레임마다 한 번 처리한다
  useEffect(() => {
    if (!running) return;
    const video = videoRef.current!;
    const canvas = canvasRef.current!;
    const ctx = canvas.getContext('2d')!;
    let stopped = false;
    let lastVideoTime = -1;
    let handle = 0;
    const useRvfc = 'requestVideoFrameCallback' in video;

    const step = () => {
      if (stopped) return;
      const d = detectorRef.current;
      if (d && video.readyState >= 2 && video.currentTime !== lastVideoTime) {
        lastVideoTime = video.currentTime;
        if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) {
          canvas.width = video.videoWidth;
          canvas.height = video.videoHeight;
        }
        const t0 = performance.now();
        const frame = d.detect(video, t0);
        const t1 = performance.now();
        frameRef.current = frame;
        fpsRef.current.tick(t1);
        inferRef.current.push(t1 - t0);
        if (inferRef.current.length > 30) inferRef.current.shift();
        drawPoses(ctx, frame);
      }
      handle = useRvfc ? video.requestVideoFrameCallback(step) : requestAnimationFrame(step);
    };
    step();

    // 화면 숫자는 0.5초마다 갱신
    const timer = setInterval(() => {
      const f = frameRef.current;
      const ms = inferRef.current;
      setStats({
        fps: fpsRef.current.fps(),
        inferMs: ms.length ? ms.reduce((a, b) => a + b, 0) / ms.length : 0,
        people: f ? f.poses.map((p) => visibleCount(p)) : [],
        videoSize: `${video.videoWidth} × ${video.videoHeight}`,
      });
    }, 500);

    return () => {
      stopped = true;
      clearInterval(timer);
      if (useRvfc) video.cancelVideoFrameCallback(handle);
      else cancelAnimationFrame(handle);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    };
  }, [running]);

  const nJoints = landmarkIndices().length;

  return (
    <main style={{ fontFamily: 'system-ui, sans-serif', padding: 12, maxWidth: 960, margin: '0 auto' }}>
      <h1 style={{ fontSize: 20, margin: '4px 0 8px' }}>개발 빌드 · 관절 표시</h1>

      <section style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 8 }}>
        <label>
          카메라{' '}
          <select value={choice} onChange={(e) => {
            const v = e.target.value;
            setChoice(v);
            if (v === 'facing:environment') setMirror(false);
            if (v === 'facing:user') setMirror(true);
          }}>
            <option value="facing:user">전면 카메라</option>
            <option value="facing:environment">후면 카메라</option>
            {cameras.map((c, i) => (
              <option key={c.deviceId || i} value={`device:${c.deviceId}`}>
                {c.label || `카메라 ${i + 1}`}
              </option>
            ))}
          </select>
        </label>
        <label>
          해상도{' '}
          <select value={resIdx} onChange={(e) => setResIdx(Number(e.target.value))}>
            {RESOLUTIONS.map((r, i) => (
              <option key={r.label} value={i}>{r.label}</option>
            ))}
          </select>
        </label>
        <label>
          모델{' '}
          <select value={model} onChange={(e) => setModel(e.target.value)}>
            {MODELS.map((m) => (
              <option key={m} value={m}>{m.replace('pose_landmarker_', '').replace('.task', '')}</option>
            ))}
          </select>
        </label>
        <label>
          <input type="checkbox" checked={mirror} onChange={(e) => setMirror(e.target.checked)} /> 좌우 반전 표시
        </label>
        {running ? <button onClick={stop}>카메라 끄기</button> : <button onClick={() => void start()}>카메라 켜기</button>}
      </section>

      {error && <p style={{ color: '#c00' }}>{error}</p>}

      <section
        style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 16px', fontVariantNumeric: 'tabular-nums', marginBottom: 8 }}
      >
        <strong data-testid="fps">처리 FPS {stats.fps.toFixed(1)}</strong>
        <span>추론 {stats.inferMs.toFixed(1)} ms</span>
        <span>영상 {stats.videoSize}</span>
        <span>{modelInfo}</span>
        <span>
          인식 {stats.people.length}명
          {stats.people.map((n, i) => (
            <span key={i} style={{ color: personColor(i), marginLeft: 8, fontWeight: 600 }}>
              ● {n}/{nJoints}
            </span>
          ))}
        </span>
      </section>

      {/* 영상과 캔버스를 같이 뒤집어 좌표가 어긋나지 않게 한다. 좌표의 left/right(사람 기준)는 바뀌지 않는다. */}
      <div style={{ position: 'relative', background: '#111', transform: mirror ? 'scaleX(-1)' : undefined, lineHeight: 0 }}>
        <video ref={videoRef} muted playsInline style={{ width: '100%', height: 'auto', display: 'block' }} />
        <canvas ref={canvasRef} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }} />
      </div>

      <p style={{ fontSize: 13, color: '#666' }}>
        관절 {nJoints}개 ({landmarkIndices().join(', ')}), 축 {axisCount()}개 · 흐린 점은 visibility {config.visibilityMin} 미만
        · 사람 색은 프레임마다 MediaPipe가 준 순서 기준 (좌석 추적은 단계 4) · 영상은 저장하지 않음
      </p>

      <details>
        <summary>환경 점검</summary>
        <EnvCheck />
      </details>
    </main>
  );
}
