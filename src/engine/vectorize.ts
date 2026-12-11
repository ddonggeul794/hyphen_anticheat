// 벡터화: 잘린 동작을 고정 길이 L로 리샘플링하고, 축들을 한 줄로 이어 붙인 뒤 정규화한다.

import { config, type Config } from './config';
import { SPEED_AXES } from './features';
import type { Segment } from './types';

/**
 * 시간 기준 선형 보간으로 L개 프레임에 맞춘다. 시작과 끝 시각을 포함해 고르게 나눈다.
 * 결과는 L × D (D = 특징값 축 수).
 */
export function resample(frames: Segment['frames'], L: number): number[][] {
  if (frames.length === 0 || L < 1) return [];
  const D = frames[0]!.features.length;
  if (frames.length === 1 || L === 1) return Array.from({ length: L }, () => [...frames[0]!.features]);
  const t0 = frames[0]!.t;
  const t1 = frames[frames.length - 1]!.t;
  const out: number[][] = [];
  let j = 0;
  for (let k = 0; k < L; k++) {
    const t = t0 + ((t1 - t0) * k) / (L - 1);
    while (j < frames.length - 2 && frames[j + 1]!.t < t) j++;
    const a = frames[j]!;
    const b = frames[j + 1]!;
    const u = b.t > a.t ? Math.min(1, Math.max(0, (t - a.t) / (b.t - a.t))) : 0;
    out.push(Array.from({ length: D }, (_, d) => a.features[d]! + (b.features[d]! - a.features[d]!) * u));
  }
  return out;
}

/** 축 순서로 이어 붙인다: [축0의 L개, 축1의 L개, ...] */
export function concatAxes(rows: number[][]): number[] {
  if (rows.length === 0) return [];
  const D = rows[0]!.length;
  const out: number[] = [];
  for (let d = 0; d < D; d++) for (const r of rows) out.push(r[d]!);
  return out;
}

/** 평균 0, 표준편차 1. 값이 모두 같으면 0 벡터. */
export function zNormalize(v: number[]): number[] {
  const n = v.length;
  if (n === 0) return [];
  const mean = v.reduce((a, b) => a + b, 0) / n;
  const sd = Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / n);
  return sd > 1e-9 ? v.map((x) => (x - mean) / sd) : v.map(() => 0);
}

/** 축마다(L개씩) 평균을 뺀 뒤 전체 표준편차로 나눈다. 축 사이의 크기 비율은 유지된다. */
export function axisCenterNormalize(v: number[], L: number): number[] {
  const out = [...v];
  for (let s = 0; s + L <= v.length; s += L) {
    let m = 0;
    for (let i = s; i < s + L; i++) m += v[i]!;
    m /= L;
    for (let i = s; i < s + L; i++) out[i] = v[i]! - m;
  }
  const sd = Math.sqrt(out.reduce((a, b) => a + b * b, 0) / (out.length || 1));
  return sd > 1e-9 ? out.map((x) => x / sd) : out.map(() => 0);
}

/** 동작 하나를 벡터로 만든다. 길이 = L × 축 수 (vectorUseSpeed가 false면 속도 축 제외). */
export function vectorize(seg: Segment, c: Config = config): number[] {
  const L = c.resampleLength;
  let rows = resample(seg.frames, L);
  const drop = c.vectorUseSpeed ? [] : SPEED_AXES[seg.group];
  if (drop.length) rows = rows.map((r) => r.filter((_, d) => !drop.includes(d)));
  const v = concatAxes(rows);
  return c.vectorNorm === 'axisCenter' ? axisCenterNormalize(v, L) : zNormalize(v);
}
