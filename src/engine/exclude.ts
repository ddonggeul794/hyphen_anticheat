// 제외 규칙 (SPEC 3.8): 반복 묶음 가운데 의심 신호에서 뺄 것을 고른다.
// 1) 시험 전 버릇: 기준 수집 때 한 동작과 비슷하면 제외 (config.baselineEnabled일 때만)
// 2) 흔한 동작: 다른 좌석의 일정 비율 이상에 같은 묶음이 있으면 제외 (필기, 시험지 넘기기 등)
// 3) 규칙적 떨림: 짧은 간격으로 아주 규칙적으로 되풀이되면 제외 (다리 떨기, 펜 돌리기)
// 제외는 신호를 내지 않는다는 뜻일 뿐이며, 판정은 감독관이 한다.

import { config, type Config } from './config';
import { cosine, type RepeatCluster } from './repeat';
import type { Group } from './types';

export type ExclusionReason = 'habit' | 'common' | 'tremor';

export type Exclusion = {
  reason: ExclusionReason | null;
  /** 기준 수집 동작과의 가장 높은 유사도 (기준 동작이 없으면 null) */
  habitSimilarity: number | null;
  /** 같은 묶음이 있는 다른 좌석 수 / 다른 좌석 수 (다른 좌석이 없으면 null) */
  commonRatio: number | null;
  /** 동작 시작 간격의 변동계수와 평균 간격(초) (간격이 2개 미만이면 null) */
  intervalCV: number | null;
  meanIntervalSec: number | null;
};

/** 기준 수집 동작 벡터. 좌석·부위별 (vectorize 결과) */
export type BaselineVectors = { seatId: string; group: Group; vector: number[] }[];

/** 기준 수집 동작들과의 가장 높은 유사도. 같은 좌석·부위·길이만 비교한다. */
export function habitScore(cl: RepeatCluster, baseline: BaselineVectors): number | null {
  let best: number | null = null;
  for (const b of baseline) {
    if (b.seatId !== cl.seatId || b.group !== cl.group || b.vector.length !== cl.centroid.length) continue;
    const s = cosine(cl.centroid, b.vector);
    if (best === null || s > best) best = s;
  }
  return best;
}

/**
 * 같은 묶음이 있는 다른 좌석의 비율. 분모는 이 좌석을 뺀 좌석 수 (seatIds에서).
 * 다른 좌석의 묶음은 부위가 같고, 횟수가 commonMinRepeats 이상이며, 중심 벡터 유사도가 similarity 이상이어야 센다.
 */
export function commonScore(cl: RepeatCluster, all: RepeatCluster[], seatIds: string[], c: Config = config): number | null {
  const others = seatIds.filter((s) => s !== cl.seatId);
  if (others.length === 0) return null;
  const hit = new Set<string>();
  for (const o of all) {
    if (o.seatId === cl.seatId || !others.includes(o.seatId) || o.group !== cl.group) continue;
    if (o.count < c.commonMinRepeats || o.centroid.length !== cl.centroid.length) continue;
    if (cosine(o.centroid, cl.centroid) >= c.similarity) hit.add(o.seatId);
  }
  return hit.size / others.length;
}

/** 동작 시작 시각 간격의 변동계수와 평균 간격(초). 간격이 2개 미만이면 null. */
export function intervalStats(startTimes: number[]): { cv: number; meanSec: number } | null {
  const ts = [...startTimes].sort((a, b) => a - b);
  const d = ts.slice(1).map((t, i) => t - ts[i]!);
  if (d.length < 2) return null;
  const mean = d.reduce((a, b) => a + b, 0) / d.length;
  if (mean <= 0) return null;
  const sd = Math.sqrt(d.reduce((a, b) => a + (b - mean) ** 2, 0) / d.length);
  return { cv: sd / mean, meanSec: mean / 1000 };
}

/** 묶음 하나에 제외 규칙을 적용한다. 여러 규칙에 걸리면 버릇 → 흔한 동작 → 떨림 순으로 하나만 적는다. */
export function evaluateExclusion(
  cl: RepeatCluster,
  ctx: { all: RepeatCluster[]; seatIds: string[]; baseline: BaselineVectors },
  c: Config = config,
): Exclusion {
  const habit = habitScore(cl, ctx.baseline);
  const common = commonScore(cl, ctx.all, ctx.seatIds, c);
  const iv = intervalStats(cl.members.map((m) => m.startT));
  let reason: ExclusionReason | null = null;
  if (c.baselineEnabled && habit !== null && habit >= c.habitSimilarity) reason = 'habit';
  else if (common !== null && common >= c.commonRatio) reason = 'common';
  else if (iv && iv.cv < c.tremorCV && iv.meanSec <= c.tremorMaxPeriodSec) reason = 'tremor';
  return {
    reason,
    habitSimilarity: habit,
    commonRatio: common,
    intervalCV: iv?.cv ?? null,
    meanIntervalSec: iv?.meanSec ?? null,
  };
}
