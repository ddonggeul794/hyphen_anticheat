import { describe, expect, it } from 'vitest';
import { ClockSync, localizeEvent } from './link';

describe('카메라 기기 시각 맞추기', () => {
  it('전송 지연이 가장 짧았던 메시지로 시각 차이를 정한다', () => {
    const s = new ClockSync();
    s.observe(1000, 50_300); // 지연 300
    s.observe(2000, 51_050); // 지연 50 → 차이 49_050
    s.observe(3000, 52_400);
    expect(s.toLocal(2500)).toBe(51_550);
  });

  it('자리 비움·좌석 상태 시각을 이 기기 시각으로 바꾼다', () => {
    const s = new ClockSync();
    s.observe(0, 10_000);
    const p = localizeEvent({ type: 'presence', event: { seatId: 'seat-1', kind: 'left', t: 500 } }, s);
    expect(p).toEqual({ type: 'presence', event: { seatId: 'seat-1', kind: 'left', t: 10_500 } });
    const st = localizeEvent({
      type: 'status', t: 100, people: 1, inSeats: 1, fps: 10,
      seats: [{ seatId: 'seat-1', status: 'missing', joints: 0, mode: 'active', hiddenSince: 50 }],
    }, s);
    expect(st.type === 'status' && [st.t, st.seats[0]!.hiddenSince]).toEqual([10_100, 10_050]);
  });
});
