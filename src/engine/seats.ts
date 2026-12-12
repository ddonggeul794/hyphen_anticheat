// 좌석 영역과 사람-좌석 매칭 (SPEC 3.10).
// - 좌석 영역과 통로(제외 영역)는 영상 좌표(0~1) 사각형이다. 픽셀 변환은 UI에서만 한다.
// - 사람-좌석 매칭: 양 어깨 중점이 좌석 영역 안에 있으면 그 좌석.
// - 등록(승인) 때 좌석마다 그 자리 사람의 어깨 위치를 기억하고, 이후에는 그 위치 근처에 있는 사람만 학생으로 본다.
//   나중에 들어온 사람, 일어선 사람(어깨 높이 급변), 좌석을 가로질러 움직이는 사람(등록 위치에서 멀리 있음)은 이동자로 무시한다.
// - 추적 번호는 사람이 아니라 좌석에 묶는다. 얼굴 인식은 쓰지 않는다. 자리를 비웠다 오면 같은 좌석 기록에 이어진다.

import { config, type Config } from './config';
import type { Pose, Vec2 } from './types';

/** 영상 좌표(0~1) 사각형 */
export type Rect = { x: number; y: number; w: number; h: number };

export type SeatArea = { id: string; rect: Rect };

/** 좌석의 이번 프레임 상태 */
export type SeatStatus =
  | 'tracked' // 학생을 따라가는 중
  | 'missing' // 좌석에 아무도 안 보임 (가림 또는 자리 비움)
  | 'mover'; // 좌석에 사람이 있지만 등록한 학생 위치가 아님 (일어섬·이동자)

export type SeatFrame = { seatId: string; poseIndex: number; status: SeatStatus };

/** 두 점으로 사각형을 만든다 (끄는 방향과 관계없이, 0~1로 자름) */
export function rectFromPoints(a: Vec2, b: Vec2): Rect {
  const cl = (v: number) => Math.min(1, Math.max(0, v));
  const x0 = cl(Math.min(a.x, b.x));
  const y0 = cl(Math.min(a.y, b.y));
  return { x: x0, y: y0, w: cl(Math.max(a.x, b.x)) - x0, h: cl(Math.max(a.y, b.y)) - y0 };
}

export function inRect(p: Vec2, r: Rect): boolean {
  return p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
}

/** 좌석 맞추기용 어깨 보임 (config.seatVisibilityMin, 측면 카메라에서 먼 쪽 어깨가 가려져도 좌석은 찾는다) */
const seatVisible = (p: Pose['landmarks'][number] | undefined, c: Config): p is Pose['landmarks'][number] => p !== undefined && p.visibility >= c.seatVisibilityMin;

/** 양 어깨 중점 (영상 좌표 0~1, 영역 비교용). 어깨가 안 보이면 null. */
export function shoulderMid(pose: Pose, c: Config = config): Vec2 | null {
  const ls = pose.landmarks[c.roles.leftShoulder];
  const rs = pose.landmarks[c.roles.rightShoulder];
  if (!seatVisible(ls, c) || !seatVisible(rs, c)) return null;
  return { x: (ls.x + rs.x) / 2, y: (ls.y + rs.y) / 2 };
}

/** 양 어깨 중점과 어깨너비 (가로세로 비율 보정 좌표, 거리 계산용). 어깨가 안 보이면 null. */
export function shoulderCenter(pose: Pose, aspect: number, c: Config = config): { center: Vec2; width: number } | null {
  const ls = pose.landmarks[c.roles.leftShoulder];
  const rs = pose.landmarks[c.roles.rightShoulder];
  if (!seatVisible(ls, c) || !seatVisible(rs, c)) return null;
  return {
    center: { x: ((ls.x + rs.x) / 2) * aspect, y: (ls.y + rs.y) / 2 },
    width: Math.hypot((ls.x - rs.x) * aspect, ls.y - rs.y),
  };
}

/** 어깨 중점으로 좌석을 찾는다. 통로(제외 영역) 안이거나 어느 좌석에도 없으면 null. 영역이 겹치면 먼저 그린 좌석. */
export function seatOf(pose: Pose, seats: SeatArea[], zones: Rect[], c: Config = config): string | null {
  const m = shoulderMid(pose, c);
  if (!m || zones.some((z) => inRect(m, z))) return null;
  return seats.find((s) => inRect(m, s.rect))?.id ?? null;
}

/** 등록 때 기억한 좌석 학생의 위치 */
export type SeatAnchor = { center: Vec2; width: number };

/**
 * 좌석별로 따라갈 사람을 고르는 순수 함수.
 * - anchors에 없는 좌석(미등록): 그 좌석 영역 안에서 어깨너비가 가장 큰 사람 (등록 전 미리보기용)
 * - 등록된 좌석: 영역 안에서 등록 위치에 가장 가까운 사람. 등록 위치에서 maxOffset × 어깨너비보다 멀거나
 *   어깨가 standRise × 어깨너비 이상 올라갔으면 학생으로 보지 않는다 (status = 'mover').
 * 한 사람은 한 좌석에만 들어간다.
 */
export function matchSeats(
  poses: Pose[],
  seats: SeatArea[],
  zones: Rect[],
  anchors: Record<string, SeatAnchor>,
  aspect: number,
  c: Config = config,
): SeatFrame[] {
  const info = poses.map((p) => ({ seat: seatOf(p, seats, zones, c), sc: shoulderCenter(p, aspect, c) }));
  const used = new Set<number>();
  return seats.map((s) => {
    const inSeat = info.map((x, i) => ({ ...x, i })).filter((x) => x.seat === s.id && x.sc && !used.has(x.i));
    if (inSeat.length === 0) return { seatId: s.id, poseIndex: -1, status: 'missing' };
    const a = anchors[s.id];
    if (!a) {
      const best = inSeat.reduce((p, q) => (q.sc!.width > p.sc!.width ? q : p));
      used.add(best.i);
      return { seatId: s.id, poseIndex: best.i, status: 'tracked' };
    }
    const dist = (x: (typeof inSeat)[number]) => Math.hypot(x.sc!.center.x - a.center.x, x.sc!.center.y - a.center.y);
    const best = inSeat.reduce((p, q) => (dist(q) < dist(p) ? q : p));
    const rise = a.center.y - best.sc!.center.y; // 영상 y는 아래로 커지므로 올라가면 양수
    if (dist(best) > c.seats.maxOffset * a.width || rise > c.seats.standRise * a.width) {
      return { seatId: s.id, poseIndex: -1, status: 'mover' };
    }
    used.add(best.i);
    return { seatId: s.id, poseIndex: best.i, status: 'tracked' };
  });
}

/**
 * 등록(승인): 지금 각 좌석에 앉은 사람의 위치를 기억한다. 사람이 없는 좌석은 등록하지 않는다.
 * 이후 matchSeats는 이 위치 근처의 사람만 따라간다.
 */
export function registerSeats(
  poses: Pose[],
  seats: SeatArea[],
  zones: Rect[],
  aspect: number,
  c: Config = config,
): Record<string, SeatAnchor> {
  const anchors: Record<string, SeatAnchor> = {};
  for (const f of matchSeats(poses, seats, zones, {}, aspect, c)) {
    if (f.poseIndex < 0) continue;
    const sc = shoulderCenter(poses[f.poseIndex]!, aspect, c)!;
    anchors[f.seatId] = { center: sc.center, width: sc.width };
  }
  return anchors;
}

/**
 * 좌석 자동 찾기: 지금 앉아 있는 사람마다 어깨 중점을 가운데로 좌석 영역을 만든다 (감독관이 그리지 않아도 되게).
 * 크기는 그 사람의 어깨너비 배수(config.autoSeat), 옆·앞뒤 사람과 겹치면 가운데에서 자른다. 통로 안의 사람은 뺀다.
 * 번호는 위 줄부터, 같은 줄은 왼쪽부터 (화면 기준) seat-1, seat-2 ….
 */
export function autoSeats(poses: Pose[], zones: Rect[], aspect: number, c: Config = config): SeatArea[] {
  const { widthSw, aboveSw, belowSw, rowSw } = c.autoSeat;
  const people = poses
    .map((p) => ({ m: shoulderMid(p, c), sc: shoulderCenter(p, aspect, c) }))
    .filter((q): q is { m: Vec2; sc: { center: Vec2; width: number } } => q.m !== null && q.sc !== null && q.sc.width > 0)
    .filter((q) => !zones.some((z) => inRect(q.m, z)));
  // 가로 반폭(x는 영상 가로 비율), 위·아래 길이(y)
  const boxes = people.map((q) => ({
    m: q.m,
    sw: q.sc.width,
    left: (widthSw / 2) * q.sc.width / aspect,
    right: (widthSw / 2) * q.sc.width / aspect,
    up: aboveSw * q.sc.width,
    down: belowSw * q.sc.width,
  }));
  for (const a of boxes) {
    for (const b of boxes) {
      if (a === b) continue;
      const dx = b.m.x - a.m.x;
      const dy = b.m.y - a.m.y;
      const sameRow = Math.abs(dy) < rowSw * Math.max(a.sw, b.sw);
      if (sameRow) {
        if (dx > 0) a.right = Math.min(a.right, dx / 2);
        else if (dx < 0) a.left = Math.min(a.left, -dx / 2);
      } else if (Math.abs(dx) < Math.max(a.left + a.right, b.left + b.right) / 2) {
        if (dy > 0) a.down = Math.min(a.down, dy / 2);
        else a.up = Math.min(a.up, -dy / 2);
      }
    }
  }
  const rows = [...boxes].sort((a, b) => a.m.y - b.m.y);
  const ordered: typeof boxes = [];
  while (rows.length) {
    const first = rows[0]!;
    const row = rows.filter((b) => Math.abs(b.m.y - first.m.y) < rowSw * Math.max(first.sw, b.sw));
    row.sort((a, b) => a.m.x - b.m.x);
    ordered.push(...row);
    for (const b of row) rows.splice(rows.indexOf(b), 1);
  }
  return ordered.map((b, i) => ({
    id: `seat-${i + 1}`,
    rect: rectFromPoints({ x: b.m.x - b.left, y: b.m.y - b.up }, { x: b.m.x + b.right, y: b.m.y + b.down }),
  }));
}
