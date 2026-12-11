// 테스트 전용: 팔 묶음 특징값을 흉내 낸 합성 동작 (repeat·exclude·signals 테스트가 같이 쓴다).

import type { Segment } from './types';

// 팔 묶음 특징값 9축을 흉내 낸 합성 동작. u = 0→1 진행도
// 기준 자세: 팔꿈치 (0.6, 0.8), 손목 (0.6, 1.5), 검지 (0.6, 1.7), 손-얼굴 2.7, 손 높이 -1.5
export type Shape = (u: number) => { ex: number; ey: number; wx: number; wy: number; ix: number; iy: number };

const armFeatures = (p: ReturnType<Shape>, speed: number): number[] => [
  p.ex, p.ey, p.wx, p.wy, p.ix, p.iy,
  Math.hypot(p.ix - 0, p.iy - -1), // 코 (0, -1) 까지 거리
  0 - p.wy, // 손 높이 (어깨 y = 0)
  speed,
];

const bump = (u: number) => Math.sin(Math.PI * u); // 0 → 1 → 0

/** 안경다리 누르기: 손이 얼굴 옆(0.3, -0.9)까지 올라갔다 내려옴 */
export const glasses: Shape = (u) => {
  const k = bump(u);
  return { ex: 0.6 - 0.1 * k, ey: 0.8 - 0.9 * k, wx: 0.6 - 0.3 * k, wy: 1.5 - 2.2 * k, ix: 0.6 - 0.3 * k, iy: 1.7 - 2.6 * k };
};

/** 필기: 손이 책상 위에서 좌우로 작게 두 번 움직임 */
export const writing: Shape = (u) => {
  const k = Math.sin(4 * Math.PI * u) * 0.15;
  return { ex: 0.6 + 0.3 * k, ey: 0.8, wx: 0.6 + k, wy: 1.5 + 0.2 * Math.abs(k), ix: 0.6 + k, iy: 1.7 };
};

/** 옆으로 손 뻗기: 손이 책상 높이에서 옆(1.8, 1.3)으로 나갔다 돌아옴 */
export const reach: Shape = (u) => {
  const k = bump(u);
  return { ex: 0.6 + 0.6 * k, ey: 0.8 + 0.1 * k, wx: 0.6 + 1.2 * k, wy: 1.5 - 0.2 * k, ix: 0.6 + 1.4 * k, iy: 1.7 - 0.3 * k };
};
// 참고: 안경 누르기와 머리 긁기처럼 "손이 위로 올라갔다 내려오는" 동작은 z-정규화 후 모양이 비슷해
// 유사도가 0.85 이상으로 나와 같은 묶음이 될 수 있다 (방법의 한계, 단계 5에서 실측으로 확인).

/** 모양 shape을 durMs 동안 fps로 찍은 동작. noise는 결정적 흔들림 크기 */
export function make(shape: Shape, durMs: number, fps: number, startT = 0, noise = 0): Segment {
  const n = Math.max(2, Math.round((durMs / 1000) * fps) + 1);
  const frames = Array.from({ length: n }, (_, i) => {
    const u = i / (n - 1);
    const p = shape(u);
    const q = shape(Math.min(1, u + 0.01));
    const speed = Math.hypot(q.wx - p.wx, q.wy - p.wy) / (0.01 * durMs / 1000);
    const f = armFeatures(p, speed).map((x, d) => x + noise * Math.sin(17 * i + 5 * d));
    return { t: startT + (durMs * i) / (n - 1), features: f };
  });
  return { group: 'rightArm', startT, endT: startT + durMs, frames };
}

