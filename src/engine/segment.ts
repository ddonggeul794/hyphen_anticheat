// 동작 자르기: 묶음별 속도 신호에서 히스테리시스로 동작 구간을 자른다.
// - 속도 ≥ startSpeed → 시작
// - 속도 < endSpeed 가 endHoldFrames 프레임 이어지면 → 끝
// - 길이가 minSec~maxSec 밖이면 버린다. maxSec를 넘으면 속도가 내려갈 때까지 새로 시작하지 않는다.
// - 동작 중 결측(가림) 프레임이 끼면 그 동작은 버리고 이어 붙이지 않는다.

import { config, type Config } from './config';
import type { Group, Segment } from './types';

export type SegmentSample = { t: number; speed: number | null; features: number[] | null };

export type SegmenterState = 'idle' | 'active' | 'cooldown';

export class Segmenter {
  private state: SegmenterState = 'idle';
  private frames: { t: number; features: number[] }[] = [];
  private below = 0;

  constructor(
    readonly group: Group,
    private c: Config = config,
  ) {}

  setConfig(c: Config): void {
    this.c = c;
  }

  get current(): SegmenterState {
    return this.state;
  }

  /** 현재 자르는 중인 동작의 시작 시각 (없으면 null) */
  get activeSince(): number | null {
    return this.state === 'active' ? (this.frames[0]?.t ?? null) : null;
  }

  /** 샘플 하나를 넣는다. 동작이 끝나 길이 조건을 통과하면 Segment를 돌려준다. */
  push(s: SegmentSample): Segment | null {
    const { endHoldFrames, minSec, maxSec } = this.c.segment;
    // 머리는 따로 정한 시작·끝 속도를 쓴다 (고개 동작이 팔보다 느림)
    const { startSpeed, endSpeed } = this.group === 'head' ? this.c.segmentHead : this.c.segment;
    const missing = s.speed === null || s.features === null;

    if (this.state === 'cooldown') {
      if (!missing && s.speed! < endSpeed) this.state = 'idle';
      return null;
    }

    if (this.state === 'idle') {
      if (!missing && s.speed! >= startSpeed) {
        this.state = 'active';
        this.frames = [{ t: s.t, features: s.features! }];
        this.below = 0;
      }
      return null;
    }

    // active
    if (missing) {
      this.discard('cooldown');
      return null;
    }
    this.frames.push({ t: s.t, features: s.features! });
    this.below = s.speed! < endSpeed ? this.below + 1 : 0;

    if (this.frames[this.frames.length - 1]!.t - this.frames[0]!.t > maxSec * 1000) {
      this.discard('cooldown');
      return null;
    }

    if (this.below >= Math.max(1, endHoldFrames)) {
      // 끝 = 속도가 처음 내려간 프레임. 그 뒤 유지 확인용 프레임은 뺀다.
      const frames = this.frames.slice(0, this.frames.length - this.below + 1);
      this.discard('idle');
      const startT = frames[0]!.t;
      const endT = frames[frames.length - 1]!.t;
      const dur = (endT - startT) / 1000;
      if (dur < minSec || dur > maxSec) return null;
      return { group: this.group, startT, endT, frames };
    }
    return null;
  }

  reset(): void {
    this.discard('idle');
  }

  private discard(next: SegmenterState): void {
    this.state = next;
    this.frames = [];
    this.below = 0;
  }
}

/** 시계열 전체를 잘라 동작 목록을 돌려준다 (테스트·재생용). */
export function segmentSeries(group: Group, samples: SegmentSample[], c: Config = config): Segment[] {
  const seg = new Segmenter(group, c);
  const out: Segment[] = [];
  for (const s of samples) {
    const r = seg.push(s);
    if (r) out.push(r);
  }
  return out;
}
