import { describe, expect, it } from 'vitest';
import { config, type Config } from './config';
import { MotionTracker } from './motion';
import type { Point, Pose } from './types';

const c: Config = { ...config, smoothing: { type: 'savgol', window: 5, order: 2 } };

const pt = (x: number, y: number, visibility = 1): Point => ({ x, y, z: 0, visibility });

/** 오른손 높이 h (0 = 내림, 1 = 얼굴까지)인 사람 */
function person(h: number, hide = false): Pose {
  return {
    landmarks: {
      0: pt(0.5, 0.3), 7: pt(0.55, 0.3), 8: pt(0.45, 0.3),
      11: pt(0.6, 0.5), 12: pt(0.4, 0.5),
      13: pt(0.65, 0.7), 14: pt(0.35, 0.7 - 0.2 * h),
      15: pt(0.65, 0.9), 16: pt(0.35, 0.9 - 0.6 * h, hide ? 0 : 1),
      19: pt(0.65, 0.95), 20: pt(0.37, 0.95 - 0.65 * h),
    },
  };
}

/** 10fps로 손을 올렸다 내리는 동작 (1초) 사이사이 휴식 */
function run(tracker: MotionTracker, hs: number[], hideAt: number[] = []) {
  const segs = [];
  for (let i = 0; i < hs.length; i++) {
    const step = tracker.push(person(hs[i]!, hideAt.includes(i)), i * 100, 1);
    if (step) segs.push(...step.segments);
  }
  return segs;
}

const still = (n: number) => Array<number>(n).fill(0);
const gesture = [0.2, 0.5, 0.8, 1, 1, 1, 0.8, 0.5, 0.2, 0];

describe('MotionTracker', () => {
  it('가만히 있으면 동작이 없다', () => {
    expect(run(new MotionTracker(c), still(60))).toEqual([]);
  });

  it('손을 얼굴로 올렸다 내리면 오른팔 묶음에만 동작이 잘린다', () => {
    const segs = run(new MotionTracker(c), [...still(10), ...gesture, ...still(15)]);
    expect(segs).toHaveLength(1);
    expect(segs.every((s) => s.group === 'rightArm')).toBe(true);
    expect(segs[0]!.frames[0]!.features).toHaveLength(9);
  });

  it('동작 중 손목이 가려지면 그 동작은 버린다', () => {
    const hs = [...still(10), ...gesture, ...still(15)];
    expect(run(new MotionTracker(c), hs, [14, 15])).toEqual([]);
  });

  it('출력은 떨림 제거 창 절반만큼 늦다', () => {
    const t = new MotionTracker(c);
    expect(t.delayFrames).toBe(2);
    expect(t.push(person(0), 0, 1)).toBeNull();
  });
});
