import { describe, expect, it } from 'vitest';
import { config } from '../engine/config';
import {
  centroidPath, elapsedMs, formatClock, logsCsv, newClock, pauseClock, remainingMs, resumeClock, seatTone, seatViewsAt,
  type ExamClock, type LogEntry,
} from './model';

const L = (at: number, code: LogEntry['code'], extra: Partial<LogEntry> = {}): LogEntry =>
  ({ id: `${code}-${at}`, at, kind: 'seat', text: code, code, seatId: 'A', ...extra });

describe('seatViewsAt', () => {
  const logs: LogEntry[] = [
    L(-5000, 'partial'),
    L(10_000, 'signal_repeat', { signalId: 's1' }),
    L(20_000, 'review', { signalId: 's1', result: 'watch' }),
    L(30_000, 'left'),
    L(40_000, 'returned'),
    L(45_000, 'return_ack'),
    L(50_000, 'signal_lost', { signalId: 'c1' }),
  ];

  it('시점마다 로그로 상태를 다시 계산한다 (타임라인)', () => {
    expect(seatViewsAt(['A'], logs, 15_000).A).toMatchObject({ partial: true, pending: ['s1'], watch: false });
    expect(seatTone(seatViewsAt(['A'], logs, 15_000).A!).tone).toBe('signal');
    expect(seatViewsAt(['A'], logs, 25_000).A).toMatchObject({ pending: [], watch: true });
    expect(seatViewsAt(['A'], logs, 35_000).A!.mode).toBe('away');
    expect(seatViewsAt(['A'], logs, 42_000).A).toMatchObject({ mode: 'normal', awaitingReturnAck: true });
    expect(seatViewsAt(['A'], logs, 46_000).A!.awaitingReturnAck).toBe(false);
    expect(seatTone(seatViewsAt(['A'], logs).A!).tone).toBe('lost');
  });

  it('카메라 기기 연결이 끊기면 모든 좌석이 빨강, 다시 연결되면 풀린다 (감시 종료 좌석은 그대로)', () => {
    const ls: LogEntry[] = [
      L(1000, 'exc_sick', { seatId: 'B' }),
      L(2000, 'camera_off', { seatId: undefined, kind: 'camera' }),
      L(3000, 'camera_on', { seatId: undefined, kind: 'camera' }),
    ];
    const at = (t: number) => seatViewsAt(['A', 'B'], ls, t);
    expect(seatTone(at(2500).A!)).toEqual({ tone: 'lost', label: '카메라 연결 끊김' });
    expect(seatTone(at(2500).B!).label).toBe('감시 종료');
    expect(seatTone(at(3500).A!).tone).toBe('normal');
  });

  it('가림 신호를 확인하면 빨강이 풀린다', () => {
    const v = seatViewsAt(['A'], [...logs, L(55_000, 'review', { signalId: 'c1', result: 'ok' })]).A!;
    expect(v.lost).toBe(false);
    expect(seatTone(v)).toEqual({ tone: 'dashed', label: '부분 감시' });
  });

  it('없는 좌석 로그는 무시하고, 예외는 좌석 상태를 바꾼다', () => {
    const v = seatViewsAt(['A', 'B'], [
      L(1, 'exc_sick', { seatId: 'B' }), L(2, 'exc_extend', { minutes: 10 }), L(3, 'exc_extend', { minutes: 5 }), L(4, 'signal_repeat', { seatId: 'Z' }),
    ]);
    expect(v.B!.mode).toBe('ended');
    expect(v.A!.extendMin).toBe(15);
    expect(v.Z).toBeUndefined();
  });
});

describe('시험 시간', () => {
  it('정지 시간은 빼고 세고, 연장을 더한다', () => {
    let c: ExamClock = { ...newClock(60), startedAt: 1000 };
    c = pauseClock(c, 61_000); // 1분 지나서 정지
    expect(elapsedMs(c, 121_000)).toBe(60_000);
    c = resumeClock(c, 121_000);
    expect(elapsedMs(c, 181_000)).toBe(120_000);
    expect(remainingMs({ ...c, extendMin: 10 }, 181_000)).toBe(68 * 60_000);
    expect(remainingMs(c, 181_000, 5)).toBe(63 * 60_000);
  });

  it('시작 전은 0', () => {
    expect(elapsedMs(newClock(60), 5000)).toBe(0);
  });

  it('시각 표시', () => {
    expect(formatClock(65_000)).toBe('01:05');
    expect(formatClock(3_725_000)).toBe('1:02:05');
    expect(formatClock(-5_000)).toBe('-00:05');
  });
});

describe('centroidPath', () => {
  it('팔은 손목 x·y 축을 꺼낸다 (속도 축 제외 순서)', () => {
    const Lr = config.resampleLength;
    const v = Array.from({ length: 8 * Lr }, (_, i) => Math.floor(i / Lr)); // 축 번호를 값으로
    const p = centroidPath('rightArm', v);
    expect(p).toHaveLength(Lr);
    expect(p[0]).toEqual({ x: 2, y: 3 });
    expect(centroidPath('head', Array.from({ length: 6 * Lr }, (_, i) => Math.floor(i / Lr)))[0]).toEqual({ x: 0, y: 1 });
    expect(centroidPath('head', [1, 2])).toEqual([]);
  });
});

describe('logsCsv', () => {
  it('시간순, 확인 결과 한글', () => {
    const csv = logsCsv({ subject: '수학', room: '101', scheduledAt: '09:00', durationMin: 60, examinees: 2, baselineSec: 30 }, [
      L(20_000, 'review', { kind: 'review', result: 'watch', status: 'reviewed', memo: '안경, 확인' }),
      L(10_000, 'signal_repeat', { kind: 'signal', status: 'pending' }),
    ]);
    const lines = csv.split('\n');
    expect(lines[3]).toContain('10.0,A,signal');
    expect(lines[4]).toContain('주의,"안경, 확인"');
  });
});
