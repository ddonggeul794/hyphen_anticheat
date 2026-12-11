import { describe, expect, it } from 'vitest';
import { config, type Config } from './config';
import { segmentSeries, type SegmentSample } from './segment';

// 기준: 시작 1.0, 끝 0.4, 끝 유지 3프레임, 0.3~4초. 샘플 간격 100ms (10fps)
const c: Config = { ...config, segment: { startSpeed: 1.0, endSpeed: 0.4, endHoldFrames: 3, minSec: 0.3, maxSec: 4 } };

const series = (speeds: (number | null)[], dt = 100): SegmentSample[] =>
  speeds.map((s, i) => ({ t: i * dt, speed: s, features: s === null ? null : [s] }));

const rest = (n: number) => Array<number>(n).fill(0.1);

describe('segmentSeries', () => {
  it('가만히 있으면 자르지 않는다', () => {
    expect(segmentSeries('rightArm', series(rest(100)), c)).toEqual([]);
  });

  it('속도가 올랐다 내려오면 동작 하나', () => {
    const speeds = [...rest(5), 1.2, 2, 2.5, 1.5, 0.8, 0.3, 0.2, 0.1, ...rest(5)];
    const segs = segmentSeries('rightArm', series(speeds), c);
    expect(segs).toHaveLength(1);
    expect(segs[0]!.group).toBe('rightArm');
    expect(segs[0]!.startT).toBe(500); // 1.2가 처음 넘은 프레임
    expect(segs[0]!.endT).toBe(1000); // 0.3, 처음 끝 기준 아래로 내려간 프레임
    expect(segs[0]!.frames).toHaveLength(6);
  });

  it('시작과 끝 기준 사이에서 오르내리면 하나로 이어진다 (히스테리시스)', () => {
    const speeds = [...rest(3), 1.5, 0.6, 1.1, 0.5, 1.2, 0.7, 0.2, 0.2, 0.2, ...rest(3)];
    expect(segmentSeries('head', series(speeds), c)).toHaveLength(1);
  });

  it('끝 기준 아래가 유지 프레임보다 짧으면 끝나지 않는다', () => {
    const speeds = [...rest(3), 1.5, 2, 0.2, 0.2, 1.5, 2, 1.5, 0.2, 0.2, 0.2, ...rest(3)];
    const segs = segmentSeries('head', series(speeds), c);
    expect(segs).toHaveLength(1);
    expect(segs[0]!.endT - segs[0]!.startT).toBe(700);
  });

  it('너무 짧은 동작은 버린다', () => {
    const speeds = [...rest(3), 1.5, 0.2, 0.2, 0.2, ...rest(3)]; // 0.1초
    expect(segmentSeries('leftArm', series(speeds), c)).toEqual([]);
  });

  it('너무 긴 동작은 버리고, 속도가 내려갈 때까지 새로 시작하지 않는다', () => {
    const speeds = [...rest(3), ...Array<number>(50).fill(1.5), 0.2, 0.2, 0.2, ...rest(3)];
    expect(segmentSeries('leftArm', series(speeds), c)).toEqual([]);
  });

  it('동작 중 결측이 끼면 버리고 이어 붙이지 않는다', () => {
    const speeds = [...rest(3), 1.5, 2, null, 2, 1.5, 0.2, 0.2, 0.2, ...rest(3)];
    expect(segmentSeries('rightArm', series(speeds), c)).toEqual([]);
  });

  it('동작을 여러 번 하면 여러 개로 자른다', () => {
    const once = [1.5, 2, 1.5, 0.8, 0.2, 0.2, 0.2, ...rest(5)];
    expect(segmentSeries('rightArm', series([...rest(3), ...once, ...once, ...once]), c)).toHaveLength(3);
  });

  it('FPS가 낮아도 시간 기준 길이로 판단한다 (4fps)', () => {
    const speeds = [...rest(3), 1.5, 2, 0.2, 0.2, 0.2, ...rest(3)]; // 250ms 간격 → 0.5초 동작
    const segs = segmentSeries('rightArm', series(speeds, 250), c);
    expect(segs).toHaveLength(1);
    expect(segs[0]!.endT - segs[0]!.startT).toBe(500);
  });
});
