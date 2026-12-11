import { describe, expect, it } from 'vitest';
import { config, type Config } from './config';
import { clusterSegments, cosine, RepeatClusterer } from './repeat';
import { glasses, make, reach, writing } from './testShapes';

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
