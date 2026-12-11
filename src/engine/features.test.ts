import { describe, expect, it } from 'vitest';
import { FEATURE_NAMES, groupFeatures, groupSpeed, motionJoints } from './features';
import type { NormPose, Vec2 } from './types';

function np(t: number, over: Record<number, Vec2 | null> = {}): NormPose {
  return {
    t,
    points: {
      0: { x: 0, y: -1 }, 7: { x: 0.3, y: -1.1 }, 8: { x: -0.3, y: -1.1 },
      11: { x: 0.5, y: 0 }, 12: { x: -0.5, y: 0 },
      13: { x: 0.6, y: 0.8 }, 14: { x: -0.6, y: 0.8 },
      15: { x: 0.6, y: 1.5 }, 16: { x: -0.6, y: 1.5 },
      19: { x: 0.6, y: 1.7 }, 20: { x: -0.6, y: 1.7 },
      ...over,
    },
  };
}

describe('groupFeatures', () => {
  it('축 수가 이름 목록과 같다', () => {
    for (const g of ['head', 'leftArm', 'rightArm'] as const) {
      expect(groupFeatures(g, np(0), null)).toHaveLength(FEATURE_NAMES[g].length);
    }
  });

  it('머리: 귀 중점, 고개 좌우·상하', () => {
    const f = groupFeatures('head', np(0), null)!;
    expect(f[2]).toBeCloseTo(0);
    expect(f[3]).toBeCloseTo(-1.1);
    expect(f[4]).toBeCloseTo(0.6);
    expect(f[5]).toBeCloseTo(0.1);
  });

  it('팔: 손-얼굴 거리, 손 높이, 손목 속도', () => {
    // 오른손을 얼굴 옆으로 올림
    const cur = np(1000, { 16: { x: -0.3, y: -0.8 }, 20: { x: -0.2, y: -1 } });
    const f = groupFeatures('rightArm', cur, np(0))!;
    expect(f[6]).toBeCloseTo(0.2); // 검지-코 거리
    expect(f[7]).toBeCloseTo(0.8); // 어깨보다 0.8 위
    expect(f[8]).toBeCloseTo(Math.hypot(0.3, 2.3)); // 1초 동안 이동 거리
  });

  it('관절이 결측이면 null', () => {
    expect(groupFeatures('leftArm', np(0, { 19: null }), null)).toBeNull();
    expect(groupFeatures('head', np(0, { 7: null }), null)).toBeNull();
    expect(groupFeatures('rightArm', np(0, { 19: null }), null)).not.toBeNull();
  });
});

describe('groupSpeed', () => {
  it('움직임 관절에서 어깨는 뺀다', () => {
    expect(motionJoints('rightArm')).toEqual([14, 16, 20]);
    expect(motionJoints('head')).toEqual([0, 7, 8]);
  });

  it('가장 빠른 관절의 속도 (어깨너비/초)', () => {
    const s = groupSpeed('leftArm', np(500, { 19: { x: 0.6, y: 1.2 } }), np(0));
    expect(s).toBeCloseTo(1); // 0.5 이동 / 0.5초
  });

  it('가만히 있으면 0, 앞 프레임이 없거나 결측이면 null', () => {
    expect(groupSpeed('head', np(100), np(0))).toBe(0);
    expect(groupSpeed('head', np(100), null)).toBeNull();
    expect(groupSpeed('leftArm', np(100, { 15: null }), np(0))).toBeNull();
  });
});
