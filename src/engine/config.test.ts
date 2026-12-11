import { describe, expect, it } from 'vitest';
import { axisCount, config, landmarkIndices } from './config';

describe('config', () => {
  it('시작 관절은 11개, 축은 22개 (z 미사용)', () => {
    expect(landmarkIndices()).toEqual([0, 7, 8, 11, 12, 13, 14, 15, 16, 19, 20]);
    expect(axisCount()).toBe(22);
  });

  it('관절 목록과 z 사용 여부가 바뀌면 축 수도 따라 바뀐다', () => {
    const c = { ...config, useZ: true, landmarks: { ...config.landmarks, head: [0] } };
    expect(landmarkIndices(c)).toHaveLength(9);
    expect(axisCount(c)).toBe(27);
  });
});
