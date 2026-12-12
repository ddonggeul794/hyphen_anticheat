// 한 카메라의 분석 흐름: 프레임 → 좌석 매칭 → 좌석별 동작 자르기 → (시험 중) 가림 감시.
// 실시간 카메라, 좌표 재생, 녹화 파일 평가가 모두 이 클래스를 거친다 (같은 입력이면 같은 결과).
// 영상은 받지 않고 좌표(PoseFrame)만 받는다.

import { config, type Config } from './config';
import { MotionTracker, type MotionStep } from './motion';
import { matchSeats, registerSeats, type Rect, type SeatAnchor, type SeatArea, type SeatFrame } from './seats';
import { OcclusionMonitor, type SeatSegment } from './signals';
import type { PoseFrame, Segment, Signal } from './types';

export type SessionSetup = { seats: SeatArea[]; zones: Rect[]; anchors: Record<string, SeatAnchor> };

/** 기준 수집 시작·시험 시작 시각 (프레임 시각과 같은 기준의 ms). null이면 아직 아님. */
export type Phase = { baselineStartT: number | null; examStartT: number | null };

/** 잘린 동작 + 좌석 + 나온 시각(그 동작이 잘려 나온 프레임의 시각, 떨림 제거·끝 유지만큼 늦다) */
export type EmittedSegment = Segment & { seatId: string; emittedAt: number; n: number };

/**
 * 좌석 감시 상태.
 * active = 분석 중, away = 자리 비움(화장실 등, 가림 경보 없음, 돌아오면 자동으로 active),
 * ended = 감시 종료(조기 퇴실), direct = 감독관 직접 감독(카메라 장애 등). away·ended·direct는 분석하지 않는다.
 */
export type SeatMode = 'active' | 'away' | 'ended' | 'direct';

/** 자리 비움·복귀 감지 */
/** registered: 승인 때 못 찾은 좌석에 사람이 계속 보여 자동 등록함 */
export type PresenceEvent = { seatId: string; kind: 'left' | 'returned' | 'registered'; t: number };

export type SessionStep = {
  t: number;
  presence: PresenceEvent[];
  seatFrames: SeatFrame[];
  /** 좌석별 이번 프레임 결과 (떨림 제거 창이 덜 찼으면 null) */
  steps: Record<string, MotionStep | null>;
  segments: EmittedSegment[];
  lost: Signal[];
};

/** 동작이 기준 수집 동작인지 시험 중 동작인지. 동작의 시작 시각으로 나눈다. 기준 수집 시작 전에 시작된 동작은 'drop'. */
export function segmentPhase(startT: number, p: Phase): 'drop' | 'baseline' | 'exam' {
  if (p.baselineStartT === null) return 'exam'; // 기준 수집을 안 했으면 모두 시험 중으로 본다 (버릇 제외 없음)
  if (startT < p.baselineStartT) return 'drop';
  if (p.examStartT === null || startT < p.examStartT) return 'baseline';
  return 'exam';
}

/** 동작 목록을 기준 수집 / 시험 중으로 나눈다 (시험 중 동작은 나온 순서 유지). */
export function splitByPhase<T extends Segment & { seatId: string }>(segs: T[], p: Phase) {
  const baseline: (SeatSegment & { item: T })[] = [];
  const exam: (SeatSegment & { item: T })[] = [];
  for (const s of segs) {
    const ph = segmentPhase(s.startT, p);
    if (ph === 'drop') continue;
    (ph === 'baseline' ? baseline : exam).push({ seatId: s.seatId, segment: s, item: s });
  }
  return { baseline, exam };
}

export class SessionAnalyzer {
  private trackers = new Map<string, MotionTracker>();
  private monitors = new Map<string, OcclusionMonitor>();
  private modes = new Map<string, SeatMode>();
  /** 좌석 학생이 안 보이기 시작한 시각과 그때 상태 (일어섰는지) */
  private gone = new Map<string, { since: number; stood: boolean; left: boolean }>();
  /** 자리 비움 중 다시 보이기 시작한 시각 */
  private back = new Map<string, number>();
  /** away 좌석이 실제로 비었는지 (비기 시작한 시각, 비었다고 확인되면 true). 화장실 예외는 학생이 아직 앉아 있을 때 누르므로 필요 */
  private vacant = new Map<string, number | true>();
  /** 시험 중 미등록 좌석에 사람이 보이기 시작한 시각 (자동 등록용) */
  private unregSeen = new Map<string, number>();
  private n = 0;
  private patrol = false;
  /** 감독관이 확인하러 간 좌석: 가림 경보를 내지 않는다 */
  private checking = new Set<string>();
  /** 전체 중단 (정전·화재 경보 등): 분석하지 않는다 */
  paused = false;
  phase: Phase = { baselineStartT: null, examStartT: null };

  constructor(
    private setup: SessionSetup,
    private c: Config = config,
    readonly cameraId = 'cam-1',
  ) {}

  get registered(): boolean {
    return Object.keys(this.setup.anchors).length > 0;
  }

  setConfig(c: Config): void {
    this.c = c;
    this.trackers.forEach((t) => t.setConfig(c));
    this.monitors.forEach((m) => m.setConfig(this.monitorConfig()));
  }

  /** [순회 중]: 가림 경보를 늦게 띄운다 (반복 동작 감지는 그대로) */
  setPatrol(on: boolean): void {
    this.patrol = on;
    this.monitors.forEach((m) => m.setConfig(this.monitorConfig()));
  }

  setChecking(seatId: string, on: boolean): void {
    if (on) {
      this.checking.add(seatId);
      this.monitors.get(seatId)?.reset();
    } else this.checking.delete(seatId);
  }

  private monitorConfig(): Config {
    return this.patrol ? { ...this.c, occlusionAlertSec: this.c.patrolOcclusionSec } : this.c;
  }

  mode(seatId: string): SeatMode {
    return this.modes.get(seatId) ?? 'active';
  }

  /** 좌석 감시 상태를 바꾼다. 분석을 멈췄다 다시 시작하면 그 사이에 걸친 동작은 버린다. */
  setMode(seatId: string, mode: SeatMode): void {
    this.modes.set(seatId, mode);
    this.trackers.get(seatId)?.reset();
    this.monitors.get(seatId)?.reset();
    this.gone.delete(seatId);
    this.back.delete(seatId);
    this.vacant.delete(seatId);
  }

  /** 전체 중단·재개. 재개하면 중단 전후가 이어진 동작이 생기지 않게 좌석별 흐름을 비운다. */
  setPaused(on: boolean): void {
    this.paused = on;
    this.trackers.forEach((t) => t.reset());
    this.monitors.forEach((m) => m.reset());
    this.gone.clear();
    this.back.clear();
    this.vacant.clear();
  }

  /** 한 좌석만 지금 앉은 사람으로 다시 등록한다 (지각 입실, 자리 이동 조정 뒤). 사람이 없으면 false. */
  registerSeat(seatId: string, frame: PoseFrame, aspect: number): boolean {
    const seat = this.setup.seats.find((x) => x.id === seatId);
    if (!seat) return false;
    const a = registerSeats(frame.poses, [seat], this.setup.zones, aspect, this.c)[seatId];
    if (!a) return false;
    this.setup = { ...this.setup, anchors: { ...this.setup.anchors, [seatId]: a } };
    this.trackers.get(seatId)?.reset();
    return true;
  }

  get currentSetup(): SessionSetup {
    return this.setup;
  }

  /** 좌석·통로·등록을 바꾼다. 좌석별 기록은 그대로 둔다 (지우려면 reset). */
  setSetup(setup: SessionSetup): void {
    this.setup = setup;
  }

  /** 좌석이 지금 가려진(안 보이는) 상태가 시작된 시각 */
  hiddenSince(seatId: string): number | null {
    return this.monitors.get(seatId)?.hiddenSince ?? null;
  }

  push(frame: PoseFrame, aspect: number): SessionStep {
    const { seats, zones, anchors } = this.setup;
    const seatFrames = matchSeats(frame.poses, seats, zones, anchors, aspect, this.c);
    const steps: Record<string, MotionStep | null> = {};
    const segments: EmittedSegment[] = [];
    const lost: Signal[] = [];
    const presence: PresenceEvent[] = [];
    const reg = this.registered;
    if (this.paused) return { t: frame.t, seatFrames, steps, segments, lost, presence };

    for (const sf of seatFrames) {
      const isReg = !!anchors[sf.seatId];
      // 등록한 뒤에는 등록된 좌석만 분석한다. 시험 중 미등록 좌석에 사람이 계속 앉아 있으면 자동 등록한다
      if (reg && !isReg) {
        if (this.phase.examStartT === null || sf.status !== 'tracked') {
          this.unregSeen.delete(sf.seatId);
          continue;
        }
        const since = this.unregSeen.get(sf.seatId) ?? frame.t;
        this.unregSeen.set(sf.seatId, since);
        if (frame.t - since >= this.c.autoRegisterSec * 1000 && this.registerSeat(sf.seatId, frame, aspect)) {
          this.unregSeen.delete(sf.seatId);
          presence.push({ seatId: sf.seatId, kind: 'registered', t: frame.t });
        }
        continue;
      }
      const mode = this.mode(sf.seatId);
      if (mode === 'ended' || mode === 'direct') continue;
      if (isReg && this.phase.examStartT !== null) {
        const ev = this.updatePresence(sf, frame.t);
        if (ev) presence.push(ev);
      }
      if (this.mode(sf.seatId) !== 'active') continue;
      const pose = sf.poseIndex >= 0 ? frame.poses[sf.poseIndex]! : null;
      let tr = this.trackers.get(sf.seatId);
      if (!tr) this.trackers.set(sf.seatId, (tr = new MotionTracker(this.c)));
      // 안 보이거나 이동자면 결측(공백)으로 넣는다 → 그 구간에 걸친 동작은 버려진다
      const step = tr.push(pose, frame.t, aspect);
      steps[sf.seatId] = step;

      // 가림 감시: 시험 중, 등록된 좌석만. 일어서서 나간 것(자리 비움 판정 대기)이나 확인 중인 좌석은 가림으로 세지 않는다
      const leaving = this.gone.get(sf.seatId)?.stood ?? false;
      if (isReg && this.phase.examStartT !== null && !leaving && !this.checking.has(sf.seatId)) {
        let m = this.monitors.get(sf.seatId);
        if (!m) this.monitors.set(sf.seatId, (m = new OcclusionMonitor(sf.seatId, this.monitorConfig())));
        const sig = m.push(frame.t, sf.status === 'tracked', this.phase.examStartT, [this.cameraId]);
        if (sig) lost.push(sig);
      }

      for (const s of step?.segments ?? []) {
        if (segmentPhase(s.startT, this.phase) === 'drop') continue;
        segments.push({ ...s, seatId: sf.seatId, emittedAt: frame.t, n: ++this.n });
      }
    }
    return { t: frame.t, seatFrames, steps, segments, lost, presence };
  }

  /**
   * 자리 비움·복귀 판정. active 좌석에서 일어선 뒤(mover) leaveSec 이상 학생이 안 보이면 자리 비움(away)으로 바꾼다.
   * away 좌석에서 학생이 returnSec 이상 다시 보이면 active로 되돌린다 (자동 연결, 감독관은 [복귀 확인]).
   */
  private updatePresence(sf: SeatFrame, t: number): PresenceEvent | null {
    const id = sf.seatId;
    const seen = sf.status === 'tracked';
    if (this.mode(id) === 'away') {
      if (!seen) {
        this.back.delete(id);
        // returnSec 이상 비어 있어야 "자리를 비웠다"고 본다 (그 전에 보이는 것은 아직 나가는 중)
        const v = this.vacant.get(id);
        if (v === undefined) this.vacant.set(id, t);
        else if (v !== true && t - v >= this.c.presence.returnSec * 1000) this.vacant.set(id, true);
        return null;
      }
      if (this.vacant.get(id) !== true) {
        this.vacant.delete(id);
        return null;
      }
      const since = this.back.get(id) ?? t;
      this.back.set(id, since);
      if (t - since < this.c.presence.returnSec * 1000) return null;
      this.setMode(id, 'active');
      return { seatId: id, kind: 'returned', t };
    }
    if (seen) {
      this.gone.delete(id);
      return null;
    }
    let g = this.gone.get(id);
    if (!g) this.gone.set(id, (g = { since: t, stood: sf.status === 'mover', left: false }));
    if (g.stood && !g.left && t - g.since >= this.c.presence.leaveSec * 1000) {
      g.left = true;
      this.setMode(id, 'away');
      this.vacant.set(id, true); // 이미 leaveSec 동안 비어 있었다
      return { seatId: id, kind: 'left', t };
    }
    return null;
  }

  reset(): void {
    this.trackers.clear();
    this.monitors.clear();
    this.modes.clear();
    this.gone.clear();
    this.back.clear();
    this.vacant.clear();
    this.n = 0;
  }
}
