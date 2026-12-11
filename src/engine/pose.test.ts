import { describe, expect, it } from 'vitest';
import type { NormalizedLandmark } from '@mediapipe/tasks-vision';
import { config } from './config';
import { isVisible, skeletonEdges, toPoseFrame, visibleCount } from './pose';

const person = (vis: (i: number) => number): NormalizedLandmark[] =>
  Array.from({ length: 33 }, (_, i) => ({ x: i / 33, y: 0.5, z: 0, visibility: vis(i) }));

describe('toPoseFrame', () => {
  it('config의 관절 11개만 남긴다', () => {
    const f = toPoseFrame([person(() => 1), person(() => 1)], 100);
    expect(f.t).toBe(100);
    expect(f.poses).toHaveLength(2);
    expect(Object.keys(f.poses[0]!.landmarks).map(Number)).toEqual([0, 7, 8, 11, 12, 13, 14, 15, 16, 19, 20]);
    expect(f.poses[0]!.landmarks[15]!.x).toBeCloseTo(15 / 33);
  });

  it('사람이 없으면 빈 목록', () => {
    expect(toPoseFrame([], 0).poses).toEqual([]);
  });
});

describe('visibility', () => {
  it('기준 미만이면 보이지 않는 것으로 센다', () => {
    const f = toPoseFrame([person((i) => (i === 19 || i === 20 ? 0.2 : 0.9))], 0);
    const pose = f.poses[0]!;
    expect(isVisible(pose.landmarks[19])).toBe(false);
    expect(isVisible(pose.landmarks[15])).toBe(true);
    expect(isVisible(undefined)).toBe(false);
    expect(visibleCount(pose)).toBe(9);
  });

  it('기준값은 config에서 읽는다', () => {
    const pose = toPoseFrame([person(() => 0.6)], 0).poses[0]!;
    expect(visibleCount(pose, { ...config, visibilityMin: 0.7 })).toBe(0);
  });
});

describe('skeletonEdges', () => {
  it('관절 목록에 없는 관절이 낀 선은 뺀다', () => {
    expect(skeletonEdges()).toHaveLength(config.skeleton.length);
    const c = { ...config, landmarks: { ...config.landmarks, leftArm: [11, 13, 15] } };
    expect(skeletonEdges(c).some(([a, b]) => a === 19 || b === 19)).toBe(false);
  });
});
