import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { axisCount, config, GROUPS, landmarkIndices, type Config } from '../engine/config';
import { MotionTracker } from '../engine/motion';
import { clusterSegments } from '../engine/repeat';
import { createPoseDetector, visibleCount, type PoseDetector } from '../engine/pose';
import { pickNearestPose, shoulderCenter } from '../engine/seats';
import type { Group, PoseFrame, Segment, Vec2 } from '../engine/types';
import { EnvCheck } from '../shared/EnvCheck';
import { FpsCounter } from '../shared/fps';
import { listCameras, openCamera, RESOLUTIONS, stopStream, type CameraChoice } from './camera';
import { drawPoses, personColor } from './drawPoses';
import { drawSpeedGraph, GRAPH_WINDOW_MS, GROUP_LABELS, type HistoryPoint } from './speedGraph';
import { Sliders } from './Sliders';
import { RepeatTable } from './RepeatTable';

// 개발 빌드: 카메라 선택, 관절 표시, 처리 FPS (단계 1) + 속도 그래프와 동작 자르기 (단계 2).
// 영상 프레임은 <video>로 보여주고 MediaPipe에 넘기기만 한다. 캔버스·저장소·서버 어디에도 쓰지 않는다.

const MODELS = ['pose_landmarker_lite.task', 'pose_landmarker_full.task'];
/** 개발 빌드는 한 사람만 분석하므로 좌석 하나로 둔다 (좌석 영역은 단계 4) */
const DEV_SEAT = 'seat-1';
/** 반복 묶기에 다시 넣을 동작 수 상한 (기준값을 바꾸면 처음부터 다시 묶는다) */
const MAX_SEGMENTS = 300;
/** 분석 대상이 이 시간 동안 안 보이면 다음 프레임에서 새로 고른다 */
const LOST_RESET_MS = 1500;

type Stats = {
  fps: number;
  inferMs: number;
  people: number[];
  tracked: number;
  videoSize: string;
  speeds: Record<Group, number | null>;
};

type NumberedSegment = Segment & { n: number };

export function DevApp() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const graphRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const detectorRef = useRef<PoseDetector | null>(null);
  const frameRef = useRef<PoseFrame | null>(null);
  const fpsRef = useRef(new FpsCounter());
  const inferRef = useRef<number[]>([]);

  const [cfg, setCfg] = useState<Config>(config);
  const cfgRef = useRef(cfg);
  const trackerRef = useRef(new MotionTracker(config));
  const trackedRef = useRef<{ idx: number; center: Vec2 | null; seenAt: number }>({ idx: -1, center: null, seenAt: 0 });
  const historyRef = useRef<HistoryPoint[]>([]);
  const segmentsRef = useRef<NumberedSegment[]>([]);
  const segCountRef = useRef(0);
  const t0Ref = useRef<number | null>(null);

  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const [choice, setChoice] = useState<CameraChoice>('facing:user');
  const [resIdx, setResIdx] = useState(0);
  const [model, setModel] = useState<string>(config.model.pose);
  const [mirror, setMirror] = useState(true);
  const [running, setRunning] = useState(false);
  const [modelInfo, setModelInfo] = useState('모델 불러오는 중…');
  const [error, setError] = useState<string | null>(null);
  const [stats, setStats] = useState<Stats>({
    fps: 0, inferMs: 0, people: [], tracked: -1, videoSize: '-',
    speeds: { head: null, leftArm: null, rightArm: null },
  });
  const [allSegs, setAllSegs] = useState<NumberedSegment[]>([]);
  const labelsRef = useRef(new Map<number, string>());

  // 잘린 동작 전체를 현재 기준값으로 처음부터 다시 묶는다 (기준값을 바꾸면 바로 다시 계산)
  const repeat = useMemo(
    () => clusterSegments(allSegs.map((segment) => ({ seatId: DEV_SEAT, segment })), cfg),
    [allSegs, cfg],
  );
  useEffect(() => {
    const m = new Map<number, string>();
    allSegs.forEach((s, i) => m.set(s.n, `→${repeat.assignments[i]!.clusterId}`));
    labelsRef.current = m;
  }, [allSegs, repeat]);
  const segList = useMemo(
    () => allSegs.map((s, i) => ({ s, a: repeat.assignments[i]! })).reverse().slice(0, 12),
    [allSegs, repeat],
  );

  // 기준값이 바뀌면 분석에 바로 반영
  useEffect(() => {
    cfgRef.current = cfg;
    trackerRef.current.setConfig(cfg);
  }, [cfg]);

  // 모델 준비 (모델이나 사람 수를 바꾸면 다시 만든다)
  useEffect(() => {
    let cancelled = false;
    setModelInfo('모델 불러오는 중…');
    createPoseDetector({ baseUrl: import.meta.env.BASE_URL, model, c: { ...config, numPoses: cfg.numPoses } })
      .then((d) => {
        if (cancelled) return d.close();
        detectorRef.current?.close();
        detectorRef.current = d;
        setModelInfo(`${d.model.replace('.task', '')} · ${d.delegate}`);
      })
      .catch((e: unknown) => {
        if (!cancelled) setModelInfo(`모델 불러오기 실패: ${String(e)}`);
      });
    return () => {
      cancelled = true;
    };
  }, [model, cfg.numPoses]);

  // 페이지를 떠날 때 정리
  useEffect(
    () => () => {
      stopStream(streamRef.current);
      detectorRef.current?.close();
      detectorRef.current = null;
    },
    [],
  );

  const resetAnalysis = useCallback(() => {
    trackerRef.current.reset();
    trackedRef.current = { idx: -1, center: null, seenAt: 0 };
    historyRef.current = [];
    segmentsRef.current = [];
    segCountRef.current = 0;
    t0Ref.current = null;
    setAllSegs([]);
  }, []);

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
  }, [choice, resIdx]); // eslint 없음: running/start는 의도적으로 제외

  // 프레임 처리 루프: 새 비디오 프레임마다 한 번 처리한다
  useEffect(() => {
    if (!running) return;
    const video = videoRef.current!;
    const canvas = canvasRef.current!;
    const ctx = canvas.getContext('2d')!;
    const gctx = graphRef.current!.getContext('2d')!;
    let stopped = false;
    let lastVideoTime = -1;
    let handle = 0;
    const useRvfc = 'requestVideoFrameCallback' in video;

    const analyze = (frame: PoseFrame) => {
      const c = cfgRef.current;
      const aspect = video.videoWidth / video.videoHeight;
      const tr = trackedRef.current;
      if (tr.center && frame.t - tr.seenAt > LOST_RESET_MS) tr.center = null;
      const idx = pickNearestPose(frame.poses, tr.center, aspect, c);
      tr.idx = idx;
      const pose = idx >= 0 ? frame.poses[idx]! : null;
      if (pose) {
        tr.center = shoulderCenter(pose, aspect, c)?.center ?? tr.center;
        tr.seenAt = frame.t;
      }
      const step = trackerRef.current.push(pose, frame.t, aspect);
      if (!step) return;
      if (t0Ref.current === null) t0Ref.current = step.t;
      const speed = {} as HistoryPoint['speed'];
      const state = {} as HistoryPoint['state'];
      for (const g of GROUPS) {
        speed[g] = step.groups[g].speed;
        state[g] = step.groups[g].state;
      }
      const hist = historyRef.current;
      hist.push({ t: step.t, speed, state });
      while (hist.length && hist[0]!.t < step.t - GRAPH_WINDOW_MS - 1000) hist.shift();
      if (step.segments.length) {
        const added = step.segments.map((s) => ({ ...s, n: ++segCountRef.current }));
        segmentsRef.current = [...segmentsRef.current, ...added].slice(-50);
        setAllSegs((prev) => [...prev, ...added].slice(-MAX_SEGMENTS));
      }
      drawSpeedGraph(gctx, hist, segmentsRef.current, c, labelsRef.current);
    };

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
        analyze(frame);
        drawPoses(ctx, frame, trackedRef.current.idx);
      }
      handle = useRvfc ? video.requestVideoFrameCallback(step) : requestAnimationFrame(step);
    };
    step();

    // 화면 숫자는 0.5초마다 갱신
    const timer = setInterval(() => {
      const f = frameRef.current;
      const ms = inferRef.current;
      const last = historyRef.current[historyRef.current.length - 1];
      setStats({
        fps: fpsRef.current.fps(),
        inferMs: ms.length ? ms.reduce((a, b) => a + b, 0) / ms.length : 0,
        people: f ? f.poses.map((p) => visibleCount(p, cfgRef.current)) : [],
        tracked: trackedRef.current.idx,
        videoSize: `${video.videoWidth} × ${video.videoHeight}`,
        speeds: last?.speed ?? { head: null, leftArm: null, rightArm: null },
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

  const nJoints = landmarkIndices(cfg).length;
  const rel = (t: number) => ((t - (t0Ref.current ?? t)) / 1000).toFixed(1);

  return (
    <main style={{ fontFamily: 'system-ui, sans-serif', padding: 12, maxWidth: 1100, margin: '0 auto' }}>
      <h1 style={{ fontSize: 20, margin: '4px 0 8px' }}>개발 빌드 · 관절 표시와 동작 자르기</h1>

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
              <option key={c.deviceId || i} value={`device:${c.deviceId}`}>{c.label || `카메라 ${i + 1}`}</option>
            ))}
          </select>
        </label>
        <label>
          해상도{' '}
          <select value={resIdx} onChange={(e) => setResIdx(Number(e.target.value))}>
            {RESOLUTIONS.map((r, i) => <option key={r.label} value={i}>{r.label}</option>)}
          </select>
        </label>
        <label>
          모델{' '}
          <select value={model} onChange={(e) => setModel(e.target.value)}>
            {MODELS.map((m) => <option key={m} value={m}>{m.replace('pose_landmarker_', '').replace('.task', '')}</option>)}
          </select>
        </label>
        <label>
          최대 인원{' '}
          <select value={cfg.numPoses} onChange={(e) => setCfg({ ...cfg, numPoses: Number(e.target.value) })}>
            {[1, 2, 3, 4].map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
        <label>
          <input type="checkbox" checked={mirror} onChange={(e) => setMirror(e.target.checked)} /> 좌우 반전 표시
        </label>
        {running ? <button onClick={stop}>카메라 끄기</button> : <button onClick={() => void start()}>카메라 켜기</button>}
        <button onClick={resetAnalysis}>분석 초기화</button>
      </section>

      {error && <p style={{ color: '#c00' }}>{error}</p>}

      <section style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 16px', fontVariantNumeric: 'tabular-nums', marginBottom: 8 }}>
        <strong data-testid="fps">처리 FPS {stats.fps.toFixed(1)}</strong>
        <span>추론 {stats.inferMs.toFixed(1)} ms</span>
        <span>영상 {stats.videoSize}</span>
        <span>{modelInfo}</span>
        <span>
          인식 {stats.people.length}명
          {stats.people.map((n, i) => (
            <span key={i} style={{ color: personColor(i), marginLeft: 8, fontWeight: 600 }}>
              ● {n}/{nJoints}{i === stats.tracked ? ' (분석)' : ''}
            </span>
          ))}
        </span>
      </section>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
        <div style={{ flex: '1 1 420px', minWidth: 0 }}>
          {/* 영상과 캔버스를 같이 뒤집어 좌표가 어긋나지 않게 한다. 좌표의 left/right(사람 기준)는 바뀌지 않는다. */}
          <div style={{ position: 'relative', background: '#111', transform: mirror ? 'scaleX(-1)' : undefined, lineHeight: 0 }}>
            <video ref={videoRef} muted playsInline style={{ width: '100%', height: 'auto', display: 'block' }} />
            <canvas ref={canvasRef} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }} />
          </div>
          <p style={{ fontSize: 13, color: '#666' }}>
            관절 {nJoints}개, 축 {axisCount(cfg)}개 · 흐린 점은 visibility {cfg.visibilityMin} 미만 · 흰 네모 = 분석 대상(어깨너비가 가장 큰 사람을 이어서 따라감)
            · 영상은 저장하지 않음
          </p>
        </div>

        <div style={{ flex: '1 1 420px', minWidth: 0 }}>
          <div style={{ display: 'flex', gap: 16, fontVariantNumeric: 'tabular-nums', fontSize: 14 }}>
            {GROUPS.map((g) => (
              <span key={g}>
                {GROUP_LABELS[g]} {stats.speeds[g] === null ? '결측' : stats.speeds[g]!.toFixed(2)}
              </span>
            ))}
          </div>
          <canvas ref={graphRef} style={{ width: '100%', height: 300, display: 'block' }} />
          <p style={{ fontSize: 12, color: '#666', margin: '2px 0 8px' }}>
            빨강 점선 = 시작 기준, 파랑 점선 = 끝 기준, 노랑 = 자르는 중, 초록 = 잘린 동작, 회색 = 결측(가림).
            떨림 제거 때문에 그래프는 약 {trackerRef.current.delayFrames}프레임 늦게 나온다.
          </p>
          <h3 style={{ fontSize: 14, margin: '8px 0 4px' }}>잘린 동작 (최근 12개)</h3>
          <table style={{ fontSize: 13, borderCollapse: 'collapse', width: '100%', fontVariantNumeric: 'tabular-nums' }}>
            <thead>
              <tr style={{ textAlign: 'left', borderBottom: '1px solid #ccc' }}>
                <th>#</th><th>묶음</th><th>시작(초)</th><th>길이(초)</th><th>프레임</th><th>반복 묶음</th>
              </tr>
            </thead>
            <tbody>
              {segList.length === 0 && (
                <tr><td colSpan={6} style={{ color: '#888' }}>잘린 동작 없음</td></tr>
              )}
              {segList.map(({ s, a }) => (
                <tr key={s.n}>
                  <td>{s.n}</td>
                  <td>{GROUP_LABELS[s.group]}</td>
                  <td>{rel(s.startT)}</td>
                  <td>{((s.endT - s.startT) / 1000).toFixed(2)}</td>
                  <td>{s.frames.length}</td>
                  <td>
                    {a.isNew
                      ? `새 묶음 #${a.clusterId}${a.similarity ? ` (가장 가까운 ${a.similarity.toFixed(2)})` : ''}`
                      : `#${a.clusterId}에 추가 (유사도 ${a.similarity.toFixed(2)}, ${a.count}회)`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          <RepeatTable
            clusters={repeat.clusters}
            latestId={repeat.assignments[repeat.assignments.length - 1]?.clusterId ?? null}
            minRepeats={cfg.minRepeats}
            rel={rel}
          />
        </div>
      </div>

      <Sliders cfg={cfg} onChange={setCfg} />

      <details>
        <summary>환경 점검</summary>
        <EnvCheck />
      </details>
    </main>
  );
}
