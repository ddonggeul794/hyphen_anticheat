import { describe, expect, it } from 'vitest';
import { config, mergeConfig } from './config';
import { autoSeats, matchSeats, rectFromPoints, registerSeats, seatOf, shoulderCenter, type Rect, type SeatArea } from './seats';
import type { Pose } from './types';

/** 어깨 중점 (cx, cy), 어깨너비 w인 사람 */
const person = (cx: number, w: number, vis = 1, cy = 0.5): Pose => ({
  landmarks: {
    11: { x: cx + w / 2, y: cy, z: 0, visibility: vis },
    12: { x: cx - w / 2, y: cy, z: 0, visibility: vis },
  },
});

const seats: SeatArea[] = [
  { id: 'S1', rect: { x: 0, y: 0.2, w: 0.5, h: 0.6 } },
  { id: 'S2', rect: { x: 0.5, y: 0.2, w: 0.5, h: 0.6 } },
];

describe('좌석 영역', () => {
  it('끄는 방향과 관계없이 사각형을 만들고 0~1로 자른다', () => {
    expect(rectFromPoints({ x: 0.8, y: 0.9 }, { x: 0.2, y: -0.1 })).toEqual({ x: 0.2, y: 0, w: 0.6000000000000001, h: 0.9 });
  });

  it('어깨 중점이 들어 있는 좌석, 통로 안이면 null', () => {
    expect(seatOf(person(0.25, 0.1), seats, [])).toBe('S1');
    expect(seatOf(person(0.75, 0.1), seats, [])).toBe('S2');
    expect(seatOf(person(0.25, 0.1, 1, 0.9), seats, [])).toBeNull();
    expect(seatOf(person(0.75, 0.1), seats, [{ x: 0.7, y: 0, w: 0.1, h: 1 }])).toBeNull();
    expect(seatOf(person(0.25, 0.1, 0.1), seats, [])).toBeNull(); // 어깨가 안 보임
  });

  it('가로세로 비율을 보정한 어깨 중점', () => {
    expect(shoulderCenter(person(0.5, 0.2), 2)!.center.x).toBeCloseTo(1);
  });
});

describe('matchSeats', () => {
  it('등록 전에는 좌석 안에서 어깨너비가 가장 큰 사람', () => {
    const f = matchSeats([person(0.2, 0.05), person(0.3, 0.12), person(0.7, 0.1)], seats, [], {}, 1);
    expect(f).toEqual([
      { seatId: 'S1', poseIndex: 1, status: 'tracked' },
      { seatId: 'S2', poseIndex: 2, status: 'tracked' },
    ]);
  });

  it('등록 후에는 등록 위치 근처 사람만 따라가고, 나중에 들어온 사람은 무시한다', () => {
    const anchors = registerSeats([person(0.25, 0.1)], seats, [], 1);
    expect(Object.keys(anchors)).toEqual(['S1']); // S2는 비어 있어 등록하지 않음
    // 더 크게 보이는 사람이 좌석 가장자리로 들어와도 등록한 학생을 계속 따라간다
    const f = matchSeats([person(0.45, 0.2), person(0.26, 0.1)], seats, [], anchors, 1);
    expect(f[0]).toEqual({ seatId: 'S1', poseIndex: 1, status: 'tracked' });
    // 미등록 좌석 S2는 그대로 미리보기 (등록 전 규칙)
    expect(f[1]!.status).toBe('missing');
  });

  it('등록 위치에서 멀리 있는 사람만 있으면 이동자', () => {
    const anchors = registerSeats([person(0.1, 0.1)], seats, [], 1);
    expect(matchSeats([person(0.4, 0.1)], seats, [], anchors, 1)[0]!.status).toBe('mover');
  });

  it('어깨가 크게 올라가면(일어섬) 이동자, 조금 움직인 것은 그대로 추적', () => {
    const anchors = registerSeats([person(0.25, 0.1, 1, 0.6)], seats, [], 1);
    // 어깨너비 0.1, standRise 0.6 → 0.06 넘게 올라가면 일어선 것
    expect(matchSeats([person(0.26, 0.1, 1, 0.56)], seats, [], anchors, 1)[0]!.status).toBe('tracked');
    expect(matchSeats([person(0.25, 0.1, 1, 0.64)], seats, [], anchors, 1)[0]!.status).toBe('tracked'); // 숙임
    expect(matchSeats([person(0.25, 0.1, 1, 0.53)], seats, [], anchors, 1)[0]!.status).toBe('mover');
  });

  it('한 사람은 한 좌석에만 들어간다', () => {
    const overlap: SeatArea[] = [seats[0]!, { id: 'S3', rect: { x: 0, y: 0, w: 1, h: 1 } }];
    const f = matchSeats([person(0.25, 0.1)], overlap, [], {}, 1);
    expect(f.map((x) => x.poseIndex)).toEqual([0, -1]);
  });
});

describe('mergeConfig', () => {
  it('있는 키만, 같은 종류만 받는다', () => {
    const { cfg, ignored } = mergeConfig(config, {
      similarity: 0.9,
      segment: { startSpeed: 2, nope: 1 },
      minRepeats: 'x',
      extra: true,
      seats: { maxOffset: 1.5 },
    });
    expect(cfg.similarity).toBe(0.9);
    expect(cfg.segment).toEqual({ ...config.segment, startSpeed: 2 });
    expect(cfg.minRepeats).toBe(config.minRepeats);
    expect(cfg.seats.maxOffset).toBe(1.5);
    expect(ignored.sort()).toEqual(['extra', 'minRepeats', 'segment.nope']);
  });

  it('객체가 아니면 전체를 무시한다', () => {
    expect(mergeConfig(config, 3).cfg).toBe(config);
  });
});

describe('측면 카메라: 먼 쪽 어깨가 가려짐', () => {
  it('어깨 보임이 seatVisibilityMin 이상이면 좌석은 찾는다 (동작 분석 기준 visibilityMin보다 낮음)', async () => {
    const { pose, REST } = await import('./testFrames');
    const p = pose(REST, 0, 0);
    const vis = (v: number): Pose => ({ ...p, landmarks: { ...p.landmarks, [rs]: { ...p.landmarks[rs]!, visibility: v } } });
    const rs = config.roles.rightShoulder;
    const half = vis(0.3);
    const gone = vis(0.05);
    const seats: SeatArea[] = [{ id: 'A', rect: { x: 0, y: 0, w: 1, h: 1 } }];
    expect(seatOf(half, seats, [], config)).toBe('A');
    expect(seatOf(gone, seats, [], config)).toBeNull();
  });
});

describe('좌석 자동 찾기', () => {
  it('사람마다 좌석을 만들고, 위 줄부터 왼쪽부터 번호를 매기고, 이웃과 겹치지 않는다', async () => {
    const { pose, REST } = await import('./testFrames');
    // REST를 옮겨 2×2로 앉힌다 (뒤 줄 = 위쪽)
    const at = (dx: number, dy: number) => pose(Object.fromEntries(Object.entries(REST).map(([k, p]) => [k, { x: p.x + dx, y: p.y + dy }])), 0, 0);
    const poses = [at(0.25, 0.25), at(-0.25, 0.25), at(0.25, -0.2), at(-0.25, -0.2)];
    const seats = autoSeats(poses, [], 4 / 3, config);
    expect(seats.map((s) => s.id)).toEqual(['seat-1', 'seat-2', 'seat-3', 'seat-4']);
    // 각 사람은 자기 좌석에 매칭된다: 위 줄 왼쪽이 seat-1
    expect(seatOf(poses[3]!, seats, [], config)).toBe('seat-1');
    expect(seatOf(poses[2]!, seats, [], config)).toBe('seat-2');
    expect(seatOf(poses[1]!, seats, [], config)).toBe('seat-3');
    expect(seatOf(poses[0]!, seats, [], config)).toBe('seat-4');
    const overlap = (a: Rect, b: Rect) => a.x < b.x + b.w - 1e-9 && b.x < a.x + a.w - 1e-9 && a.y < b.y + b.h - 1e-9 && b.y < a.y + a.h - 1e-9;
    for (const a of seats) for (const b of seats) if (a !== b) expect(overlap(a.rect, b.rect)).toBe(false);
  });

  it('통로 안의 사람은 좌석을 만들지 않는다', async () => {
    const { pose, REST } = await import('./testFrames');
    expect(autoSeats([pose(REST, 0, 0)], [{ x: 0, y: 0, w: 1, h: 1 }], 4 / 3, config)).toEqual([]);
  });
});
