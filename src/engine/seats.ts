// 좌석 영역과 사람-좌석 매칭. (좌석 영역·등록 추적·이동자 처리는 단계 4)
// 지금은 한 사람을 이어서 따라가기 위한 최소 기능만 있다.

import { config, type Config } from './config';
import { isVisible } from './pose';
import type { Pose, Vec2 } from './types';

/** 양 어깨 중점과 어깨너비 (가로세로 비율 보정 좌표). 어깨가 안 보이면 null. */
export function shoulderCenter(pose: Pose, aspect: number, c: Config = config): { center: Vec2; width: number } | null {
  const ls = pose.landmarks[c.roles.leftShoulder];
  const rs = pose.landmarks[c.roles.rightShoulder];
  if (!isVisible(ls, c) || !isVisible(rs, c)) return null;
  return {
    center: { x: ((ls.x + rs.x) / 2) * aspect, y: (ls.y + rs.y) / 2 },
    width: Math.hypot((ls.x - rs.x) * aspect, ls.y - rs.y),
  };
}

/**
 * 따라갈 사람 하나를 고른다. ref(앞 프레임의 어깨 중점)가 있으면 가장 가까운 사람,
 * 없으면 어깨너비가 가장 큰(카메라에 가장 가까운) 사람. 고를 사람이 없으면 -1.
 */
export function pickNearestPose(poses: Pose[], ref: Vec2 | null, aspect: number, c: Config = config): number {
  let best = -1;
  let bestScore = Infinity;
  poses.forEach((p, i) => {
    const s = shoulderCenter(p, aspect, c);
    if (!s) return;
    const score = ref ? Math.hypot(s.center.x - ref.x, s.center.y - ref.y) : -s.width;
    if (score < bestScore) {
      bestScore = score;
      best = i;
    }
  });
  return best;
}
