import { describe, expect, it } from 'vitest';
import { pickNearestPose, shoulderCenter } from './seats';
import type { Pose } from './types';

const person = (cx: number, w: number, vis = 1): Pose => ({
  landmarks: {
    11: { x: cx + w / 2, y: 0.5, z: 0, visibility: vis },
    12: { x: cx - w / 2, y: 0.5, z: 0, visibility: vis },
  },
});

describe('pickNearestPose', () => {
  it('기준점이 없으면 어깨너비가 가장 큰 사람', () => {
    expect(pickNearestPose([person(0.2, 0.1), person(0.7, 0.3)], null, 1)).toBe(1);
  });

  it('기준점이 있으면 가장 가까운 사람', () => {
    expect(pickNearestPose([person(0.2, 0.1), person(0.7, 0.3)], { x: 0.25, y: 0.5 }, 1)).toBe(0);
  });

  it('어깨가 안 보이는 사람은 고르지 않는다', () => {
    expect(pickNearestPose([person(0.5, 0.3, 0.1)], null, 1)).toBe(-1);
    expect(shoulderCenter(person(0.5, 0.2), 2)!.center.x).toBeCloseTo(1);
  });
});
