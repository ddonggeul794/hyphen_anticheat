// 테스트 전용: 관절 11개짜리 합성 프레임 (실제 카메라 좌표가 아니다).
// 한 사람이 앉아 있고 오른손을 얼굴 쪽으로 올렸다 내리는 동작을 만든다.

import type { Point, Pose, PoseFrame } from './types';

type XY = { x: number; y: number };

/** 쉬는 자세 (영상 좌표, 어깨너비 0.2) */
export const REST: Record<number, XY> = {
  0: { x: 0.5, y: 0.35 }, // 코
  7: { x: 0.45, y: 0.36 }, // 왼쪽 귀
  8: { x: 0.55, y: 0.36 }, // 오른쪽 귀
  11: { x: 0.4, y: 0.5 }, 12: { x: 0.6, y: 0.5 }, // 어깨
  13: { x: 0.38, y: 0.65 }, 14: { x: 0.62, y: 0.65 }, // 팔꿈치
  15: { x: 0.4, y: 0.78 }, 16: { x: 0.6, y: 0.78 }, // 손목
  19: { x: 0.4, y: 0.82 }, 20: { x: 0.6, y: 0.82 }, // 검지
};

/** 오른손이 올라가는 목표 (손목, 검지, 팔꿈치) */
export const TARGETS = {
  glasses: { 16: { x: 0.57, y: 0.4 }, 20: { x: 0.56, y: 0.36 }, 14: { x: 0.66, y: 0.55 } },
  scratch: { 16: { x: 0.55, y: 0.22 }, 20: { x: 0.52, y: 0.17 }, 14: { x: 0.7, y: 0.4 } },
} as const;

export type Action = keyof typeof TARGETS;

/** 결정적 흔들림 (같은 입력이면 같은 값) */
const wobble = (i: number, k: number, amp: number) => amp * Math.sin(12.9898 * i + 78.233 * k) * Math.cos(3.7 * i + k);

export function pose(points: Record<number, XY>, i: number, noise: number, dx = 0): Pose {
  const landmarks: Record<number, Point> = {};
  for (const [k, p] of Object.entries(points)) {
    const n = Number(k);
    landmarks[n] = { x: p.x + dx + wobble(i, n, noise), y: p.y + wobble(i, n + 50, noise), z: 0, visibility: 0.99 };
  }
  return { landmarks };
}

/**
 * 합성 녹화 프레임. script = [시작 초, 동작] 목록. 동작 하나는 upSec 동안 올리고 holdSec 머문 뒤 upSec 동안 내린다.
 * dx만큼 옆으로 옮긴 사람을 하나 더 넣으려면 people에 [dx, script]를 더 준다.
 */
export function synthFrames(opts: {
  durSec: number;
  fps: number;
  people: { dx: number; script: [number, Action][] }[];
  upSec?: number;
  holdSec?: number;
  noise?: number;
}): PoseFrame[] {
  const { durSec, fps, upSec = 0.7, holdSec = 0.3, noise = 0.0015 } = opts;
  const frames: PoseFrame[] = [];
  for (let i = 0; i <= durSec * fps; i++) {
    const t = (i / fps) * 1000;
    const s = t / 1000;
    const poses = opts.people.map(({ dx, script }) => {
      const pts: Record<number, XY> = { ...REST };
      for (const [at, action] of script) {
        const u = s - at;
        const total = 2 * upSec + holdSec;
        if (u < 0 || u > total) continue;
        // 0 → 1 → 0, 부드럽게
        const k = u < upSec ? u / upSec : u < upSec + holdSec ? 1 : (total - u) / upSec;
        const e = (1 - Math.cos(Math.PI * k)) / 2;
        for (const [j, tgt] of Object.entries(TARGETS[action])) {
          const r = REST[Number(j)]!;
          pts[Number(j)] = { x: r.x + (tgt.x - r.x) * e, y: r.y + (tgt.y - r.y) * e };
        }
      }
      return pose(pts, i, noise, dx);
    });
    frames.push({ t, poses });
  }
  return frames;
}

/** start초부터 gap초 간격으로 n번 (간격을 조금씩 흔든다) */
export function times(start: number, n: number, gap: number, action: Action): [number, Action][] {
  return Array.from({ length: n }, (_, i) => [start + i * gap + 0.6 * Math.sin(2.3 * i), action] as [number, Action]);
}
