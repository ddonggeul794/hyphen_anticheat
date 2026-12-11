// 반복 묶기: 같은 좌석·같은 묶음 안에서 코사인 유사도로 비슷한 동작끼리 온라인으로 묶는다.
// 간격이 불규칙해도 된다 (시간 간격은 보지 않고 모양만 본다).

import { config, type Config } from './config';
import type { Group, Segment } from './types';
import { vectorize } from './vectorize';

export function cosine(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length);
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < n; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return na > 0 && nb > 0 ? dot / Math.sqrt(na * nb) : 0;
}

export type RepeatCluster = {
  id: number;
  seatId: string;
  group: Group;
  centroid: number[];
  count: number;
  /** 들어온 동작들의 시작·끝 시각과 들어올 때의 유사도 (새 묶음을 만든 첫 동작은 1) */
  members: { startT: number; endT: number; similarity: number }[];
};

export type Assignment = { clusterId: number; similarity: number; isNew: boolean; count: number };

export class RepeatClusterer {
  private clusters: RepeatCluster[] = [];
  private nextId = 1;

  constructor(private c: Config = config) {}

  /** 동작 하나를 넣고 어느 반복 묶음에 들어갔는지 돌려준다. */
  add(seatId: string, seg: Segment): Assignment {
    const v = vectorize(seg, this.c);
    let best: RepeatCluster | null = null;
    let bestSim = -Infinity;
    for (const cl of this.clusters) {
      if (cl.seatId !== seatId || cl.group !== seg.group || cl.centroid.length !== v.length) continue;
      const s = cosine(v, cl.centroid);
      if (s > bestSim) {
        bestSim = s;
        best = cl;
      }
    }

    if (best && bestSim >= this.c.similarity) {
      // 중심 벡터 = 들어온 벡터들의 평균
      const n = best.count;
      best.centroid = best.centroid.map((x, i) => (x * n + v[i]!) / (n + 1));
      best.count = n + 1;
      best.members.push({ startT: seg.startT, endT: seg.endT, similarity: bestSim });
      return { clusterId: best.id, similarity: bestSim, isNew: false, count: best.count };
    }

    const cl: RepeatCluster = {
      id: this.nextId++,
      seatId,
      group: seg.group,
      centroid: v,
      count: 1,
      members: [{ startT: seg.startT, endT: seg.endT, similarity: 1 }],
    };
    this.clusters.push(cl);
    return { clusterId: cl.id, similarity: best ? bestSim : 0, isNew: true, count: 1 };
  }

  /** 반복 횟수가 기준(minRepeats) 이상인 묶음 = 후보 */
  candidates(): RepeatCluster[] {
    return this.clusters.filter((cl) => cl.count >= this.c.minRepeats);
  }

  all(): RepeatCluster[] {
    return this.clusters;
  }
}

/** 동작 목록 전체를 처음부터 묶는다 (기준값을 바꿔 다시 돌려 볼 때 사용). */
export function clusterSegments(
  items: { seatId: string; segment: Segment }[],
  c: Config = config,
): { clusters: RepeatCluster[]; assignments: Assignment[] } {
  const r = new RepeatClusterer(c);
  const assignments = items.map((it) => r.add(it.seatId, it.segment));
  return { clusters: r.all(), assignments };
}
