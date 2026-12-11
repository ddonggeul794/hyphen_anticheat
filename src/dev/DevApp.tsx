import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { axisCount, config, GROUPS, landmarkIndices, type Config } from '../engine/config';
import { MotionTracker } from '../engine/motion';
import { createPoseDetector, visibleCount, type PoseDetector } from '../engine/pose';
import { matchSeats, rectFromPoints, registerSeats, type Rect, type SeatAnchor, type SeatArea, type SeatFrame } from '../engine/seats';
import { analyzeRepeats, OcclusionMonitor, type SeatSegment } from '../engine/signals';
import type { Group, PoseFrame, Segment, Signal, Vec2 } from '../engine/types';
import { EnvCheck } from '../shared/EnvCheck';
import { FpsCounter } from '../shared/fps';
import { listCameras, openCamera, RESOLUTIONS, stopStream, type CameraChoice } from './camera';
import { drawPoses, drawSeats, personColor } from './drawPoses';
import { REASON_TEXT, RepeatTable } from './RepeatTable';
import { drawSpeedGraph, GRAPH_WINDOW_MS, GROUP_LABELS, type HistoryPoint } from './speedGraph';
import { Sliders } from './Sliders';

// 개발 빌드: 관절 표시(단계 1), 동작 자르기(단계 2), 반복 묶기(단계 3),
// 좌석 영역·등록·기준 수집·제외 규칙·의심 신호(단계 4).
// 영상 프레임은 <video>로 보여주고 MediaPipe에 넘기기만 한다. 캔버스·저장소·서버 어디에도 쓰지 않는다.

const MODELS = ['pose_landmarker_lite.task', 'pose_landmarker_full.task'];
/** 좌석을 그리지 않았을 때 쓰는 화면 전체 좌석 */
const WHOLE_SEAT: SeatArea = { id: 'seat-1', rect: { x: 0, y: 0, w: 1, h: 1 } };
/** 개발 빌드는 카메라 한 대 */
const DEV_CAMERA = 'cam-1';
/** 다시 계산할 동작 수 상한 (기준값을 바꾸면 처음부터 다시 묶는다) */
const MAX_SEGMENTS = 1000;
/** 너무 작은 사각형(실수로 클릭)은 무시 */
const MIN_RECT = 0.02;

type Stats = {
  fps: number;
  inferMs: number;
  people: number[];
  videoSize: string;
  speeds: Record<Group, number | null>;
};

type NumberedSegment = Segment & { n: number; seatId: string };

/** 단계: 자유 관찰 → 기준 수집 → 시험 중. 시각은 프레임 시각(performance.now 기준 ms). */
type Phase = { baselineStartT: number | null; examStartT: number | null };

type DrawMode = 'none' | 'seat' | 'zone';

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

  // 좌석
  const [seatAreas, setSeatAreas] = useState<SeatArea[]>([]);
  const [zones, setZones] = useState<Rect[]>([]);
  const [anchors, setAnchors] = useState<Record<string, SeatAnchor>>({});
  const [drawMode, setDrawMode] = useState<DrawMode>('none');
  const drawModeRef = useRef(drawMode);
  const seats = useMemo(() => (seatAreas.length ? seatAreas : [WHOLE_SEAT]), [seatAreas]);
  const seatsRef = useRef(seats);
  const zonesRef = useRef(zones);
  const anchorsRef = useRef(anchors);
  const seatFramesRef = useRef<SeatFrame[]>([]);
  const draftRef = useRef<{ start: Vec2; rect: Rect } | null>(null);
  const flaggedRef = useRef(new Set<string>());
  const [seatFrames, setSeatFrames] = useState<SeatFrame[]>([]);

  // 좌석별 분석
  const trackersRef = useRef(new Map<string, MotionTracker>());
  const historiesRef = useRef(new Map<string, HistoryPoint[]>());
  const monitorsRef = useRef(new Map<string, OcclusionMonitor>());
  const segmentsRef = useRef<NumberedSegment[]>([]);
  const segCountRef = useRef(0);
  const t0Ref = useRef<number | null>(null);
  const [allSegs, setAllSegs] = useState<NumberedSegment[]>([]);
  const [lostSignals, setLostSignals] = useState<Signal[]>([]);
  const [graphSeat, setGraphSeat] = useState(WHOLE_SEAT.id);
  const graphSeatRef = useRef(graphSeat);
  const labelsRef = useRef(new Map<number, string>());

  // 단계
  const [phase, setPhaseState] = useState<Phase>({ baselineStartT: null, examStartT: null });
  const phaseRef = useRef(phase);
  const setPhase = useCallback((p: Phase) => {
    phaseRef.current = p;
    setPhaseState(p);
  }, []);
  const [now, setNow] = useState(0);

  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const [choice, setChoice] = useState<CameraChoice>('facing:user');
  const [resIdx, setResIdx] = useState(0);
  const [model, setModel] = useState<string>(config.model.pose);
  const [mirror, setMirror] = useState(true);
  const mirrorRef = useRef(mirror);
  const [running, setRunning] = useState(false);
  const [modelInfo, setModelInfo] = useState('모델 불러오는 중…');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [stats, setStats] = useState<Stats>({
    fps: 0, inferMs: 0, people: [], videoSize: '-',
    speeds: { head: null, leftArm: null, rightArm: null },
  });

  // 화면 값 → 프레임 루프에서 읽는 ref
  useEffect(() => { seatsRef.current = seats; }, [seats]);
  useEffect(() => { zonesRef.current = zones; }, [zones]);
  useEffect(() => { anchorsRef.current = anchors; }, [anchors]);
  useEffect(() => { mirrorRef.current = mirror; }, [mirror]);
  useEffect(() => { drawModeRef.current = drawMode; }, [drawMode]);
  useEffect(() => { graphSeatRef.current = graphSeat; }, [graphSeat]);
  useEffect(() => {
    if (!seats.some((s) => s.id === graphSeat)) setGraphSeat(seats[0]!.id);
  }, [seats, graphSeat]);

  // 기준값이 바뀌면 분석에 바로 반영
  useEffect(() => {
    cfgRef.current = cfg;
    trackersRef.current.forEach((t) => t.setConfig(cfg));
    monitorsRef.current.forEach((m) => m.setConfig(cfg));
  }, [cfg]);

  // 기준 수집 동작 / 시험 중 동작 나누기. 동작의 시작 시각으로 나눈다.
  const split = useMemo(() => {
    const { baselineStartT: b, examStartT: e } = phase;
    const baseline: SeatSegment[] = [];
    const exam: SeatSegment[] = [];
    const examSegs: NumberedSegment[] = [];
    for (const s of allSegs) {
      const item = { seatId: s.seatId, segment: s };
      if (b !== null && s.startT >= b && (e === null || s.startT < e)) baseline.push(item);
      else if (b === null || (e !== null && s.startT >= e)) {
        exam.push(item);
        examSegs.push(s);
      }
    }
    return { baseline, exam, examSegs };
  }, [allSegs, phase]);

  const seatIds = useMemo(() => {
    const reg = Object.keys(anchors);
    return reg.length ? reg : seats.map((s) => s.id);
  }, [anchors, seats]);

  // 반복 묶기 → 제외 규칙 → 신호를 현재 기준값으로 처음부터 다시 계산
  const analysis = useMemo(
    () => analyzeRepeats({
      baseline: split.baseline,
      exam: split.exam,
      seatIds,
      examStartT: phase.examStartT ?? t0Ref.current ?? 0,
      cameraIds: [DEV_CAMERA],
    }, cfg),
    [split, seatIds, phase.examStartT, cfg],
  );
  const signals = useMemo(
    () => [...analysis.signals, ...lostSignals].sort((a, b) => b.lastAt - a.lastAt),
    [analysis.signals, lostSignals],
  );
  useEffect(() => {
    flaggedRef.current = new Set(signals.map((s) => s.seatId));
    const m = new Map<number, string>();
    split.examSegs.forEach((s, i) => m.set(s.n, `→${analysis.assignments[i]!.clusterId}`));
    labelsRef.current = m;
  }, [signals, split.examSegs, analysis.assignments]);

  const segList = useMemo(() => {
    const idx = new Map(split.examSegs.map((s, i) => [s.n, i]));
    return allSegs.slice(-12).reverse().map((s) => {
      const i = idx.get(s.n);
      return { s, a: i === undefined ? null : analysis.assignments[i]! };
    });
  }, [allSegs, split.examSegs, analysis.assignments]);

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

  /** 좌석별 분석 기록을 모두 지운다 (좌석 영역·등록은 그대로) */
  const clearAnalysis = useCallback(() => {
    trackersRef.current.clear();
    historiesRef.current.clear();
    monitorsRef.current.clear();
    segmentsRef.current = [];
    segCountRef.current = 0;
    t0Ref.current = null;
    setAllSegs([]);
    setLostSignals([]);
  }, []);

  const resetAnalysis = useCallback(() => {
    clearAnalysis();
    setPhase({ baselineStartT: null, examStartT: null });
  }, [clearAnalysis, setPhase]);

  const register = useCallback((): boolean => {
    const f = frameRef.current;
    const v = videoRef.current;
    if (!f || !v || !v.videoWidth) {
      setNotice('카메라를 켠 뒤 등록하세요.');
      return false;
    }
    const a = registerSeats(f.poses, seatsRef.current, zonesRef.current, v.videoWidth / v.videoHeight, cfgRef.current);
    const n = Object.keys(a).length;
    if (n === 0) {
      setNotice('좌석 영역 안에 어깨가 보이는 사람이 없어 등록하지 못했습니다.');
      return false;
    }
    anchorsRef.current = a;
    setAnchors(a);
    clearAnalysis();
    const missing = seatsRef.current.filter((s) => !a[s.id]).map((s) => s.id);
    setNotice(`${n}개 좌석 등록${missing.length ? ` (사람이 없어 빠진 좌석: ${missing.join(', ')})` : ''}. 이후 들어온 사람은 학생으로 세지 않습니다.`);
    return true;
  }, [clearAnalysis]);

  const unregister = useCallback(() => {
    anchorsRef.current = {};
    setAnchors({});
    resetAnalysis();
    setNotice('등록 해제');
  }, [resetAnalysis]);

  const startBaseline = useCallback(() => {
    if (Object.keys(anchorsRef.current).length === 0 && !register()) return;
    clearAnalysis();
    setPhase({ baselineStartT: performance.now(), examStartT: null });
  }, [register, clearAnalysis, setPhase]);

  const startExam = useCallback(() => {
    const p = phaseRef.current;
    setPhase({ baselineStartT: p.baselineStartT, examStartT: performance.now() });
  }, [setPhase]);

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

    const trackerOf = (seatId: string) => {
      let t = trackersRef.current.get(seatId);
      if (!t) trackersRef.current.set(seatId, (t = new MotionTracker(cfgRef.current)));
      return t;
    };

    const analyze = (frame: PoseFrame) => {
      const c = cfgRef.current;
      const aspect = video.videoWidth / video.videoHeight;
      const ph = phaseRef.current;
      const frames = matchSeats(frame.poses, seatsRef.current, zonesRef.current, anchorsRef.current, aspect, c);
      seatFramesRef.current = frames;
      const added: NumberedSegment[] = [];

      for (const sf of frames) {
        const registered = !!anchorsRef.current[sf.seatId];
        // 등록한 뒤에는 등록된 좌석만 분석한다
        if (Object.keys(anchorsRef.current).length && !registered) continue;
        const pose = sf.poseIndex >= 0 ? frame.poses[sf.poseIndex]! : null;
        // 안 보이거나 이동자면 결측(공백)으로 넣는다 → 그 구간에 걸친 동작은 버려진다
        const step = trackerOf(sf.seatId).push(pose, frame.t, aspect);

        // 가림 감시: 시험 중, 등록된 좌석만
        if (registered && ph.examStartT !== null) {
          let m = monitorsRef.current.get(sf.seatId);
          if (!m) monitorsRef.current.set(sf.seatId, (m = new OcclusionMonitor(sf.seatId, c)));
          const sig = m.push(frame.t, sf.status === 'tracked', ph.examStartT, [DEV_CAMERA]);
          if (sig) setLostSignals((prev) => [...prev, sig]);
        }

        if (!step) continue;
        if (t0Ref.current === null) t0Ref.current = step.t;
        const speed = {} as HistoryPoint['speed'];
        const state = {} as HistoryPoint['state'];
        for (const g of GROUPS) {
          speed[g] = step.groups[g].speed;
          state[g] = step.groups[g].state;
        }
        let hist = historiesRef.current.get(sf.seatId);
        if (!hist) historiesRef.current.set(sf.seatId, (hist = []));
        hist.push({ t: step.t, speed, state });
        while (hist.length && hist[0]!.t < step.t - GRAPH_WINDOW_MS - 1000) hist.shift();
        for (const s of step.segments) {
          // 기준 수집 시작 전에 시작된 동작은 버린다
          if (ph.baselineStartT !== null && s.startT < ph.baselineStartT) continue;
          added.push({ ...s, seatId: sf.seatId, n: ++segCountRef.current });
        }
      }

      if (added.length) {
        segmentsRef.current = [...segmentsRef.current, ...added].slice(-200);
        setAllSegs((prev) => [...prev, ...added].slice(-MAX_SEGMENTS));
      }
      const gs = graphSeatRef.current;
      drawSpeedGraph(
        gctx,
        historiesRef.current.get(gs) ?? [],
        segmentsRef.current.filter((s) => s.seatId === gs),
        c,
        labelsRef.current,
      );
    };

    const draw = (frame: PoseFrame | null) => {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const d = draftRef.current;
      drawSeats(ctx, {
        seats: seatsRef.current,
        zones: zonesRef.current,
        frames: seatFramesRef.current,
        registered: new Set(Object.keys(anchorsRef.current)),
        flagged: flaggedRef.current,
        draft: d ? { rect: d.rect, kind: drawModeRef.current === 'zone' ? 'zone' : 'seat' } : null,
        mirror: mirrorRef.current,
      });
      drawPoses(ctx, frame, seatFramesRef.current.filter((f) => f.poseIndex >= 0).map((f) => f.poseIndex));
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
        draw(frame);
      } else if (draftRef.current) {
        draw(frameRef.current);
      }
      handle = useRvfc ? video.requestVideoFrameCallback(step) : requestAnimationFrame(step);
    };
    step();

    // 화면 숫자는 0.5초마다 갱신. 기준 수집 시간이 지나면 시험 시작으로 넘어간다.
    const timer = setInterval(() => {
      const f = frameRef.current;
      const ms = inferRef.current;
      const hist = historiesRef.current.get(graphSeatRef.current) ?? [];
      const last = hist[hist.length - 1];
      const t = performance.now();
      setNow(t);
      setSeatFrames(seatFramesRef.current);
      setStats({
        fps: fpsRef.current.fps(),
        inferMs: ms.length ? ms.reduce((a, b) => a + b, 0) / ms.length : 0,
        people: f ? f.poses.map((p) => visibleCount(p, cfgRef.current)) : [],
        videoSize: `${video.videoWidth} × ${video.videoHeight}`,
        speeds: last?.speed ?? { head: null, leftArm: null, rightArm: null },
      });
      const ph = phaseRef.current;
      if (ph.baselineStartT !== null && ph.examStartT === null && t - ph.baselineStartT >= cfgRef.current.baselineSec * 1000) {
        setPhase({ baselineStartT: ph.baselineStartT, examStartT: ph.baselineStartT + cfgRef.current.baselineSec * 1000 });
      }
    }, 500);

    return () => {
      stopped = true;
      clearInterval(timer);
      if (useRvfc) video.cancelVideoFrameCallback(handle);
      else cancelAnimationFrame(handle);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    };
  }, [running, setPhase]);

  // 좌석·통로 그리기 (영상 위에서 끌기). 좌우 반전 표시면 x를 되돌려 영상 좌표로 바꾼다.
  const toVideo = (e: PointerEvent<HTMLDivElement>): Vec2 => {
    const r = e.currentTarget.getBoundingClientRect();
    const vx = (e.clientX - r.left) / r.width;
    return { x: mirrorRef.current ? 1 - vx : vx, y: (e.clientY - r.top) / r.height };
  };
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (drawMode === 'none') return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = toVideo(e);
    draftRef.current = { start: p, rect: rectFromPoints(p, p) };
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = draftRef.current;
    if (d) d.rect = rectFromPoints(d.start, toVideo(e));
  };
  const onPointerUp = () => {
    const d = draftRef.current;
    draftRef.current = null;
    if (!d || d.rect.w < MIN_RECT || d.rect.h < MIN_RECT) return;
    if (drawMode === 'seat') {
      setSeatAreas((prev) => {
        let n = prev.length + 1;
        while (prev.some((s) => s.id === `seat-${n}`)) n++;
        return [...prev, { id: `seat-${n}`, rect: d.rect }];
      });
      setNotice('좌석을 추가했습니다. 좌석을 바꾸면 [등록(승인)]을 다시 누르세요.');
    } else if (drawMode === 'zone') {
      setZones((prev) => [...prev, d.rect]);
    }
  };

  const nJoints = landmarkIndices(cfg).length;
  const rel = (t: number) => ((t - (t0Ref.current ?? t)) / 1000).toFixed(1);
  const sec = (ms: number) => (ms / 1000).toFixed(1);
  const registeredIds = Object.keys(anchors);
  const phaseName = phase.examStartT !== null ? 'exam' : phase.baselineStartT !== null ? 'baseline' : 'free';
  const baselineLeft = phase.baselineStartT !== null
    ? Math.max(0, cfg.baselineSec - (now - phase.baselineStartT) / 1000)
    : cfg.baselineSec;

  return (
    <main style={{ fontFamily: 'system-ui, sans-serif', padding: 12, maxWidth: 1200, margin: '0 auto' }}>
      <h1 style={{ fontSize: 20, margin: '4px 0 8px' }}>개발 빌드 · 좌석·기준 수집·의심 신호</h1>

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
            {[1, 2, 3, 4, 5, 6].map((n) => <option key={n} value={n}>{n}</option>)}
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
            <span key={i} style={{ color: personColor(i), marginLeft: 8, fontWeight: 600 }}>● {n}/{nJoints}</span>
          ))}
        </span>
      </section>

      {/* 좌석·등록·기준 수집 */}
      <section style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 8, padding: 8, background: '#f3f6fa', borderRadius: 6 }}>
        <span style={{ fontSize: 13 }}>그리기:</span>
        {(['none', 'seat', 'zone'] as const).map((m) => (
          <label key={m} style={{ fontSize: 13 }}>
            <input type="radio" checked={drawMode === m} onChange={() => setDrawMode(m)} />
            {m === 'none' ? '끄기' : m === 'seat' ? '좌석 영역' : '통로(제외 영역)'}
          </label>
        ))}
        <button onClick={() => setSeatAreas((p) => p.slice(0, -1))} disabled={!seatAreas.length}>마지막 좌석 지우기</button>
        <button onClick={() => setZones((p) => p.slice(0, -1))} disabled={!zones.length}>마지막 통로 지우기</button>
        <span style={{ width: 12 }} />
        <button onClick={() => register()} disabled={!running}>등록(승인)</button>
        <button onClick={unregister} disabled={!registeredIds.length}>등록 해제</button>
        <span style={{ width: 12 }} />
        <button onClick={startBaseline} disabled={!running || phaseName === 'baseline'}>
          기준 수집 시작 ({cfg.baselineSec}초)
        </button>
        <button onClick={startExam} disabled={phaseName !== 'baseline'}>지금 시험 시작</button>
        <strong style={{ fontSize: 14 }}>
          {phaseName === 'free' && '자유 관찰 (기준 수집 전: 모든 동작을 시험 중처럼 계산, 버릇 제외 없음)'}
          {phaseName === 'baseline' && `기준 수집 중 · 남은 ${baselineLeft.toFixed(0)}초 (시험지 배부 전 평소 움직임)`}
          {phaseName === 'exam' && `시험 중 · ${sec(now - phase.examStartT!)}초 · 기준 동작 ${split.baseline.length}개`}
        </strong>
        {phaseName === 'baseline' && (
          <progress value={cfg.baselineSec - baselineLeft} max={cfg.baselineSec} style={{ width: 160 }} />
        )}
      </section>
      {notice && <p style={{ fontSize: 13, color: '#555', margin: '0 0 8px' }}>{notice}</p>}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
        <div style={{ flex: '1 1 480px', minWidth: 0 }}>
          {/* 영상과 캔버스를 같이 뒤집어 좌표가 어긋나지 않게 한다. 좌표의 left/right(사람 기준)는 바뀌지 않는다. */}
          <div
            onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp}
            style={{
              position: 'relative', background: '#111', transform: mirror ? 'scaleX(-1)' : undefined, lineHeight: 0,
              cursor: drawMode === 'none' ? undefined : 'crosshair', touchAction: drawMode === 'none' ? undefined : 'none',
            }}
          >
            <video ref={videoRef} muted playsInline style={{ width: '100%', height: 'auto', display: 'block' }} />
            <canvas ref={canvasRef} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }} />
          </div>
          <p style={{ fontSize: 13, color: '#666' }}>
            관절 {nJoints}개, 축 {axisCount(cfg)}개 · 흐린 점은 visibility {cfg.visibilityMin} 미만 · 흰 네모 = 좌석에서 따라가는 사람
            · 점선 좌석 = 미등록 또는 안 보임 · 주황 = 의심 신호 · 영상은 저장하지 않음
            {seatAreas.length === 0 && ' · 좌석을 그리지 않으면 화면 전체가 seat-1'}
          </p>

          <table style={{ fontSize: 13, borderCollapse: 'collapse', width: '100%', fontVariantNumeric: 'tabular-nums' }}>
            <thead>
              <tr style={{ textAlign: 'left', borderBottom: '1px solid #ccc' }}>
                <th>좌석</th><th>등록</th><th>상태</th><th>가림 시간</th><th>그래프</th>
              </tr>
            </thead>
            <tbody>
              {seats.map((s) => {
                const f = seatFrames.find((x) => x.seatId === s.id);
                const hidden = monitorsRef.current.get(s.id)?.hiddenSince ?? null;
                return (
                  <tr key={s.id}>
                    <td>{s.id}</td>
                    <td>{anchors[s.id] ? '등록' : '미등록'}</td>
                    <td>{!f ? '-' : f.status === 'tracked' ? '따라가는 중' : f.status === 'missing' ? '안 보임 (공백)' : '이동자 무시 (공백)'}</td>
                    <td>{hidden !== null ? `${sec(now - hidden)}초 / ${cfg.occlusionAlertSec}초` : '-'}</td>
                    <td><input type="radio" checked={graphSeat === s.id} onChange={() => setGraphSeat(s.id)} /></td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          <h3 style={{ fontSize: 14, margin: '12px 0 4px' }}>의심 신호 ({signals.length}건 · 확인 필요 표시이며 판정은 감독관이 한다)</h3>
          <table style={{ fontSize: 13, borderCollapse: 'collapse', width: '100%', fontVariantNumeric: 'tabular-nums' }}>
            <thead>
              <tr style={{ textAlign: 'left', borderBottom: '1px solid #ccc' }}>
                <th>종류</th><th>좌석</th><th>부위</th><th>횟수</th><th>처음(초)</th><th>마지막(초)</th>
              </tr>
            </thead>
            <tbody>
              {signals.length === 0 && <tr><td colSpan={6} style={{ color: '#888' }}>신호 없음</td></tr>}
              {signals.map((s) => (
                <tr key={s.id} style={{ color: s.type === 'repeat' ? '#b35c00' : '#c00', fontWeight: 600 }}>
                  <td>{s.type === 'repeat' ? '반복 동작' : '카메라 가림'}</td>
                  <td>{s.seatId}</td>
                  <td>{s.group ? GROUP_LABELS[s.group] : '-'}</td>
                  <td>{s.count ?? '-'}</td>
                  <td>{sec(s.firstAt)}</td>
                  <td>{sec(s.lastAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p style={{ fontSize: 12, color: '#666', margin: '2px 0' }}>
            시각은 시험 시작 기준 (자유 관찰에서는 분석 시작 기준). 제외된 묶음은 오른쪽 표의 결과 칸에
            {' '}{Object.values(REASON_TEXT).join(' / ')}로 표시한다.
          </p>
        </div>

        <div style={{ flex: '1 1 480px', minWidth: 0 }}>
          <div style={{ display: 'flex', gap: 16, fontVariantNumeric: 'tabular-nums', fontSize: 14 }}>
            <span>{graphSeat}</span>
            {GROUPS.map((g) => (
              <span key={g}>
                {GROUP_LABELS[g]} {stats.speeds[g] === null ? '결측' : stats.speeds[g]!.toFixed(2)}
              </span>
            ))}
          </div>
          <canvas ref={graphRef} style={{ width: '100%', height: 300, display: 'block' }} />
          <p style={{ fontSize: 12, color: '#666', margin: '2px 0 8px' }}>
            빨강 점선 = 시작 기준, 파랑 점선 = 끝 기준, 노랑 = 자르는 중, 초록 = 잘린 동작, 회색 = 결측(가림·이동자).
            떨림 제거 때문에 그래프는 약 {Math.floor(cfg.smoothing.window / 2)}프레임 늦게 나온다.
          </p>
          <h3 style={{ fontSize: 14, margin: '8px 0 4px' }}>잘린 동작 (최근 12개)</h3>
          <table style={{ fontSize: 13, borderCollapse: 'collapse', width: '100%', fontVariantNumeric: 'tabular-nums' }}>
            <thead>
              <tr style={{ textAlign: 'left', borderBottom: '1px solid #ccc' }}>
                <th>#</th><th>좌석</th><th>부위</th><th>시작(초)</th><th>길이(초)</th><th>반복 묶음</th>
              </tr>
            </thead>
            <tbody>
              {segList.length === 0 && (
                <tr><td colSpan={6} style={{ color: '#888' }}>잘린 동작 없음</td></tr>
              )}
              {segList.map(({ s, a }) => (
                <tr key={s.n}>
                  <td>{s.n}</td>
                  <td>{s.seatId}</td>
                  <td>{GROUP_LABELS[s.group]}</td>
                  <td>{rel(s.startT)}</td>
                  <td>{((s.endT - s.startT) / 1000).toFixed(2)}</td>
                  <td>
                    {!a
                      ? '기준 동작'
                      : a.isNew
                        ? `새 묶음 #${a.clusterId}${a.similarity ? ` (가장 가까운 ${a.similarity.toFixed(2)})` : ''}`
                        : `#${a.clusterId}에 추가 (유사도 ${a.similarity.toFixed(2)}, ${a.count}회)`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          <RepeatTable
            clusters={analysis.clusters}
            exclusions={analysis.exclusions}
            latestId={analysis.assignments[analysis.assignments.length - 1]?.clusterId ?? null}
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
