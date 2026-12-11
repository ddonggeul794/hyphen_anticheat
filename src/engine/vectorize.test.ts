import { describe, expect, it } from 'vitest';
import { config } from './config';
import { axisCenterNormalize, concatAxes, resample, vectorize, zNormalize } from './vectorize';
import type { Segment } from './types';

const frames = (pts: [number, number[]][]): Segment['frames'] => pts.map(([t, features]) => ({ t, features }));

describe('resample', () => {
  it('시작·끝을 포함해 L개로 고르게 나누고 선형 보간한다', () => {
    const r = resample(frames([[0, [0, 10]], [1000, [10, 0]]]), 5);
    expect(r.map((x) => x[0])).toEqual([0, 2.5, 5, 7.5, 10]);
    expect(r[4]![1]).toBe(0);
  });

  it('프레임 간격이 불규칙해도 시간 기준으로 보간한다', () => {
    const r = resample(frames([[0, [0]], [100, [1]], [1000, [10]]]), 3);
    expect(r[1]![0]).toBeCloseTo(5);
  });

  it('프레임이 하나면 그 값을 반복한다', () => {
    expect(resample(frames([[0, [3]]]), 3)).toEqual([[3], [3], [3]]);
  });
});

describe('concatAxes / 정규화', () => {
  it('축 순서로 이어 붙인다', () => {
    expect(concatAxes([[1, 10], [2, 20], [3, 30]])).toEqual([1, 2, 3, 10, 20, 30]);
  });

  it('z-정규화: 평균 0, 표준편차 1', () => {
    const z = zNormalize([1, 2, 3, 4, 5]);
    expect(z.reduce((a, b) => a + b)).toBeCloseTo(0);
    expect(Math.sqrt(z.reduce((a, b) => a + b * b, 0) / z.length)).toBeCloseTo(1);
    expect(zNormalize([2, 2, 2])).toEqual([0, 0, 0]);
  });

  it('축 중심화: 축마다 평균 0', () => {
    const v = axisCenterNormalize([1, 2, 3, 100, 101, 102], 3);
    expect(v[0]! + v[1]! + v[2]!).toBeCloseTo(0);
    expect(v[3]! + v[4]! + v[5]!).toBeCloseTo(0);
    expect(v[0]).toBeCloseTo(v[3]!); // 위치(100)는 사라지고 모양만 남음
  });

  it('벡터 길이 = L × 축 수, 속도 축은 설정에 따라 뺀다', () => {
    const f9 = Array.from({ length: 9 }, (_, i) => i);
    const seg: Segment = { group: 'rightArm', startT: 0, endT: 500, frames: frames([[0, f9], [500, f9.map((x) => x + 1)]]) };
    expect(vectorize(seg, { ...config, vectorUseSpeed: false })).toHaveLength(20 * 8);
    expect(vectorize(seg, { ...config, vectorUseSpeed: true })).toHaveLength(20 * 9);
    expect(vectorize({ ...seg, group: 'head', frames: frames([[0, [0, 1]], [500, [1, 2]]]) })).toHaveLength(20 * 2);
  });
});
