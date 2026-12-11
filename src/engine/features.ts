// 묶음별 특징값과 속도. 입력은 정규화·떨림 제거가 끝난 좌표(단위 = 어깨너비)다.
// 묶음 안의 관절이 하나라도 결측이면 그 묶음의 특징값은 null(결측)이다.

import { config, type Config } from './config';
import type { Group, NormPose, Vec2 } from './types';

/** 묶음별 특징값 이름 (벡터의 축 순서). */
export const FEATURE_NAMES: Record<Group, readonly string[]> = {
  head: ['코 x', '코 y', '귀 중점 x', '귀 중점 y', '고개 좌우(두 귀 x 차)', '고개 상하(코-귀 y 차)'],
  leftArm: ['팔꿈치 x', '팔꿈치 y', '손목 x', '손목 y', '검지 x', '검지 y', '손-얼굴 거리', '손 높이', '손목 속도'],
  rightArm: ['팔꿈치 x', '팔꿈치 y', '손목 x', '손목 y', '검지 x', '검지 y', '손-얼굴 거리', '손 높이', '손목 속도'],
};

/** 속도 축의 위치 (config.vectorUseSpeed가 false면 벡터에서 뺀다) */
export const SPEED_AXES: Record<Group, readonly number[]> = { head: [], leftArm: [8], rightArm: [8] };

const dist = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.y - b.y);

/** 묶음의 움직임을 재는 관절 (어깨는 원점 기준이라 빼고, 묶음의 나머지 관절). */
export function motionJoints(group: Group, c: Config = config): number[] {
  const shoulders = new Set([c.roles.leftShoulder, c.roles.rightShoulder]);
  return c.landmarks[group].filter((i) => !shoulders.has(i));
}

function armRoles(group: 'leftArm' | 'rightArm', c: Config) {
  const r = c.roles;
  return group === 'leftArm'
    ? { shoulder: r.leftShoulder, elbow: r.leftElbow, wrist: r.leftWrist, index: r.leftIndex }
    : { shoulder: r.rightShoulder, elbow: r.rightElbow, wrist: r.rightWrist, index: r.rightIndex };
}

/**
 * 한 프레임의 묶음 특징값. prev는 바로 앞 프레임(손목 속도용)이며 없거나 결측이면 속도 0.
 * 시간 단위는 ms (NormPose.t), 속도 단위는 어깨너비/초.
 */
export function groupFeatures(group: Group, cur: NormPose, prev: NormPose | null, c: Config = config): number[] | null {
  const p = cur.points;
  const r = c.roles;
  if (group === 'head') {
    const nose = p[r.nose];
    const le = p[r.leftEar];
    const re = p[r.rightEar];
    if (!nose || !le || !re) return null;
    const mx = (le.x + re.x) / 2;
    const my = (le.y + re.y) / 2;
    return [nose.x, nose.y, mx, my, le.x - re.x, nose.y - my];
  }

  const a = armRoles(group, c);
  const shoulder = p[a.shoulder];
  const elbow = p[a.elbow];
  const wrist = p[a.wrist];
  const index = p[a.index];
  const nose = p[r.nose];
  if (!shoulder || !elbow || !wrist || !index || !nose) return null;

  let wristSpeed = 0;
  const pw = prev?.points[a.wrist];
  const dt = prev ? (cur.t - prev.t) / 1000 : 0;
  if (pw && dt > 0) wristSpeed = dist(wrist, pw) / dt;

  return [
    elbow.x, elbow.y,
    wrist.x, wrist.y,
    index.x, index.y,
    dist(index, nose), // 손-얼굴 거리
    shoulder.y - wrist.y, // 손 높이 (자기 쪽 어깨 기준, 위가 +)
    wristSpeed,
  ];
}

/**
 * 묶음 속도 = 묶음의 움직임 관절 중 가장 빠른 관절의 속도 (어깨너비/초).
 * 동작 자르기에 쓴다. 관절이 하나라도 결측이거나 앞 프레임이 없으면 null.
 */
export function groupSpeed(group: Group, cur: NormPose, prev: NormPose | null, c: Config = config): number | null {
  if (!prev) return null;
  const dt = (cur.t - prev.t) / 1000;
  if (!(dt > 0)) return null;
  let max = 0;
  for (const i of motionJoints(group, c)) {
    const a = cur.points[i];
    const b = prev.points[i];
    if (!a || !b) return null;
    max = Math.max(max, dist(a, b) / dt);
  }
  return max;
}
