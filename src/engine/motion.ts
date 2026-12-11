// 한 사람(좌석)의 프레임 흐름: 정규화 → 떨림 제거 → 묶음별 특징값·속도 → 동작 자르기.
// 영상은 받지 않고 좌표(Pose)만 받는다.

import { config, GROUPS, type Config } from './config';
import { groupFeatures, groupSpeed } from './features';
import { normalizePose, StreamSmoother } from './normalize';
import { Segmenter, type SegmenterState } from './segment';
import type { Group, NormPose, Pose, Segment } from './types';

export type GroupStep = { speed: number | null; features: number[] | null; state: SegmenterState };
export type MotionStep = { t: number; groups: Record<Group, GroupStep>; segments: Segment[] };

export class MotionTracker {
  private smoother: StreamSmoother;
  private segmenters: Record<Group, Segmenter>;
  private prev: NormPose | null = null;

  constructor(private c: Config = config) {
    this.smoother = new StreamSmoother(c.smoothing.window, c.smoothing.order);
    this.segmenters = Object.fromEntries(GROUPS.map((g) => [g, new Segmenter(g, c)])) as Record<Group, Segmenter>;
  }

  /** 떨림 제거 때문에 출력이 늦어지는 프레임 수 */
  get delayFrames(): number {
    return this.smoother.delayFrames;
  }

  setConfig(c: Config): void {
    const sm = this.c.smoothing;
    this.c = c;
    if (sm.window !== c.smoothing.window || sm.order !== c.smoothing.order) {
      this.smoother = new StreamSmoother(c.smoothing.window, c.smoothing.order);
      this.prev = null;
      GROUPS.forEach((g) => this.segmenters[g].reset());
    }
    GROUPS.forEach((g) => this.segmenters[g].setConfig(c));
  }

  /**
   * 프레임 하나를 넣는다. pose가 null이면 그 사람이 안 보이는 프레임(결측).
   * 떨림 제거 창이 찬 뒤부터 (delayFrames 프레임 전의) 결과를 돌려준다.
   */
  push(pose: Pose | null, t: number, aspect: number): MotionStep | null {
    const norm = pose ? normalizePose(pose, t, aspect, this.c) : null;
    const out = this.smoother.push(t, norm);
    if (!out) return null;
    const cur = out.pose;
    const segments: Segment[] = [];
    const groups = {} as Record<Group, GroupStep>;
    for (const g of GROUPS) {
      const features = cur ? groupFeatures(g, cur, this.prev, this.c) : null;
      const speed = cur ? groupSpeed(g, cur, this.prev, this.c) : null;
      const seg = this.segmenters[g].push({ t: out.t, speed, features });
      if (seg) segments.push(seg);
      groups[g] = { speed, features, state: this.segmenters[g].current };
    }
    this.prev = cur;
    return { t: out.t, groups, segments };
  }

  reset(): void {
    this.smoother.reset();
    this.prev = null;
    GROUPS.forEach((g) => this.segmenters[g].reset());
  }
}
