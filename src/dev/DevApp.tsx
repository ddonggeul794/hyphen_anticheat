import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { axisCount, config, GROUPS, landmarkIndices, type Config } from '../engine/config';
import { createPoseDetector, visibleCount, type PoseDetector } from '../engine/pose';
import { rectFromPoints, registerSeats, type Rect, type SeatAnchor, type SeatArea, type SeatFrame } from '../engine/seats';
import { SessionAnalyzer, splitByPhase, type EmittedSegment, type Phase, type SessionSetup } from '../engine/session';
import { analyzeRepeats } from '../engine/signals';
import type { Group, PoseFrame, Signal, Vec2 } from '../engine/types';
import { EnvCheck } from '../shared/EnvCheck';
import { FpsCounter } from '../shared/fps';
import { listCameras, openCamera, RESOLUTIONS, stopStream, type CameraChoice } from '../shared/camera';
import { drawPoses, drawSeats, personColor } from '../shared/drawPoses';
import { download, EvalPanel } from './EvalPanel';
import { encodeRecording, recordingDurationMs, type Label, type Recording } from './recording';
import { REASON_TEXT, RepeatTable } from './RepeatTable';
import { drawSpeedGraph, GRAPH_WINDOW_MS, GROUP_LABELS, type HistoryPoint } from './speedGraph';
import { Sliders } from './Sliders';

// 개발 빌드: 관절 표시(단계 1), 동작 자르기(단계 2), 반복 묶기(단계 3),
// 좌석·기준 수집·제외 규칙·의심 신호(단계 4), 좌표 녹화·재생·정답 표시·평가(단계 5).
// 영상 프레임은 <video>로 보여주고 MediaPipe에 넘기기만 한다. 캔버스·저장소·서버 어디에도 쓰지 않는다.
// 녹화는 관절 좌표만 JSON 파일로 내려받는다.

const MODELS = ['pose_landmarker_lite.task', 'pose_landmarker_full.task'];
/** 좌석을 그리지 않았을 때 쓰는 화면 전체 좌석 */
const WHOLE_SEAT: SeatArea = { id: 'seat-1', rect: { x: 0, y: 0, w: 1, h: 1 } };
/** 개발 빌드는 카메라 한 대 */
const DEV_CAMERA = 'cam-1';
/** 다시 계산할 동작 수 상한 (기준값을 바꾸면 처음부터 다시 묶는다) */
const MAX_SEGMENTS = 1000;
/** 너무 작은 사각형(실수로 클릭)은 무시 */
const MIN_RECT = 0.02;
const PLAY_SPEEDS = [1, 2, 4, 8];

type Stats = {
  fps: number;
  inferMs: number;
  people: number[];
  videoSize: string;
  speeds: Record<Group, number | null>;
};

type DrawMode = 'none' | 'seat' | 'zone';

/** 녹화 중 상태 (시각은 프레임 시각 그대로, 저장할 때 녹화 시작 기준으로 바꾼다) */
type RecState = { t0: number; frames: PoseFrame[]; labels: Label[] };

/** 지금 열려 있는 정답 구간 (Space로 시작, 다시 Space로 끝) */
type OpenLabel = { seatId: string; startT: number };

const NO_PHASE: Phase = { baselineStartT: null, examStartT: null };

function stamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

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
  const setupRef = useRef<SessionSetup>({ seats, zones, anchors });
  const seatFramesRef = useRef<SeatFrame[]>([]);
  const draftRef = useRef<{ start: Vec2; rect: Rect } | null>(null);
  const flaggedRef = useRef(new Set<string>());
  const [seatFrames, setSeatFrames] = useState<SeatFrame[]>([]);

  // 분석 (실시간 카메라와 재생이 같은 분석기를 쓴다)
  const analyzerRef = useRef(new SessionAnalyzer(setupRef.current, config, DEV_CAMERA));
  const historiesRef = useRef(new Map<string, HistoryPoint[]>());
  const segmentsRef = useRef<EmittedSegment[]>([]);
  const t0Ref = useRef<number | null>(null);
  const lastTRef = useRef<number | null>(null);
  const [allSegs, setAllSegs] = useState<EmittedSegment[]>([]);
  const [lostSignals, setLostSignals] = useState<Signal[]>([]);
  const [graphSeat, setGraphSeat] = useState(WHOLE_SEAT.id);
  const graphSeatRef = useRef(graphSeat);
  const labelsRef = useRef(new Map<number, string>());

  // 단계
  const [phase, setPhaseState] = useState<Phase>(NO_PHASE);
  const phaseRef = useRef(phase);
  const setPhase = useCallback((p: Phase) => {
    phaseRef.current = p;
    analyzerRef.current.phase = p;
    setPhaseState(p);
  }, []);
  const [now, setNow] = useState(0);

  // 카메라
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const [choice, setChoice] = useState<CameraChoice>('facing:user');
  const [resIdx, setResIdx] = useState(0);
  const [model, setModel] = useState<string>(config.model.pose);
  const [mirror, setMirror] = useState(true);
  const mirrorRef = useRef(mirror);
  const [running, setRunning] = useState(false);
  const [frameSize, setFrameSize] = useState({ w: 640, h: 480 });
  const [modelInfo, setModelInfo] = useState('모델 불러오는 중…');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [stats, setStats] = useState<Stats>({
    fps: 0, inferMs: 0, people: [], videoSize: '-',
    speeds: { head: null, leftArm: null, rightArm: null },
  });

  // 녹화·재생·정답 표시·평가 파일
  const recRef = useRef<RecState | null>(null);
  const [recording, setRecording] = useState(false);
  const [recNote, setRecNote] = useState('');
  const [openLabel, setOpenLabel] = useState<OpenLabel | null>(null);
  const openLabelRef = useRef<OpenLabel | null>(null);
  const [labelCount, setLabelCount] = useState(0);
  const [files, setFiles] = useState<Recording[]>([]);
  const [play, setPlay] = useState<Recording | null>(null);
  const playRef = useRef<Recording | null>(null);
  const [playing, setPlaying] = useState(false);
  const [playSpeed, setPlaySpeed] = useState(1);
  const playIdxRef = useRef(0);
  const source: 'camera' | 'playback' = play ? 'playback' : 'camera';

  // 화면 값 → 프레임 루프에서 읽는 ref
  useEffect(() => {
    setupRef.current = { seats, zones, anchors };
    analyzerRef.current.setSetup(setupRef.current);
  }, [seats, zones, anchors]);
  useEffect(() => { mirrorRef.current = mirror; }, [mirror]);
  useEffect(() => { drawModeRef.current = drawMode; }, [drawMode]);
  useEffect(() => { graphSeatRef.current = graphSeat; }, [graphSeat]);
  useEffect(() => { playRef.current = play; }, [play]);
  useEffect(() => {
    if (!seats.some((s) => s.id === graphSeat)) setGraphSeat(seats[0]!.id);
  }, [seats, graphSeat]);

  // 기준값이 바뀌면 분석에 바로 반영
  useEffect(() => {
    cfgRef.current = cfg;
    analyzerRef.current.setConfig(cfg);
  }, [cfg]);

  // 기준 수집 동작 / 시험 중 동작 나누기 (동작의 시작 시각 기준)
  const split = useMemo(() => {
    const { baseline, exam } = splitByPhase(allSegs, phase);
    return { baseline, exam, examSegs: exam.map((e) => e.item) };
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
    analyzerRef.current.reset();
    historiesRef.current.clear();
    segmentsRef.current = [];
    t0Ref.current = null;
    setAllSegs([]);
    setLostSignals([]);
  }, []);

  const resetAnalysis = useCallback(() => {
    clearAnalysis();
    setPhase(NO_PHASE);
  }, [clearAnalysis, setPhase]);

  /** 좌석·통로·등록을 한꺼번에 바꾼다 (재생 시작 때 파일 설정으로) */
  const applySetup = useCallback((s: SessionSetup) => {
    const whole = s.seats.length === 1 && s.seats[0]!.id === WHOLE_SEAT.id;
    setSeatAreas(whole ? [] : s.seats);
    setZones(s.zones);
    setAnchors(s.anchors);
    setupRef.current = s;
    analyzerRef.current.setSetup(s);
  }, []);

  const clock = () => lastTRef.current ?? performance.now();

  const register = useCallback((): boolean => {
    const f = frameRef.current;
    if (!f) {
      setNotice('카메라를 켠 뒤 등록하세요.');
      return false;
    }
    const s = setupRef.current;
    const a = registerSeats(f.poses, s.seats, s.zones, frameSize.w / frameSize.h, cfgRef.current);
    const n = Object.keys(a).length;
    if (n === 0) {
      setNotice('좌석 영역 안에 어깨가 보이는 사람이 없어 등록하지 못했습니다.');
      return false;
    }
    applySetup({ ...s, anchors: a });
    clearAnalysis();
    const missing = s.seats.filter((x) => !a[x.id]).map((x) => x.id);
    setNotice(`${n}개 좌석 등록${missing.length ? ` (사람이 없어 빠진 좌석: ${missing.join(', ')})` : ''}. 이후 들어온 사람은 학생으로 세지 않습니다.`);
    return true;
  }, [clearAnalysis, applySetup, frameSize]);

  const unregister = useCallback(() => {
    applySetup({ ...setupRef.current, anchors: {} });
    resetAnalysis();
    setNotice('등록 해제');
  }, [resetAnalysis, applySetup]);

  const startBaseline = useCallback(() => {
    if (Object.keys(setupRef.current.anchors).length === 0 && !register()) return;
    clearAnalysis();
    setPhase({ baselineStartT: clock(), examStartT: null });
  }, [register, clearAnalysis, setPhase]);

  const startExam = useCallback(() => {
    setPhase({ baselineStartT: phaseRef.current.baselineStartT, examStartT: clock() });
  }, [setPhase]);

  // ---- 정답 표시 (Space) ----
  const toggleLabel = useCallback(() => {
    const t = lastTRef.current;
    if (t === null || (!recRef.current && !playRef.current)) return;
    const open = openLabelRef.current;
    if (!open) {
      const o = { seatId: graphSeatRef.current, startT: t };
      openLabelRef.current = o;
      setOpenLabel(o);
      return;
    }
    const label: Label = { seatId: open.seatId, startT: open.startT, endT: Math.max(t, open.startT) };
    openLabelRef.current = null;
    setOpenLabel(null);
    if (recRef.current) {
      recRef.current.labels.push(label);
      setLabelCount(recRef.current.labels.length);
    } else if (playRef.current) {
      const cur = playRef.current;
      const next = { ...cur, labels: [...cur.labels, label] };
      playRef.current = next;
      setPlay(next);
      setFiles((fs) => fs.map((f) => (f.name === cur.name ? next : f)));
      setLabelCount(next.labels.length);
    }
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || e.repeat) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' && (e.target as HTMLInputElement).type === 'text') return;
      if (tag === 'TEXTAREA') return;
      if (!recRef.current && !playRef.current) return;
      e.preventDefault();
      toggleLabel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggleLabel]);

  // ---- 녹화 ----
  const startRecording = useCallback(() => {
    recRef.current = { t0: clock(), frames: [], labels: [] };
    openLabelRef.current = null;
    setOpenLabel(null);
    setLabelCount(0);
    setRecording(true);
  }, []);

  const stopRecording = useCallback(() => {
    const r = recRef.current;
    recRef.current = null;
    setRecording(false);
    if (!r || r.frames.length === 0) return;
    const end = r.frames[r.frames.length - 1]!.t;
    const open = openLabelRef.current;
    if (open) r.labels.push({ seatId: open.seatId, startT: open.startT, endT: end });
    openLabelRef.current = null;
    setOpenLabel(null);
    const rel = (t: number | null) => (t === null ? null : t - r.t0);
    const s = setupRef.current;
    const rec: Recording = {
      name: `coords-${stamp()}.json`,
      note: recNote,
      createdAt: new Date().toISOString(),
      video: { width: frameSize.w, height: frameSize.h },
      model,
      config: cfgRef.current,
      setup: { seats: s.seats, zones: s.zones, anchors: s.anchors },
      phase: { baselineStartT: rel(phaseRef.current.baselineStartT), examStartT: rel(phaseRef.current.examStartT) },
      frames: r.frames.map((f) => ({ ...f, t: f.t - r.t0 })),
      labels: r.labels.map((l) => ({ ...l, startT: l.startT - r.t0, endT: l.endT - r.t0 })),
    };
    download(rec.name, encodeRecording(rec, landmarkIndices()), 'application/json');
    setFiles((fs) => [...fs, rec]);
    setNotice(`녹화 저장: ${rec.name} (${(recordingDurationMs(rec) / 1000).toFixed(0)}초, 프레임 ${rec.frames.length}, 정답 ${rec.labels.length}). 아래 평가 표에 추가했습니다.`);
  }, [recNote, frameSize, model]);

  // ---- 카메라 ----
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
      setFrameSize({ w: video.videoWidth, h: video.videoHeight });
      setRunning(true);
      setCameras(await listCameras());
    } catch (e) {
      setRunning(false);
      setError(`카메라를 열 수 없습니다: ${String(e)}`);
    }
  }, [choice, resIdx]);

  const stop = useCallback(() => {
    if (recRef.current) stopRecording();
    stopStream(streamRef.current);
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    frameRef.current = null;
    setRunning(false);
  }, [stopRecording]);

  // 카메라나 해상도를 바꾸면 켜져 있을 때 다시 연다
  useEffect(() => {
    if (running) void start();
  }, [choice, resIdx]); // eslint 없음: running/start는 의도적으로 제외

  // ---- 재생 ----
  const startPlayback = useCallback((rec: Recording) => {
    if (running) stop();
    if (recRef.current) stopRecording();
    openLabelRef.current = null;
    setOpenLabel(null);
    applySetup(rec.setup);
    clearAnalysis();
    setPhase(rec.phase);
    setFrameSize({ w: rec.video.width, h: rec.video.height });
    playIdxRef.current = 0;
    lastTRef.current = null;
    frameRef.current = null;
    playRef.current = rec;
    setPlay(rec);
    setLabelCount(rec.labels.length);
    setPlaying(true);
    setNotice(`재생: ${rec.name} (영상 없음, 좌표만). Space로 정답 구간을 더할 수 있고, 평가 표의 [저장]으로 정답 포함 파일을 받는다.`);
  }, [running, stop, stopRecording, applySetup, clearAnalysis, setPhase]);

  const closePlayback = useCallback(() => {
    setPlaying(false);
    setPlay(null);
    playRef.current = null;
    openLabelRef.current = null;
    setOpenLabel(null);
    resetAnalysis();
    frameRef.current = null;
    lastTRef.current = null;
  }, [resetAnalysis]);

  // ---- 프레임 처리 (카메라·재생 공통) ----
  useEffect(() => {
    const live = source === 'camera' && running;
    const replay = source === 'playback' && playing;
    if (!live && !replay) return;
    const video = videoRef.current!;
    const canvas = canvasRef.current!;
    const ctx = canvas.getContext('2d')!;
    const gctx = graphRef.current!.getContext('2d')!;
    let stopped = false;
    let handle = 0;
    let fileFps = 0;

    // 화면 크기: 카메라는 영상 크기, 재생은 녹화 파일의 영상 크기
    const frameSizeRef = { w: frameSize.w, h: frameSize.h };

    const handleFrame = (frame: PoseFrame, aspect: number) => {
      frameRef.current = frame;
      lastTRef.current = frame.t;
      const step = analyzerRef.current.push(frame, aspect);
      seatFramesRef.current = step.seatFrames;
      if (step.lost.length) setLostSignals((prev) => [...prev, ...step.lost]);
      if (recRef.current) recRef.current.frames.push(frame);

      for (const [seatId, ms] of Object.entries(step.steps)) {
        if (!ms) continue;
        if (t0Ref.current === null) t0Ref.current = ms.t;
        const speed = {} as HistoryPoint['speed'];
        const state = {} as HistoryPoint['state'];
        for (const g of GROUPS) {
          speed[g] = ms.groups[g].speed;
          state[g] = ms.groups[g].state;
        }
        let hist = historiesRef.current.get(seatId);
        if (!hist) historiesRef.current.set(seatId, (hist = []));
        hist.push({ t: ms.t, speed, state });
        while (hist.length && hist[0]!.t < ms.t - GRAPH_WINDOW_MS - 1000) hist.shift();
      }
      if (step.segments.length) {
        segmentsRef.current = [...segmentsRef.current, ...step.segments].slice(-200);
        setAllSegs((prev) => [...prev, ...step.segments].slice(-MAX_SEGMENTS));
      }
    };

    const draw = (frame: PoseFrame | null) => {
      if (canvas.width !== frameSizeRef.w || canvas.height !== frameSizeRef.h) {
        canvas.width = frameSizeRef.w;
        canvas.height = frameSizeRef.h;
      }
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const d = draftRef.current;
      drawSeats(ctx, {
        seats: setupRef.current.seats,
        zones: setupRef.current.zones,
        frames: seatFramesRef.current,
        registered: new Set(Object.keys(setupRef.current.anchors)),
        flagged: flaggedRef.current,
        draft: d ? { rect: d.rect, kind: drawModeRef.current === 'zone' ? 'zone' : 'seat' } : null,
        mirror: mirrorRef.current,
      });
      drawPoses(ctx, frame, seatFramesRef.current.filter((f) => f.poseIndex >= 0).map((f) => f.poseIndex));
      const gs = graphSeatRef.current;
      drawSpeedGraph(gctx, historiesRef.current.get(gs) ?? [], segmentsRef.current.filter((s) => s.seatId === gs), cfgRef.current, labelsRef.current);
    };

    if (live) {
      let lastVideoTime = -1;
      let lastRun = -Infinity;
      const useRvfc = 'requestVideoFrameCallback' in video;
      const step = () => {
        if (stopped) return;
        const d = detectorRef.current;
        // 앱과 같은 최대 처리 속도 (config.maxFps)
        if (d && video.readyState >= 2 && video.currentTime !== lastVideoTime && performance.now() - lastRun >= 900 / cfgRef.current.maxFps) {
          lastVideoTime = video.currentTime;
          lastRun = performance.now();
          frameSizeRef.w = video.videoWidth;
          frameSizeRef.h = video.videoHeight;
          const t0 = performance.now();
          const frame = d.detect(video, t0);
          const t1 = performance.now();
          fpsRef.current.tick(t1);
          inferRef.current.push(t1 - t0);
          if (inferRef.current.length > 30) inferRef.current.shift();
          handleFrame(frame, video.videoWidth / video.videoHeight);
          draw(frame);
        } else if (draftRef.current) {
          draw(frameRef.current);
        }
        handle = useRvfc ? video.requestVideoFrameCallback(step) : requestAnimationFrame(step);
      };
      step();
    } else {
      const rec = playRef.current!;
      fileFps = rec.frames.length > 1 ? (rec.frames.length - 1) / (recordingDurationMs(rec) / 1000) : 0;
      const aspect = rec.video.width / rec.video.height;
      const startIdx = playIdxRef.current;
      const wall0 = performance.now();
      const file0 = rec.frames[startIdx]?.t ?? 0;
      const step = () => {
        if (stopped) return;
        const r = playRef.current;
        if (!r) return;
        const target = file0 + (performance.now() - wall0) * playSpeed;
        let last: PoseFrame | null = null;
        while (playIdxRef.current < r.frames.length && r.frames[playIdxRef.current]!.t <= target) {
          last = r.frames[playIdxRef.current]!;
          handleFrame(last, aspect);
          playIdxRef.current++;
        }
        if (last || draftRef.current) draw(last ?? frameRef.current);
        if (playIdxRef.current >= r.frames.length) {
          setNow(lastTRef.current ?? 0);
          setSeatFrames(seatFramesRef.current);
          setPlaying(false);
          setNotice(`재생 끝: ${r.name}`);
          return;
        }
        handle = requestAnimationFrame(step);
      };
      step();
    }

    // 화면 숫자는 0.5초마다 갱신. 기준 수집 시간이 지나면 시험 시작으로 넘어간다 (실시간만).
    const timer = setInterval(() => {
      const f = frameRef.current;
      const ms = inferRef.current;
      const hist = historiesRef.current.get(graphSeatRef.current) ?? [];
      const last = hist[hist.length - 1];
      const t = lastTRef.current ?? 0;
      setNow(t);
      setSeatFrames(seatFramesRef.current);
      setStats({
        // 재생은 녹화 파일의 프레임/초 (화면 갱신과 무관)
        fps: live ? fpsRef.current.fps() : fileFps,
        inferMs: live && ms.length ? ms.reduce((a, b) => a + b, 0) / ms.length : 0,
        people: f ? f.poses.map((p) => visibleCount(p, cfgRef.current)) : [],
        videoSize: `${frameSizeRef.w} × ${frameSizeRef.h}${live ? '' : ' (녹화)'}`,
        speeds: last?.speed ?? { head: null, leftArm: null, rightArm: null },
      });
      const ph = phaseRef.current;
      if (live && ph.baselineStartT !== null && ph.examStartT === null && t - ph.baselineStartT >= cfgRef.current.baselineSec * 1000) {
        setPhase({ baselineStartT: ph.baselineStartT, examStartT: ph.baselineStartT + cfgRef.current.baselineSec * 1000 });
      }
    }, 500);

    return () => {
      stopped = true;
      clearInterval(timer);
      if (live && 'cancelVideoFrameCallback' in video) video.cancelVideoFrameCallback(handle);
      cancelAnimationFrame(handle);
      // 재생을 멈추거나 끝나도 마지막 장면은 남긴다
      if (live) ctx.clearRect(0, 0, canvas.width, canvas.height);
    };
  }, [source, running, playing, playSpeed, frameSize, setPhase]);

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
  // 재생에서는 파일에 시험 시작 시각이 미리 있으므로 지금 시각과 비교한다
  const phaseName = phase.examStartT !== null && now >= phase.examStartT
    ? 'exam'
    : phase.baselineStartT !== null ? 'baseline' : 'free';
  const baselineLeft = phase.baselineStartT !== null
    ? Math.max(0, cfg.baselineSec - (now - phase.baselineStartT) / 1000)
    : cfg.baselineSec;
  const inPlayback = source === 'playback';
  const playPos = play ? `${sec(Math.max(0, now - (play.frames[0]?.t ?? 0)))} / ${sec(recordingDurationMs(play))}초` : '';
  const canLabel = recording || inPlayback;

  return (
    <main style={{ fontFamily: 'system-ui, sans-serif', padding: 12, maxWidth: 1200, margin: '0 auto' }}>
      <h1 style={{ fontSize: 20, margin: '4px 0 8px' }}>개발 빌드 · 좌석·기준 수집·의심 신호·녹화와 평가</h1>

      <section style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 8 }}>
        <label>
          카메라{' '}
          <select value={choice} disabled={inPlayback} onChange={(e) => {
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
          <select value={resIdx} disabled={inPlayback} onChange={(e) => setResIdx(Number(e.target.value))}>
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
        {running
          ? <button onClick={stop}>카메라 끄기</button>
          : <button onClick={() => { if (inPlayback) closePlayback(); void start(); }}>카메라 켜기</button>}
        <button onClick={resetAnalysis} disabled={inPlayback}>분석 초기화</button>
      </section>

      {error && <p style={{ color: '#c00' }}>{error}</p>}

      <section style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 16px', fontVariantNumeric: 'tabular-nums', marginBottom: 8 }}>
        <strong data-testid="fps">{inPlayback ? '녹화 FPS' : '처리 FPS'} {stats.fps.toFixed(1)}</strong>
        {!inPlayback && <span>추론 {stats.inferMs.toFixed(1)} ms</span>}
        <span>영상 {stats.videoSize}</span>
        {!inPlayback && <span>{modelInfo}</span>}
        <span>
          인식 {stats.people.length}명
          {stats.people.map((n, i) => (
            <span key={i} style={{ color: personColor(i), marginLeft: 8, fontWeight: 600 }}>● {n}/{nJoints}</span>
          ))}
        </span>
      </section>

      {/* 녹화·재생·정답 표시 */}
      <section style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 8, padding: 8, background: '#f7f2f2', borderRadius: 6 }}>
        {!inPlayback && (
          <>
            <label style={{ fontSize: 13 }}>
              녹화 메모{' '}
              <input type="text" value={recNote} onChange={(e) => setRecNote(e.target.value)} placeholder="예: 안경 만지기, 2m, 기준 수집 포함" style={{ width: 240 }} />
            </label>
            {recording
              ? <button onClick={stopRecording} style={{ fontWeight: 600, color: '#c00' }}>● 녹화 끝 (좌표 JSON 저장)</button>
              : <button onClick={startRecording} disabled={!running}>녹화 시작 (좌표만)</button>}
          </>
        )}
        {inPlayback && play && (
          <>
            <strong style={{ fontSize: 14 }}>재생 중: {play.name}</strong>
            <span style={{ fontVariantNumeric: 'tabular-nums' }}>{playPos}</span>
            <label style={{ fontSize: 13 }}>
              속도{' '}
              <select value={playSpeed} onChange={(e) => setPlaySpeed(Number(e.target.value))}>
                {PLAY_SPEEDS.map((s) => <option key={s} value={s}>{s}배</option>)}
              </select>
            </label>
            {playing && <button onClick={() => setPlaying(false)}>일시 정지</button>}
            {!playing && playIdxRef.current < play.frames.length && <button onClick={() => setPlaying(true)}>계속</button>}
            {!playing && playIdxRef.current >= play.frames.length && <span>재생 끝</span>}
            <button onClick={() => startPlayback(play)}>처음부터</button>
            <button onClick={closePlayback}>재생 닫기</button>
          </>
        )}
        <span style={{ fontSize: 13, color: canLabel ? undefined : '#999' }}>
          정답 표시: <kbd>Space</kbd>로 시작, 다시 <kbd>Space</kbd>로 끝 (좌석 = 아래 표에서 고른 좌석 {graphSeat}) · 정답 {labelCount}개
        </span>
        {openLabel && (
          <strong style={{ color: '#fff', background: '#c00', padding: '2px 8px', borderRadius: 4 }}>
            정답 구간 표시 중 ({openLabel.seatId}, {sec(Math.max(0, now - openLabel.startT))}초)
          </strong>
        )}
      </section>

      {/* 좌석·등록·기준 수집 */}
      <section style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 8, padding: 8, background: '#f3f6fa', borderRadius: 6 }}>
        <span style={{ fontSize: 13 }}>그리기:</span>
        {(['none', 'seat', 'zone'] as const).map((m) => (
          <label key={m} style={{ fontSize: 13 }}>
            <input type="radio" checked={drawMode === m} disabled={inPlayback} onChange={() => setDrawMode(m)} />
            {m === 'none' ? '끄기' : m === 'seat' ? '좌석 영역' : '통로(제외 영역)'}
          </label>
        ))}
        <button onClick={() => setSeatAreas((p) => p.slice(0, -1))} disabled={inPlayback || !seatAreas.length}>마지막 좌석 지우기</button>
        <button onClick={() => setZones((p) => p.slice(0, -1))} disabled={inPlayback || !zones.length}>마지막 통로 지우기</button>
        <span style={{ width: 12 }} />
        <button onClick={() => register()} disabled={!running}>등록(승인)</button>
        <button onClick={unregister} disabled={inPlayback || !registeredIds.length}>등록 해제</button>
        <span style={{ width: 12 }} />
        <button onClick={startBaseline} disabled={!running || phaseName === 'baseline'}>
          기준 수집 시작 ({cfg.baselineSec}초)
        </button>
        <button onClick={startExam} disabled={!running || phaseName !== 'baseline'}>지금 시험 시작</button>
        <strong style={{ fontSize: 14 }}>
          {phaseName === 'free' && '자유 관찰 (기준 수집 전: 모든 동작을 시험 중처럼 계산, 버릇 제외 없음)'}
          {phaseName === 'baseline' && (inPlayback
            ? `기준 수집 구간 · 시험 시작까지 ${sec(Math.max(0, (phase.examStartT ?? now) - now))}초`
            : `기준 수집 중 · 남은 ${baselineLeft.toFixed(0)}초 (시험지 배부 전 평소 움직임)`)}
          {phaseName === 'exam' && `시험 중 · ${sec(Math.max(0, now - phase.examStartT!))}초 · 기준 동작 ${split.baseline.length}개`}
        </strong>
        {phaseName === 'baseline' && !inPlayback && (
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
              aspectRatio: `${frameSize.w} / ${frameSize.h}`,
              cursor: drawMode === 'none' ? undefined : 'crosshair', touchAction: drawMode === 'none' ? undefined : 'none',
            }}
          >
            <video ref={videoRef} muted playsInline style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', visibility: inPlayback ? 'hidden' : undefined }} />
            <canvas ref={canvasRef} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }} />
          </div>
          <p style={{ fontSize: 13, color: '#666' }}>
            관절 {nJoints}개, 축 {axisCount(cfg)}개 · 흐린 점은 visibility {cfg.visibilityMin} 미만 · 흰 네모 = 좌석에서 따라가는 사람
            · 점선 좌석 = 미등록 또는 안 보임 · 주황 = 의심 신호 · 영상은 저장하지 않음
            {seatAreas.length === 0 && ' · 좌석을 그리지 않으면 화면 전체가 seat-1'}
            {inPlayback && ' · 재생 중에는 영상 없이 좌표만 그린다'}
          </p>

          <table style={{ fontSize: 13, borderCollapse: 'collapse', width: '100%', fontVariantNumeric: 'tabular-nums' }}>
            <thead>
              <tr style={{ textAlign: 'left', borderBottom: '1px solid #ccc' }}>
                <th>좌석</th><th>등록</th><th>상태</th><th>가림 시간</th><th>선택 (그래프·정답)</th>
              </tr>
            </thead>
            <tbody>
              {seats.map((s) => {
                const f = seatFrames.find((x) => x.seatId === s.id);
                const hidden = analyzerRef.current.hiddenSince(s.id);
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
            {' '}{Object.values(REASON_TEXT).join(' / ')}로 표시한다. 이 표는 지금까지 전체를 보고 다시 계산한 결과이고,
            평가 표는 신호가 처음 난 시각 기준이다.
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

      <EvalPanel files={files} setFiles={setFiles} cfg={cfg} onPlay={startPlayback} playingName={inPlayback ? play?.name ?? null : null} />

      <Sliders cfg={cfg} onChange={setCfg} />

      <details>
        <summary>환경 점검</summary>
        <EnvCheck />
      </details>
    </main>
  );
}
