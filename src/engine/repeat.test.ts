import { describe, expect, it } from 'vitest';
import { config, type Config } from './config';
import { clusterSegments, cosine, RepeatClusterer } from './repeat';
import type { Segment } from './types';

// 팔 묶음 특징값 9축을 흉내 낸 합성 동작. u = 0→1 진행도
// 기준 자세: 팔꿈치 (0.6, 0.8), 손목 (0.6, 1.5), 검지 (0.6, 1.7), 손-얼굴 2.7, 손 높이 -1.5
type Shape = (u: number) => { ex: number; ey: number; wx: number; wy: number; ix: number; iy: number };

const armFeatures = (p: ReturnType<Shape>, speed: number): number[] => [
  p.ex, p.ey, p.wx, p.wy, p.ix, p.iy,
  Math.hypot(p.ix - 0, p.iy - -1), // 코 (0, -1) 까지 거리
  0 - p.wy, // 손 높이 (어깨 y = 0)
  speed,
];

const bump = (u: number) => Math.sin(Math.PI * u); // 0 → 1 → 0

/** 안경다리 누르기: 손이 얼굴 옆(0.3, -0.9)까지 올라갔다 내려옴 */
const glasses: Shape = (u) => {
  const k = bump(u);
  return { ex: 0.6 - 0.1 * k, ey: 0.8 - 0.9 * k, wx: 0.6 - 0.3 * k, wy: 1.5 - 2.2 * k, ix: 0.6 - 0.3 * k, iy: 1.7 - 2.6 * k };
};

/** 필기: 손이 책상 위에서 좌우로 작게 두 번 움직임 */
const writing: Shape = (u) => {
  const k = Math.sin(4 * Math.PI * u) * 0.15;
  return { ex: 0.6 + 0.3 * k, ey: 0.8, wx: 0.6 + k, wy: 1.5 + 0.2 * Math.abs(k), ix: 0.6 + k, iy: 1.7 };
};

/** 옆으로 손 뻗기: 손이 책상 높이에서 옆(1.8, 1.3)으로 나갔다 돌아옴 */
const reach: Shape = (u) => {
  const k = bump(u);
  return { ex: 0.6 + 0.6 * k, ey: 0.8 + 0.1 * k, wx: 0.6 + 1.2 * k, wy: 1.5 - 0.2 * k, ix: 0.6 + 1.4 * k, iy: 1.7 - 0.3 * k };
};
// 참고: 안경 누르기와 머리 긁기처럼 "손이 위로 올라갔다 내려오는" 동작은 z-정규화 후 모양이 비슷해
// 유사도가 0.85 이상으로 나와 같은 묶음이 될 수 있다 (방법의 한계, 단계 5에서 실측으로 확인).

/** 모양 shape을 durMs 동안 fps로 찍은 동작. noise는 결정적 흔들림 크기 */
function make(shape: Shape, durMs: number, fps: number, startT = 0, noise = 0): Segment {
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

for (const mode of ['global', 'axisCenter'] as const) {
  const c: Config = { ...config, vectorNorm: mode };

  describe(`반복 묶기 (${mode})`, () => {
    it('같은 모양, 다른 속도·프레임 수 → 같은 묶음', () => {
      const r = new RepeatClusterer(c);
      const a = r.add('A', make(glasses, 800, 4));
      const b = r.add('A', make(glasses, 1600, 10, 5000));
      const d = r.add('A', make(glasses, 1200, 30, 9000, 0.03));
      expect(a.isNew).toBe(true);
      expect(b.isNew).toBe(false);
      expect(d.clusterId).toBe(a.clusterId);
      expect(d.count).toBe(3);
    });

    it('안경 누르기는 필기·옆으로 손 뻗기와 다른 묶음', () => {
      const r = new RepeatClusterer(c);
      const g = r.add('A', make(glasses, 1000, 10)).clusterId;
      expect(r.add('A', make(writing, 1000, 10)).clusterId).not.toBe(g);
      expect(r.add('A', make(reach, 1000, 10)).clusterId).not.toBe(g);
    });

    it('안경 누르기 5번이 필기 사이에 섞여도 한 묶음에서 5가 된다', () => {
      const items = [];
      let t = 0;
      for (let i = 0; i < 5; i++) {
        items.push({ seatId: 'A', segment: make(writing, 900 + 100 * i, 10, (t += 3000), 0.02) });
        items.push({ seatId: 'A', segment: make(glasses, 700 + 250 * i, 4 + 5 * i, (t += 3000), 0.03) });
      }
      const { clusters, assignments } = clusterSegments(items, c);
      const g = clusters.find((cl) => cl.id === assignments[1]!.clusterId)!;
      const w = clusters.find((cl) => cl.id === assignments[0]!.clusterId)!;
      expect(g.count).toBe(5);
      expect(w.id).not.toBe(g.id); // 필기는 따로 묶인다 (필기 자체의 반복은 단계 4 흔한 동작 제외에서 뺀다)
      expect(clusters.reduce((n, cl) => n + cl.count, 0)).toBe(10);
    });

    it('좌석이나 묶음이 다르면 같은 모양이어도 따로 묶는다', () => {
      const r = new RepeatClusterer(c);
      const a = r.add('A', make(glasses, 1000, 10));
      const b = r.add('B', make(glasses, 1000, 10));
      const h = r.add('A', { ...make(glasses, 1000, 10), group: 'leftArm' });
      expect(new Set([a.clusterId, b.clusterId, h.clusterId]).size).toBe(3);
    });
  });
}

describe('정규화 방식 비교', () => {
  it('axisCenter는 세 동작을 모두 나눈다', () => {
    const r = new RepeatClusterer({ ...config, vectorNorm: 'axisCenter' });
    const ids = [glasses, writing, reach].map((s) => r.add('A', make(s, 1000, 10)).clusterId);
    expect(new Set(ids).size).toBe(3);
  });

  it('global은 자세가 같은 필기와 옆으로 손 뻗기를 묶어 버린다 (기본값을 axisCenter로 둔 이유)', () => {
    const r = new RepeatClusterer({ ...config, vectorNorm: 'global' });
    const w = r.add('A', make(writing, 1000, 10));
    expect(r.add('A', make(reach, 1000, 10)).clusterId).toBe(w.clusterId);
  });
});

describe('cosine', () => {
  it('같은 방향 1, 반대 -1, 직교 0', () => {
    expect(cosine([1, 2], [2, 4])).toBeCloseTo(1);
    expect(cosine([1, 0], [-1, 0])).toBeCloseTo(-1);
    expect(cosine([1, 0], [0, 1])).toBeCloseTo(0);
    expect(cosine([0, 0], [1, 1])).toBe(0);
  });
});
