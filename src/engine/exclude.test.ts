import { describe, expect, it } from 'vitest';
import { config } from './config';
import { commonScore, evaluateExclusion, habitScore, intervalStats } from './exclude';
import type { RepeatCluster } from './repeat';

const cl = (id: number, seatId: string, centroid: number[], count = 5, starts: number[] = []): RepeatCluster => ({
  id,
  seatId,
  group: 'rightArm',
  centroid,
  count,
  members: (starts.length ? starts : Array.from({ length: count }, (_, i) => i * 3000)).map((t) => ({ startT: t, endT: t + 500, similarity: 1 })),
});

describe('intervalStats', () => {
  it('간격이 같으면 CV 0', () => {
    expect(intervalStats([0, 1000, 2000, 3000])).toEqual({ cv: 0, meanSec: 1 });
  });
  it('간격이 2개 미만이면 null', () => {
    expect(intervalStats([0, 1000])).toBeNull();
  });
  it('정렬하지 않은 입력도 처리한다', () => {
    expect(intervalStats([2000, 0, 1000])!.cv).toBe(0);
  });
});

describe('habitScore', () => {
  it('같은 좌석·부위의 기준 동작과만 비교한다', () => {
    const c = cl(1, 'A', [1, 0, 0]);
    expect(habitScore(c, [])).toBeNull();
    expect(habitScore(c, [{ seatId: 'B', group: 'rightArm', vector: [1, 0, 0] }])).toBeNull();
    expect(habitScore(c, [{ seatId: 'A', group: 'leftArm', vector: [1, 0, 0] }])).toBeNull();
    expect(habitScore(c, [
      { seatId: 'A', group: 'rightArm', vector: [0, 1, 0] },
      { seatId: 'A', group: 'rightArm', vector: [1, 0.1, 0] },
    ])).toBeGreaterThan(0.99);
  });
});

describe('commonScore', () => {
  const a = cl(1, 'A', [1, 0, 0]);
  it('다른 좌석이 없으면 null', () => {
    expect(commonScore(a, [a], ['A'])).toBeNull();
  });
  it('비슷한 묶음이 있는 다른 좌석 비율', () => {
    const all = [a, cl(2, 'B', [1, 0.05, 0]), cl(3, 'C', [0, 1, 0]), cl(4, 'D', [1, 0, 0], 1)];
    // B만 센다: C는 모양이 다르고, D는 횟수가 commonMinRepeats 미만
    expect(commonScore(a, all, ['A', 'B', 'C', 'D', 'E'])).toBeCloseTo(1 / 4);
  });
});

describe('evaluateExclusion', () => {
  it('규칙에 하나도 안 걸리면 reason null', () => {
    const a = cl(1, 'A', [1, 0, 0], 5, [0, 3000, 7000, 9000, 15000]);
    expect(evaluateExclusion(a, { all: [a], seatIds: ['A'], baseline: [] }, config).reason).toBeNull();
  });
  it('버릇이 흔한 동작보다 먼저 적힌다', () => {
    const a = cl(1, 'A', [1, 0, 0]);
    const b = cl(2, 'B', [1, 0, 0]);
    const ctx = { all: [a, b], seatIds: ['A', 'B'], baseline: [{ seatId: 'A', group: 'rightArm' as const, vector: [1, 0, 0] }] };
    const ex = evaluateExclusion(a, ctx, { ...config, baselineEnabled: true });
    expect(ex.reason).toBe('habit');
    expect(ex.commonRatio).toBe(1);
    // 기준 수집을 끄면 버릇은 보지 않고 흔한 동작으로 제외
    expect(evaluateExclusion(a, ctx, config).reason).toBe('common');
  });
  it('규칙적이어도 간격이 길면 떨림이 아니다', () => {
    const a = cl(1, 'A', [1, 0, 0], 5, [0, 500, 1000, 1500, 2000]);
    expect(evaluateExclusion(a, { all: [a], seatIds: ['A'], baseline: [] }).reason).toBe('tremor');
    const slow = cl(1, 'A', [1, 0, 0], 5, [0, 5000, 10000, 15000, 20000]);
    expect(evaluateExclusion(slow, { all: [slow], seatIds: ['A'], baseline: [] }).reason).toBeNull();
  });
});
