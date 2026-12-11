// 의심 신호 생성 (SPEC 3.9, 3.11).
// - repeat: 시험 중 반복 묶음이 제외 규칙에 걸리지 않고 minRepeats 이상이면 신호
// - camera_lost: 좌석 학생이 모든 카메라에서 occlusionAlertSec 이상 안 보이면 신호
// 가림은 경보가 아니라 공백이다: 가려진 프레임이 낀 동작은 동작 자르기에서 이미 버려져 반복 계산에 들어가지 않는다.

import { config, type Config } from './config';
import { evaluateExclusion, type BaselineVectors, type Exclusion } from './exclude';
import { clusterSegments, RepeatClusterer, type Assignment, type RepeatCluster } from './repeat';
import type { Segment, Signal } from './types';
import { vectorize } from './vectorize';

export type SeatSegment = { seatId: string; segment: Segment };

export type RepeatAnalysis = {
  clusters: RepeatCluster[];
  assignments: Assignment[];
  exclusions: Map<number, Exclusion>;
  signals: Signal[];
};

/**
 * 기준 수집 동작과 시험 중 동작으로 반복 묶음 → 제외 규칙 → 신호를 처음부터 계산한다 (순수 함수).
 * 같은 입력이면 같은 묶음 번호와 신호 id가 나온다.
 */
export function analyzeRepeats(
  input: { baseline: SeatSegment[]; exam: SeatSegment[]; seatIds: string[]; examStartT: number; cameraIds: string[] },
  c: Config = config,
): RepeatAnalysis {
  const { clusters, assignments } = clusterSegments(input.exam, c);
  const baseline: BaselineVectors = input.baseline.map((b) => ({
    seatId: b.seatId,
    group: b.segment.group,
    vector: vectorize(b.segment, c),
  }));
  const exclusions = new Map<number, Exclusion>();
  const signals: Signal[] = [];
  for (const cl of clusters) {
    const ex = evaluateExclusion(cl, { all: clusters, seatIds: input.seatIds, baseline }, c);
    exclusions.set(cl.id, ex);
    if (cl.count < c.minRepeats || ex.reason) continue;
    signals.push({
      id: `repeat-${cl.seatId}-${cl.group}-${cl.id}`,
      seatId: cl.seatId,
      type: 'repeat',
      group: cl.group,
      count: cl.count,
      firstAt: cl.members[0]!.startT - input.examStartT,
      lastAt: cl.members[cl.members.length - 1]!.endT - input.examStartT,
      centroid: cl.centroid,
      cameraIds: input.cameraIds,
    });
  }
  return { clusters, assignments, exclusions, signals };
}

/**
 * 좌석 하나의 가림 감시. 프레임마다 그 좌석 학생이 어느 카메라에서든 보였는지 넣는다.
 * 안 보이는 구간이 occlusionAlertSec 이상 이어지면 그 구간마다 camera_lost 신호를 한 번 낸다.
 */
export class OcclusionMonitor {
  private since: number | null = null;
  private alerted = false;
  private n = 0;

  constructor(
    readonly seatId: string,
    private c: Config = config,
  ) {}

  setConfig(c: Config): void {
    this.c = c;
  }

  /** 지금 가려진(안 보이는) 상태가 시작된 시각. 보이면 null. */
  get hiddenSince(): number | null {
    return this.since;
  }

  /** t는 절대 시각(ms), examStartT는 시험 시작 시각. 신호가 새로 나면 돌려준다. */
  push(t: number, seen: boolean, examStartT: number, cameraIds: string[]): Signal | null {
    if (seen) {
      this.since = null;
      this.alerted = false;
      return null;
    }
    if (this.since === null) this.since = t;
    if (this.alerted || t - this.since < this.c.occlusionAlertSec * 1000) return null;
    this.alerted = true;
    return {
      id: `camera_lost-${this.seatId}-${++this.n}`,
      seatId: this.seatId,
      type: 'camera_lost',
      firstAt: this.since - examStartT,
      lastAt: t - examStartT,
      cameraIds,
    };
  }

  reset(): void {
    this.since = null;
    this.alerted = false;
  }
}

/** 신호가 새로 나거나(first) 같은 신호에 반복이 더해진 순간. 평가용 */
export type SignalEvent = {
  t: number; // 그 동작이 잘려 나온 시각 (실제로 화면에 신호가 뜰 수 있는 가장 이른 시각)
  seatId: string;
  group: Signal['group'];
  signalId: string;
  count: number;
  first: boolean;
};

/**
 * 실시간 신호 엔진. 시험 중 동작을 나온 순서대로 하나씩 넣으면, 그때까지의 정보만으로
 * 신호가 새로 났거나(isNew) 기존 신호에 반복이 더해졌는지를 돌려준다. 이미 낸 신호는 거두지 않는다.
 * 신호 id 규칙은 analyzeRepeats와 같다.
 */
export class SignalEngine {
  private clusterer: RepeatClusterer;
  private baseline: BaselineVectors = [];
  private issued = new Map<string, Signal>();

  constructor(
    private seatIds: string[],
    private c: Config = config,
    private cameraIds: string[] = [],
  ) {
    this.clusterer = new RepeatClusterer(c);
  }

  setSeatIds(ids: string[]): void {
    this.seatIds = ids;
  }

  /** 기준 수집 동작을 정한다 (보통 시험 시작 때 한 번) */
  setBaseline(segs: SeatSegment[]): void {
    this.baseline = segs.map((b) => ({ seatId: b.seatId, group: b.segment.group, vector: vectorize(b.segment, this.c) }));
  }

  /** 시험 중 동작 하나. t = 동작이 잘려 나온 시각, examStartT = 시험 시작 시각 (같은 기준의 ms) */
  add(seatId: string, seg: Segment, t: number, examStartT: number): { signal: Signal; isNew: boolean } | null {
    const a = this.clusterer.add(seatId, seg);
    if (a.count < this.c.minRepeats) return null;
    const all = this.clusterer.all();
    const cl = all.find((x) => x.id === a.clusterId)!;
    if (evaluateExclusion(cl, { all, seatIds: this.seatIds, baseline: this.baseline }, this.c).reason) return null;
    const id = `repeat-${cl.seatId}-${cl.group}-${cl.id}`;
    const prev = this.issued.get(id);
    const signal: Signal = {
      id,
      seatId: cl.seatId,
      type: 'repeat',
      group: cl.group,
      count: cl.count,
      firstAt: prev?.firstAt ?? cl.members[0]!.startT - examStartT,
      lastAt: t - examStartT,
      centroid: [...cl.centroid],
      cameraIds: this.cameraIds,
    };
    this.issued.set(id, signal);
    return { signal, isNew: !prev };
  }
}

/**
 * 시험 중 동작을 나온 순서대로 하나씩 넣으며, 그때까지의 정보만으로 신호가 언제 났는지 기록한다 (평가용).
 * analyzeRepeats는 지금까지 전체를 보고 다시 계산하므로 나중에 다른 좌석이 같은 동작을 하면 신호가 사라질 수 있지만,
 * 실제 앱에서는 이미 뜬 신호이므로 평가는 이 시간순 결과로 한다.
 */
export function signalTimeline(
  input: { baseline: SeatSegment[]; exam: (SeatSegment & { t: number })[]; seatIds: string[] },
  c: Config = config,
): SignalEvent[] {
  const eng = new SignalEngine(input.seatIds, c);
  eng.setBaseline(input.baseline);
  const events: SignalEvent[] = [];
  for (const it of input.exam) {
    const r = eng.add(it.seatId, it.segment, it.t, 0);
    if (!r) continue;
    const s = r.signal;
    events.push({ t: it.t, seatId: s.seatId, group: s.group, signalId: s.id, count: s.count!, first: r.isNew });
  }
  return events;
}
