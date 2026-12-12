import { describe, expect, it } from 'vitest';
import { config } from './config';
import { analyzeRepeats, OcclusionMonitor, type SeatSegment } from './signals';
import { glasses, make, reach, writing, type Shape } from './testShapes';

// 단계 4 완료 조건을 합성 동작으로 확인한다 (실제 카메라 확인은 dev.html에서 따로 한다).

/** shape을 n번, 대략 gapMs 간격으로 (간격을 조금씩 흔들어) 되풀이한 동작 목록 */
function repeatMotion(seatId: string, shape: Shape, n: number, t0: number, gapMs = 4000, jitter = 0.35): SeatSegment[] {
  const out: SeatSegment[] = [];
  let t = t0;
  for (let i = 0; i < n; i++) {
    out.push({ seatId, segment: make(shape, 800 + 120 * (i % 3), 5 + (i % 4), t, 0.02) });
    t += gapMs * (1 + jitter * Math.sin(3.1 * i + 1));
  }
  return out;
}

const EXAM = 100_000;
/** 기준 수집(버릇 제외)을 켠 설정 (SPEC 3.8 원안) */
const withBaseline = { ...config, baselineEnabled: true };
const base = { examStartT: EXAM, cameraIds: ['cam-1'] };

describe('analyzeRepeats (완료 조건)', () => {
  it('기준 수집을 켜면: 기준 수집 때 한 동작은 시험 중 반복해도 신호가 안 난다', () => {
    const r = analyzeRepeats({
      ...base,
      seatIds: ['A'],
      baseline: repeatMotion('A', glasses, 1, 10_000),
      exam: repeatMotion('A', glasses, 6, EXAM),
    }, withBaseline);
    expect(r.signals).toHaveLength(0);
    const cl = r.clusters.find((c) => c.count >= config.minRepeats)!;
    expect(r.exclusions.get(cl.id)!.reason).toBe('habit');
  });

  it('기준 수집을 끄면(기본값): 시험 중 같은 동작이 기준 횟수 이상이면 신호가 난다', () => {
    expect(config.baselineEnabled).toBe(false);
    const r = analyzeRepeats({
      ...base,
      seatIds: ['A'],
      baseline: repeatMotion('A', glasses, 1, 10_000),
      exam: repeatMotion('A', glasses, 6, EXAM),
    }, config);
    expect(r.signals).toHaveLength(1);
  });

  it('처음 하는 반복 동작은 신호가 난다 (기준 동작과 다른 동작)', () => {
    const r = analyzeRepeats({
      ...base,
      seatIds: ['A'],
      baseline: repeatMotion('A', reach, 2, 10_000),
      exam: repeatMotion('A', glasses, 6, EXAM),
    }, config);
    expect(r.signals).toHaveLength(1);
    const s = r.signals[0]!;
    expect(s).toMatchObject({ type: 'repeat', seatId: 'A', group: 'rightArm', count: 6, cameraIds: ['cam-1'] });
    expect(s.firstAt).toBe(0); // 시험 시작 기준
    expect(s.lastAt).toBeGreaterThan(s.firstAt);
  });

  it('반복 횟수가 기준보다 적으면 신호가 안 난다', () => {
    const r = analyzeRepeats({ ...base, seatIds: ['A'], baseline: [], exam: repeatMotion('A', glasses, config.minRepeats - 1, EXAM) });
    expect(r.signals).toHaveLength(0);
  });

  it('두 명이 같은 동작을 하면 흔한 동작으로 빠진다', () => {
    const r = analyzeRepeats({
      ...base,
      seatIds: ['A', 'B'],
      baseline: [],
      exam: [...repeatMotion('A', glasses, 6, EXAM), ...repeatMotion('B', glasses, 5, EXAM + 1500)],
    }, config);
    expect(r.signals).toHaveLength(0);
    for (const cl of r.clusters.filter((c) => c.count >= config.minRepeats)) {
      expect(r.exclusions.get(cl.id)!.reason).toBe('common');
    }
  });

  it('한 명만 하는 동작은 좌석이 여럿이어도 신호가 난다', () => {
    const r = analyzeRepeats({
      ...base,
      seatIds: ['A', 'B'],
      baseline: [],
      exam: [...repeatMotion('A', glasses, 6, EXAM), ...repeatMotion('B', writing, 6, EXAM)],
    }, config);
    // B의 필기 반복도 B에게만 있으므로 신호가 난다 (필기가 흔한 동작이 되려면 다른 좌석에도 있어야 함)
    expect(r.signals.map((s) => s.seatId).sort()).toEqual(['A', 'B']);
  });

  it('짧은 간격의 아주 규칙적인 반복은 떨림으로 빠지고, 느린 규칙적 반복은 빠지지 않는다', () => {
    const fast = analyzeRepeats({ ...base, seatIds: ['A'], baseline: [], exam: repeatMotion('A', glasses, 6, EXAM, 1000, 0) });
    expect(fast.signals).toHaveLength(0);
    expect([...fast.exclusions.values()].some((e) => e.reason === 'tremor')).toBe(true);
    const slow = analyzeRepeats({ ...base, seatIds: ['A'], baseline: [], exam: repeatMotion('A', glasses, 6, EXAM, 4000, 0) });
    expect(slow.signals).toHaveLength(1);
  });

  it('같은 입력이면 같은 신호 id', () => {
    const input = { ...base, seatIds: ['A'], baseline: [], exam: repeatMotion('A', glasses, 6, EXAM) };
    expect(analyzeRepeats(input).signals.map((s) => s.id)).toEqual(analyzeRepeats(input).signals.map((s) => s.id));
  });
});

describe('OcclusionMonitor', () => {
  const c = { ...config, occlusionAlertSec: 10 };

  it('10초 이상 안 보이면 camera_lost를 한 번만 낸다', () => {
    const m = new OcclusionMonitor('A', c);
    const out = [];
    for (let t = 0; t <= 20_000; t += 500) out.push(m.push(EXAM + t, t < 2000, EXAM, ['cam-1']));
    const sigs = out.filter((s) => s !== null);
    expect(sigs).toHaveLength(1);
    expect(sigs[0]).toMatchObject({ type: 'camera_lost', seatId: 'A', firstAt: 2000, lastAt: 12_000 });
  });

  it('짧은 가림은 신호가 없고, 다시 보이면 새로 센다', () => {
    const m = new OcclusionMonitor('A', c);
    let n = 0;
    for (let t = 0; t < 60_000; t += 500) {
      const seen = !(t >= 5000 && t < 12_000) && !(t >= 20_000 && t < 35_000) && !(t >= 40_000 && t < 55_000);
      if (m.push(t, seen, 0, [])) n++;
    }
    expect(n).toBe(2);
  });
});
