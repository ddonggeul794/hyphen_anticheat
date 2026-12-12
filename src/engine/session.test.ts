import { describe, expect, it } from 'vitest';
import { config } from './config';
import { registerSeats } from './seats';
import { SessionAnalyzer, segmentPhase, type SessionSetup } from './session';
import { pose, REST } from './testFrames';
import type { PoseFrame } from './types';

const SEAT = { id: 'A', rect: { x: 0.2, y: 0.2, w: 0.6, h: 0.7 } };
const ASPECT = 4 / 3;
const sitting = (i: number) => pose(REST, i, 0.001);
/** 위로 0.2 올라간 자세 = 일어섬 (가로세로 보정 어깨너비 0.267 × standRise 0.6 = 0.16보다 큼) */
const standing = (i: number) => pose(Object.fromEntries(Object.entries(REST).map(([k, p]) => [k, { x: p.x, y: p.y - 0.2 }])), i, 0.001);

function setup(): SessionSetup {
  const anchors = registerSeats([sitting(0)], [SEAT], [], ASPECT, config);
  return { seats: [SEAT], zones: [], anchors };
}

/** script(t초) → 그 시각의 사람 (null이면 아무도 없음). 10fps로 durSec 동안 넣고 모든 결과를 모은다. */
function run(a: SessionAnalyzer, durSec: number, who: (s: number, i: number) => ReturnType<typeof sitting> | null, from = 0) {
  const out = { presence: [] as { kind: string; t: number }[], lost: [] as number[], segments: 0 };
  for (let i = from * 10; i <= durSec * 10; i++) {
    const p = who(i / 10, i);
    const f: PoseFrame = { t: i * 100, poses: p ? [p] : [] };
    const st = a.push(f, ASPECT);
    out.presence.push(...st.presence.map((e) => ({ kind: e.kind, t: e.t })));
    out.lost.push(...st.lost.map((s) => s.firstAt));
    out.segments += st.segments.length;
  }
  return out;
}

function examAnalyzer(c = config) {
  const a = new SessionAnalyzer(setup(), c);
  a.phase = { baselineStartT: 0, examStartT: 0 };
  return a;
}

describe('segmentPhase', () => {
  it('기준 수집 전 동작은 버리고, 기준 수집 안 했으면 모두 시험 중', () => {
    expect(segmentPhase(5, { baselineStartT: null, examStartT: null })).toBe('exam');
    expect(segmentPhase(5, { baselineStartT: 10, examStartT: 20 })).toBe('drop');
    expect(segmentPhase(15, { baselineStartT: 10, examStartT: 20 })).toBe('baseline');
    expect(segmentPhase(25, { baselineStartT: 10, examStartT: 20 })).toBe('exam');
  });
});

describe('SessionAnalyzer 자리 비움·가림', () => {
  it('일어서서 나가면 자리 비움(가림 경보 없음), 돌아오면 복귀', () => {
    const a = examAnalyzer();
    const r = run(a, 40, (s, i) => (s < 5 ? sitting(i) : s < 7 ? standing(i) : s < 30 ? null : sitting(i)));
    expect(r.presence.map((e) => e.kind)).toEqual(['left', 'returned']);
    expect(r.presence[0]!.t).toBeCloseTo(10_000, -3); // 일어선 5초 + leaveSec 5초
    expect(r.presence[1]!.t).toBeCloseTo(33_000, -3); // 30초 + returnSec 3초
    expect(r.lost).toHaveLength(0);
    expect(a.mode('A')).toBe('active');
  });

  it('화장실 예외(자리 비움 대기)를 눌러도 실제로 나갔다 와야 복귀로 본다', () => {
    const a = examAnalyzer();
    run(a, 5, (_s, i) => sitting(i));
    a.setMode('A', 'away');
    // 예외를 누른 뒤 10초 더 앉아 있음 → 아직 복귀 아님
    expect(run(a, 15, (_s, i) => sitting(i), 5.1).presence).toHaveLength(0);
    // 일어서서 나감(20초 비움) → 돌아옴
    const r = run(a, 50, (s, i) => (s < 17 ? standing(i) : s < 37 ? null : sitting(i)), 15.1);
    expect(r.presence.map((e) => e.kind)).toEqual(['returned']);
    expect(r.presence[0]!.t).toBeCloseTo(40_000, -3); // 37초 + returnSec 3초
  });

  it('승인 때 못 찾은 좌석에 사람이 계속 앉아 있으면 자동 등록한다 (시험 중만)', () => {
    // 좌석 A는 등록, 좌석 B(오른쪽 칸)는 미등록. 사람은 B 영역 안에 앉아 있다
    const B = { id: 'B', rect: { x: 0.2, y: 0.2, w: 0.6, h: 0.7 } };
    const A = { id: 'A', rect: { x: 0, y: 0, w: 0.1, h: 0.1 } };
    const a = new SessionAnalyzer({ seats: [A, B], zones: [], anchors: { A: { center: { x: 0.05, y: 0.05 }, width: 0.2 } } }, config);
    a.phase = { baselineStartT: 0, examStartT: 0 };
    const r = run(a, 8, (_s, i) => sitting(i));
    expect(r.presence.map((e) => e.kind)).toEqual(['registered']);
    expect(r.presence[0]!.t).toBeCloseTo(config.autoRegisterSec * 1000, -3);
    // 시험 시작 전이면 등록하지 않는다
    const b = new SessionAnalyzer({ seats: [A, B], zones: [], anchors: { A: { center: { x: 0.05, y: 0.05 }, width: 0.2 } } }, config);
    expect(run(b, 8, (_s, i) => sitting(i)).presence).toHaveLength(0);
  });

  it('앉은 채로 안 보이면(가림) 자리 비움이 아니라 가림 경보', () => {
    const a = examAnalyzer();
    const r = run(a, 30, (s, i) => (s < 5 || s > 25 ? sitting(i) : null));
    expect(r.presence).toHaveLength(0);
    expect(r.lost).toEqual([5000]);
  });

  it('[순회 중]이면 가림 경보가 늦게 나고, 확인 중 좌석은 경보가 없다', () => {
    const a = examAnalyzer();
    a.setPatrol(true);
    expect(run(a, 30, (s, i) => (s < 5 || s > 25 ? sitting(i) : null)).lost).toHaveLength(0);
    const b = examAnalyzer();
    b.setChecking('A', true);
    expect(run(b, 30, (s, i) => (s < 5 || s > 25 ? sitting(i) : null)).lost).toHaveLength(0);
  });

  it('감시 종료·직접 감독·전체 중단이면 분석하지 않는다', () => {
    for (const set of [(a: SessionAnalyzer) => a.setMode('A', 'ended'), (a: SessionAnalyzer) => a.setMode('A', 'direct'), (a: SessionAnalyzer) => a.setPaused(true)]) {
      const a = examAnalyzer();
      set(a);
      const r = run(a, 30, (s, i) => (s < 5 ? sitting(i) : null));
      expect(r.lost).toHaveLength(0);
      expect(r.presence).toHaveLength(0);
    }
  });

  it('한 좌석만 다시 등록할 수 있다 (지각 입실)', () => {
    const a = new SessionAnalyzer({ seats: [SEAT], zones: [], anchors: {} }, config);
    expect(a.registerSeat('A', { t: 0, poses: [] }, ASPECT)).toBe(false);
    expect(a.registerSeat('A', { t: 0, poses: [sitting(0)] }, ASPECT)).toBe(true);
    expect(Object.keys(a.currentSetup.anchors)).toEqual(['A']);
  });
});
