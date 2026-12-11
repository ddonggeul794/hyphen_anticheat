// 의심 신호 생성 (SPEC 3.9, 3.11).
// - repeat: 시험 중 반복 묶음이 제외 규칙에 걸리지 않고 minRepeats 이상이면 신호
// - camera_lost: 좌석 학생이 모든 카메라에서 occlusionAlertSec 이상 안 보이면 신호
// 가림은 경보가 아니라 공백이다: 가려진 프레임이 낀 동작은 동작 자르기에서 이미 버려져 반복 계산에 들어가지 않는다.

import { config, type Config } from './config';
import { evaluateExclusion, type BaselineVectors, type Exclusion } from './exclude';
import { clusterSegments, type Assignment, type RepeatCluster } from './repeat';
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
