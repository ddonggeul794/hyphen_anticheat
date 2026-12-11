// 어깨 기준 정규화와 Savitzky-Golay 떨림 제거.

import { config, landmarkIndices, type Config } from './config';
import { isVisible } from './pose';
import type { NormPose, Pose, Vec2 } from './types';

/**
 * 한 사람의 관절을 정규화한다.
 * - 가로세로 비율 보정: x에 aspect(가로/세로)를 곱해 x, y 단위를 맞춘다.
 * - 원점: 양 어깨 중점, 크기: 어깨너비로 나눔.
 * - visibility가 기준 미만인 관절은 null(결측). 어깨가 하나라도 결측이면 null(프레임 전체 결측).
 */
export function normalizePose(pose: Pose, t: number, aspect: number, c: Config = config): NormPose | null {
  const ls = pose.landmarks[c.roles.leftShoulder];
  const rs = pose.landmarks[c.roles.rightShoulder];
  if (!isVisible(ls, c) || !isVisible(rs, c)) return null;
  const ox = ((ls.x + rs.x) / 2) * aspect;
  const oy = (ls.y + rs.y) / 2;
  const width = Math.hypot((ls.x - rs.x) * aspect, ls.y - rs.y);
  if (!(width > 1e-6)) return null;

  const points: Record<number, Vec2 | null> = {};
  for (const i of landmarkIndices(c)) {
    const p = pose.landmarks[i];
    points[i] = isVisible(p, c) ? { x: (p.x * aspect - ox) / width, y: (p.y - oy) / width } : null;
  }
  return { t, points };
}

/** 창 길이를 유효한 값으로 맞춘다 (홀수, order보다 큼). 맞출 수 없으면 1 (필터 없음). */
export function validWindow(window: number, order: number): number {
  let w = Math.max(1, Math.round(window));
  if (w % 2 === 0) w += 1;
  return w > order ? w : 1;
}

/**
 * Savitzky-Golay 계수. 창(길이 window, 가운데 = 0) 안의 값에 order차 다항식을 최소제곱으로 맞추고
 * 위치 pos(가운데 기준 오프셋)의 값을 내는 가중치를 돌려준다.
 */
export function savgolCoeffs(window: number, order: number, pos = 0): number[] {
  const w = validWindow(window, order);
  if (w === 1) return [1];
  const half = (w - 1) / 2;
  const m = order + 1;
  // A^T A (m×m)
  const ata = Array.from({ length: m }, (_, r) =>
    Array.from({ length: m }, (_, k) => {
      let s = 0;
      for (let i = -half; i <= half; i++) s += i ** (r + k);
      return s;
    }),
  );
  // (A^T A) b = [pos^0, pos^1, ...] 를 풀면 계수 = A b
  const rhs = Array.from({ length: m }, (_, r) => pos ** r);
  const b = solve(ata, rhs);
  return Array.from({ length: w }, (_, j) => {
    const i = j - half;
    let s = 0;
    for (let r = 0; r < m; r++) s += b[r]! * i ** r;
    return s;
  });
}

/** 가우스 소거 (작은 정방 행렬용) */
function solve(a: number[][], y: number[]): number[] {
  const n = y.length;
  const m = a.map((row, i) => [...row, y[i]!]);
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(m[r]![col]!) > Math.abs(m[piv]![col]!)) piv = r;
    [m[col], m[piv]] = [m[piv]!, m[col]!];
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = m[r]![col]! / m[col]![col]!;
      for (let k = col; k <= n; k++) m[r]![k]! -= f * m[col]![k]!;
    }
  }
  return m.map((row, i) => row[n]! / row[i]!);
}

/**
 * 시계열 전체에 Savitzky-Golay 필터를 건다 (오프라인용).
 * 창 안에 결측(null)이 있거나 창이 양 끝을 벗어나면 원래 값을 그대로 둔다. 결측은 결측으로 남는다.
 */
export function savgolSmooth(values: (number | null)[], window: number, order: number): (number | null)[] {
  const coeffs = savgolCoeffs(window, order);
  const half = (coeffs.length - 1) / 2;
  return values.map((v, i) => {
    if (v === null) return null;
    if (i - half < 0 || i + half >= values.length) return v;
    let s = 0;
    for (let j = 0; j < coeffs.length; j++) {
      const x = values[i - half + j];
      if (x === null || x === undefined) return v;
      s += coeffs[j]! * x;
    }
    return s;
  });
}

/**
 * 실시간용 Savitzky-Golay. 정규화된 프레임을 하나씩 넣으면 창 가운데 프레임을 필터링해 돌려준다.
 * 따라서 출력은 (window-1)/2 프레임 늦다. 창이 아직 차지 않았으면 null.
 * 가운데 관절이 결측이면 결측, 창 안 다른 프레임에 결측이 있으면 원래 값을 쓴다.
 */
export class StreamSmoother {
  private buf: (NormPose | { t: number; points: null })[] = [];
  private coeffs: number[];

  constructor(
    window: number,
    order: number,
    private indices: number[] = landmarkIndices(),
  ) {
    this.coeffs = savgolCoeffs(window, order);
  }

  get delayFrames(): number {
    return (this.coeffs.length - 1) / 2;
  }

  /** pose가 null이면 프레임 전체 결측. 출력도 { t, points: null } 형태일 수 있다. */
  push(t: number, pose: NormPose | null): { t: number; pose: NormPose | null } | null {
    this.buf.push(pose ?? { t, points: null });
    if (this.buf.length > this.coeffs.length) this.buf.shift();
    if (this.buf.length < this.coeffs.length) return null;

    const mid = this.buf[this.delayFrames]!;
    if (!mid.points) return { t: mid.t, pose: null };
    const points: Record<number, Vec2 | null> = {};
    for (const i of this.indices) {
      const center = mid.points[i] ?? null;
      if (!center) {
        points[i] = null;
        continue;
      }
      let sx = 0;
      let sy = 0;
      let complete = true;
      for (let j = 0; j < this.coeffs.length; j++) {
        const p = this.buf[j]!.points?.[i];
        if (!p) {
          complete = false;
          break;
        }
        sx += this.coeffs[j]! * p.x;
        sy += this.coeffs[j]! * p.y;
      }
      points[i] = complete ? { x: sx, y: sy } : center;
    }
    return { t: mid.t, pose: { t: mid.t, points } };
  }

  reset(): void {
    this.buf = [];
  }
}
