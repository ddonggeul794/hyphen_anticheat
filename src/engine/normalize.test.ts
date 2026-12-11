import { describe, expect, it } from 'vitest';
import { config } from './config';
import { normalizePose, savgolCoeffs, savgolSmooth, StreamSmoother, validWindow } from './normalize';
import type { NormPose, Point, Pose } from './types';

const pt = (x: number, y: number, visibility = 1): Point => ({ x, y, z: 0, visibility });

function pose(overrides: Record<number, Point> = {}): Pose {
  const landmarks: Record<number, Point> = {
    0: pt(0.5, 0.3), 7: pt(0.55, 0.3), 8: pt(0.45, 0.3),
    11: pt(0.6, 0.5), 12: pt(0.4, 0.5),
    13: pt(0.65, 0.7), 14: pt(0.35, 0.7),
    15: pt(0.65, 0.9), 16: pt(0.35, 0.9),
    19: pt(0.65, 0.95), 20: pt(0.35, 0.95),
  };
  return { landmarks: { ...landmarks, ...overrides } };
}

describe('normalizePose', () => {
  it('어깨 중점이 원점, 어깨너비가 1', () => {
    const n = normalizePose(pose(), 0, 1)!;
    expect(n.points[11]!.x).toBeCloseTo(0.5);
    expect(n.points[12]!.x).toBeCloseTo(-0.5);
    expect(n.points[0]!.y).toBeCloseTo(-1); // 코는 어깨보다 어깨너비 1만큼 위
  });

  it('가로세로 비율을 보정한다', () => {
    // 16:9 화면에서 x 정규화 좌표 0.2 차이는 실제로 y 0.2 차이보다 길다
    const n = normalizePose(pose(), 0, 16 / 9)!;
    expect(n.points[0]!.y).toBeCloseTo(-0.2 / (0.2 * (16 / 9)));
  });

  it('위치와 크기가 달라도 결과가 같다', () => {
    const a = normalizePose(pose(), 0, 1)!;
    const moved: Pose = { landmarks: Object.fromEntries(Object.entries(pose().landmarks).map(([k, p]) => [k, pt(p.x * 0.5 + 0.1, p.y * 0.5 + 0.2)])) };
    const b = normalizePose(moved, 0, 1)!;
    expect(b.points[15]!.x).toBeCloseTo(a.points[15]!.x);
    expect(b.points[15]!.y).toBeCloseTo(a.points[15]!.y);
  });

  it('visibility 기준 미만 관절은 결측, 어깨가 결측이면 프레임 결측', () => {
    const n = normalizePose(pose({ 19: pt(0.6, 0.9, 0.2) }), 0, 1)!;
    expect(n.points[19]).toBeNull();
    expect(n.points[20]).not.toBeNull();
    expect(normalizePose(pose({ 11: pt(0.6, 0.5, 0.1) }), 0, 1)).toBeNull();
    expect(normalizePose(pose(), 0, 1, { ...config, visibilityMin: 1.1 })).toBeNull();
  });
});

describe('Savitzky-Golay', () => {
  it('창 5, 2차 계수는 알려진 값 [-3,12,17,12,-3]/35', () => {
    const c = savgolCoeffs(5, 2);
    [-3, 12, 17, 12, -3].forEach((v, i) => expect(c[i]).toBeCloseTo(v / 35));
  });

  it('계수 합은 1', () => {
    expect(savgolCoeffs(7, 2).reduce((a, b) => a + b)).toBeCloseTo(1);
  });

  it('창 길이 보정: 짝수는 홀수로, order 이하면 필터 없음', () => {
    expect(validWindow(6, 2)).toBe(7);
    expect(validWindow(1, 2)).toBe(1);
    expect(savgolCoeffs(1, 2)).toEqual([1]);
  });

  it('2차 다항식은 그대로 보존한다', () => {
    const xs = Array.from({ length: 20 }, (_, i) => 0.3 * i * i - 2 * i + 1);
    savgolSmooth(xs, 7, 2).forEach((v, i) => expect(v).toBeCloseTo(xs[i]!));
  });

  it('떨림(지그재그)을 줄인다', () => {
    const xs = Array.from({ length: 30 }, (_, i) => (i % 2 ? 0.1 : -0.1));
    const ys = savgolSmooth(xs, 7, 2);
    expect(Math.abs(ys[15]!)).toBeLessThan(0.05);
  });

  it('결측은 결측으로 남고, 창에 결측이 끼면 원래 값', () => {
    const ys = savgolSmooth([1, 2, 3, null, 5, 6, 7, 8, 9, 10, 11, 12], 5, 2);
    expect(ys[3]).toBeNull();
    expect(ys[4]).toBe(5);
    expect(ys[8]).toBeCloseTo(9);
  });
});

describe('StreamSmoother', () => {
  const np = (t: number, x: number): NormPose => ({ t, points: { 15: { x, y: 0 } } });

  it('창이 찰 때까지 null, 이후 가운데 프레임을 (창-1)/2 늦게 낸다', () => {
    const s = new StreamSmoother(5, 2, [15]);
    expect(s.delayFrames).toBe(2);
    for (let i = 0; i < 4; i++) expect(s.push(i, np(i, i))).toBeNull();
    const out = s.push(4, np(4, 4))!;
    expect(out.t).toBe(2);
    expect(out.pose!.points[15]!.x).toBeCloseTo(2);
  });

  it('프레임 결측은 결측으로 나온다', () => {
    const s = new StreamSmoother(3, 2, [15]);
    s.push(0, np(0, 0));
    s.push(1, null);
    const out = s.push(2, np(2, 2))!;
    expect(out.t).toBe(1);
    expect(out.pose).toBeNull();
  });
});
