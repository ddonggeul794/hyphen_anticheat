// 한 카메라의 분석 흐름: 프레임 → 좌석 매칭 → 좌석별 동작 자르기 → (시험 중) 가림 감시.
// 실시간 카메라, 좌표 재생, 녹화 파일 평가가 모두 이 클래스를 거친다 (같은 입력이면 같은 결과).
// 영상은 받지 않고 좌표(PoseFrame)만 받는다.

import { config, type Config } from './config';
import { MotionTracker, type MotionStep } from './motion';
import { matchSeats, type Rect, type SeatAnchor, type SeatArea, type SeatFrame } from './seats';
import { OcclusionMonitor, type SeatSegment } from './signals';
import type { PoseFrame, Segment, Signal } from './types';

export type SessionSetup = { seats: SeatArea[]; zones: Rect[]; anchors: Record<string, SeatAnchor> };

/** 기준 수집 시작·시험 시작 시각 (프레임 시각과 같은 기준의 ms). null이면 아직 아님. */
export type Phase = { baselineStartT: number | null; examStartT: number | null };

/** 잘린 동작 + 좌석 + 나온 시각(그 동작이 잘려 나온 프레임의 시각, 떨림 제거·끝 유지만큼 늦다) */
export type EmittedSegment = Segment & { seatId: string; emittedAt: number; n: number };

export type SessionStep = {
  t: number;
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
  private n = 0;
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
    this.monitors.forEach((m) => m.setConfig(c));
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
    const reg = this.registered;

    for (const sf of seatFrames) {
      const isReg = !!anchors[sf.seatId];
      // 등록한 뒤에는 등록된 좌석만 분석한다
      if (reg && !isReg) continue;
      const pose = sf.poseIndex >= 0 ? frame.poses[sf.poseIndex]! : null;
      let tr = this.trackers.get(sf.seatId);
      if (!tr) this.trackers.set(sf.seatId, (tr = new MotionTracker(this.c)));
      // 안 보이거나 이동자면 결측(공백)으로 넣는다 → 그 구간에 걸친 동작은 버려진다
      const step = tr.push(pose, frame.t, aspect);
      steps[sf.seatId] = step;

      // 가림 감시: 시험 중, 등록된 좌석만
      if (isReg && this.phase.examStartT !== null) {
        let m = this.monitors.get(sf.seatId);
        if (!m) this.monitors.set(sf.seatId, (m = new OcclusionMonitor(sf.seatId, this.c)));
        const sig = m.push(frame.t, sf.status === 'tracked', this.phase.examStartT, [this.cameraId]);
        if (sig) lost.push(sig);
      }

      for (const s of step?.segments ?? []) {
        if (segmentPhase(s.startT, this.phase) === 'drop') continue;
        segments.push({ ...s, seatId: sf.seatId, emittedAt: frame.t, n: ++this.n });
      }
    }
    return { t: frame.t, seatFrames, steps, segments, lost };
  }

  reset(): void {
    this.trackers.clear();
    this.monitors.clear();
    this.n = 0;
  }
}
