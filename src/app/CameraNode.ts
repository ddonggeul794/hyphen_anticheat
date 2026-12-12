// 카메라 기기 쪽: 카메라 열기 → 관절 좌표 → 좌석 분석 → 의심 신호.
// 감독관 화면은 이 클래스가 보내는 이벤트(신호·좌석 상태·자리 비움)만 받는다. 단계 7에서는 이 이벤트만 중계 서버로 보낸다.
// 영상 프레임은 MediaPipe에 넘기기만 하고 어디에도 저장하지 않는다. 실시간 영상은 감독관이 누를 때만 stream을 화면에 붙인다.

import { config, landmarkIndices, type Config } from '../engine/config';
import { createPoseDetector, isVisible, type PoseDetector } from '../engine/pose';
import { autoSeats, registerSeats, type SeatArea, type SeatFrame } from '../engine/seats';
import { SessionAnalyzer, splitByPhase, type EmittedSegment, type PresenceEvent, type SeatMode, type SessionSetup } from '../engine/session';
import { SignalEngine } from '../engine/signals';
import type { PoseFrame, Signal } from '../engine/types';
import { openCamera, stopStream, type CameraChoice } from '../shared/camera';

export type SeatStatus = { seatId: string; status: SeatFrame['status']; joints: number; mode: SeatMode; hiddenSince: number | null };

export type NodeEvent =
  | { type: 'signal'; signal: Signal; isNew: boolean }
  | { type: 'presence'; event: PresenceEvent }
  | { type: 'status'; t: number; seats: SeatStatus[]; people: number; inSeats: number; fps: number };

export class CameraNode {
  readonly video: HTMLVideoElement;
  private stream: MediaStream | null = null;
  private detector: PoseDetector | null = null;
  private analyzer: SessionAnalyzer;
  private engine: SignalEngine | null = null;
  private segments: EmittedSegment[] = [];
  private handle = 0;
  private running = false;
  private lastStatus = 0;
  private frames: number[] = [];
  private frameListeners = new Set<(f: PoseFrame, seatFrames: SeatFrame[]) => void>();
  lastFrame: PoseFrame | null = null;
  /** 최근 프레임 (config.registerLookbackSec, 좌표만, 승인·지각 등록용) */
  private recent: PoseFrame[] = [];
  lastSeatFrames: SeatFrame[] = [];
  /** 정규화 좌표를 픽셀로 바꿀 때 쓰는 영상 크기 */
  size = { w: 640, h: 480 };

  constructor(
    readonly cameraId: string,
    private onEvent: (e: NodeEvent) => void,
    private c: Config = config,
  ) {
    this.video = document.createElement('video');
    this.video.muted = true;
    this.video.playsInline = true;
    this.analyzer = new SessionAnalyzer({ seats: [], zones: [], anchors: {} }, c, cameraId);
  }

  get mediaStream(): MediaStream | null {
    return this.stream;
  }

  get setup(): SessionSetup {
    return this.analyzer.currentSetup;
  }

  get aspect(): number {
    return this.size.w / this.size.h;
  }

  async open(choice: CameraChoice, width: number, height: number, baseUrl: string): Promise<string> {
    this.close();
    this.detector ??= await createPoseDetector({ baseUrl, c: this.c });
    this.stream = await openCamera(choice, width, height);
    this.video.srcObject = this.stream;
    await this.video.play();
    this.size = { w: this.video.videoWidth, h: this.video.videoHeight };
    this.running = true;
    this.loop();
    return `${this.detector.model.replace('.task', '')} · ${this.detector.delegate}`;
  }

  close(): void {
    this.running = false;
    cancelAnimationFrame(this.handle);
    stopStream(this.stream);
    this.stream = null;
    this.video.srcObject = null;
  }

  dispose(): void {
    this.close();
    this.detector?.close();
    this.detector = null;
  }

  onFrame(fn: (f: PoseFrame, seatFrames: SeatFrame[]) => void): () => void {
    this.frameListeners.add(fn);
    return () => this.frameListeners.delete(fn);
  }

  setSetup(s: SessionSetup): void {
    this.analyzer.setSetup(s);
  }

  /** 좌석 자동 찾기: 지금 보이는 사람마다 좌석 영역을 만든다 (통로는 지금 설정 그대로) */
  autoSeats(): SeatArea[] {
    const f = this.lastFrame;
    return f ? autoSeats(f.poses, this.analyzer.currentSetup.zones, this.aspect, this.c) : [];
  }

  /** 승인: 지금 좌석에 앉은 사람을 등록한다. 등록된 좌석 id 목록 */
  register(): string[] {
    const s = this.analyzer.currentSetup;
    // 최근 프레임을 새것부터 보며, 아직 등록 안 된 좌석에 사람이 잡힌 가장 최근 위치로 등록한다
    const anchors: ReturnType<typeof registerSeats> = {};
    for (const f of [...this.recent].reverse()) {
      const a = registerSeats(f.poses, s.seats.filter((x) => !anchors[x.id]), s.zones, this.aspect, this.c);
      Object.assign(anchors, a);
    }
    this.analyzer.setSetup({ ...s, anchors });
    this.analyzer.reset();
    return Object.keys(anchors);
  }

  /** 한 좌석만 지금 앉은 사람으로 다시 등록 (지각 입실) */
  registerSeat(seatId: string): boolean {
    return [...this.recent].reverse().some((f) => this.analyzer.registerSeat(seatId, f, this.aspect));
  }

  startBaseline(t: number): void {
    this.segments = [];
    this.analyzer.phase = { baselineStartT: t, examStartT: null };
  }

  /** 시험 시작(또는 시험지 배부 지연으로 다시 시작). 그 전까지의 동작이 기준 수집 동작이 된다. */
  startExam(t: number): void {
    this.analyzer.phase = { baselineStartT: this.analyzer.phase.baselineStartT ?? t, examStartT: t };
    const { baseline } = splitByPhase(this.segments, this.analyzer.phase);
    const seatIds = Object.keys(this.analyzer.currentSetup.anchors);
    this.engine = new SignalEngine(seatIds, this.c, [this.cameraId]);
    this.engine.setBaseline(baseline);
  }

  setMode(seatId: string, mode: SeatMode): void {
    this.analyzer.setMode(seatId, mode);
  }

  setPaused(on: boolean): void {
    this.analyzer.setPaused(on);
  }

  setPatrol(on: boolean): void {
    this.analyzer.setPatrol(on);
  }

  setChecking(seatId: string, on: boolean): void {
    this.analyzer.setChecking(seatId, on);
  }

  /** 새 영상 프레임마다 한 번 처리한다 */
  private loop(): void {
    let lastTime = -1;
    let lastRun = -Infinity;
    const step = () => {
      if (!this.running) return;
      const now = performance.now();
      // config.maxFps보다 빠르게 처리하지 않는다 (기준값을 맞춘 처리 속도와 맞추기 위함). 10%는 프레임 간격 흔들림 여유
      if (this.detector && this.video.readyState >= 2 && this.video.currentTime !== lastTime && now - lastRun >= 900 / this.c.maxFps) {
        lastTime = this.video.currentTime;
        lastRun = now;
        this.process(this.detector.detect(this.video, performance.now()));
      }
      this.handle = requestAnimationFrame(step);
    };
    step();
  }

  private process(frame: PoseFrame): void {
    this.size = { w: this.video.videoWidth || this.size.w, h: this.video.videoHeight || this.size.h };
    const st = this.analyzer.push(frame, this.aspect);
    this.lastFrame = frame;
    this.recent.push(frame);
    while (this.recent.length && this.recent[0]!.t < frame.t - this.c.registerLookbackSec * 1000) this.recent.shift();
    this.lastSeatFrames = st.seatFrames;
    this.frames.push(frame.t);
    while (this.frames.length && this.frames[0]! < frame.t - 2000) this.frames.shift();
    this.frameListeners.forEach((fn) => fn(frame, st.seatFrames));

    for (const ev of st.presence) this.onEvent({ type: 'presence', event: ev });
    for (const s of st.lost) this.onEvent({ type: 'signal', signal: s, isNew: true });
    const examStart = this.analyzer.phase.examStartT;
    for (const seg of st.segments) {
      // 모든 동작을 남겨 둔다: 시험 시작(또는 배부 지연으로 다시 시작) 때 그 전 동작이 기준 수집 동작이 된다. 좌표에서 계산한 숫자만 담는다.
      this.segments.push(seg);
      if (examStart !== null && seg.startT >= examStart && this.engine) {
        const r = this.engine.add(seg.seatId, seg, seg.emittedAt, examStart);
        if (r) this.onEvent({ type: 'signal', ...r });
      }
    }

    if (frame.t - this.lastStatus >= 500) {
      this.lastStatus = frame.t;
      const idx = landmarkIndices(this.c);
      const seats = st.seatFrames.map((sf) => ({
        seatId: sf.seatId,
        status: sf.status,
        joints: sf.poseIndex >= 0 ? idx.filter((i) => isVisible(frame.poses[sf.poseIndex]!.landmarks[i], this.c)).length : 0,
        mode: this.analyzer.mode(sf.seatId),
        hiddenSince: this.analyzer.hiddenSince(sf.seatId),
      }));
      const n = this.frames.length;
      this.onEvent({
        type: 'status',
        t: frame.t,
        seats,
        people: frame.poses.length,
        inSeats: st.seatFrames.filter((s) => s.poseIndex >= 0).length,
        fps: n > 1 ? ((n - 1) * 1000) / (this.frames[n - 1]! - this.frames[0]!) : 0,
      });
    }
  }
}
