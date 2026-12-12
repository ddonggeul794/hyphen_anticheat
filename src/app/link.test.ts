import { describe, expect, it } from 'vitest';
import type { RelayClient } from '../shared/relay';
import { camNoOfSeat, mergeStatus, seatLabel, seatPrefix } from './cameras';
import type { NodeEvent } from './CameraNode';
import { ClockSync, localizeEvent, MultiLink, RemoteLink } from './link';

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

describe('카메라 여러 대', () => {
  const fakeRelay = () => {
    const sent: { c: unknown; to?: string }[] = [];
    return { sent, client: { send: (c: unknown, to?: string) => { sent.push({ c, to }); return true; } } as unknown as RelayClient };
  };

  it('좌석 이름과 카메라 번호', () => {
    expect(seatLabel('seat-3')).toBe('3번');
    expect(seatLabel('c2:seat-3')).toBe('3번 (카메라 2)');
    expect(camNoOfSeat('c2:seat-3')).toBe(2);
    expect(camNoOfSeat('seat-3')).toBe(1);
  });

  it('카메라 2의 이벤트는 좌석·신호 id에 번호가 붙고, 명령은 번호를 떼고 그 카메라에만 간다', async () => {
    const r = fakeRelay();
    const got: NodeEvent[] = [];
    const m = new MultiLink();
    const a = new RemoteLink('cam-1', () => r.client, (e) => got.push(e), seatPrefix(1));
    const b = new RemoteLink('cam-7', () => r.client, (e) => got.push(e), seatPrefix(2));
    a.setOnline(true); b.setOnline(true);
    m.add(a); m.add(b);

    b.receive({ now: 0, type: 'presence', event: { seatId: 'seat-1', kind: 'left', t: 0 } });
    expect(got[0]!.type === 'presence' && got[0]!.event.seatId).toBe('c2:seat-1');

    m.setMode('c2:seat-1', 'away');
    m.setMode('seat-1', 'ended');
    expect(r.sent).toEqual([
      { c: { cmd: 'setMode', seatId: 'seat-1', mode: 'away' }, to: 'cam-7' },
      { c: { cmd: 'setMode', seatId: 'seat-1', mode: 'ended' }, to: 'cam-1' },
    ]);

    // 승인: 두 카메라의 등록 좌석을 합친다
    const p = m.register();
    a.receive({ now: 0, type: 'reply', reqId: 1, ok: true, ids: ['seat-1', 'seat-2'] });
    b.receive({ now: 0, type: 'reply', reqId: 1, ok: true, ids: ['seat-1'] });
    expect(await p).toEqual(['seat-1', 'seat-2', 'c2:seat-1']);
  });

  it('상태 합치기: 인원은 더하고 처리 속도는 가장 느린 카메라', () => {
    const s = (id: string, fps: number) => ({ seats: [{ seatId: id, status: 'tracked' as const, joints: 11, mode: 'active' as const, hiddenSince: null }], people: 2, inSeats: 1, fps });
    expect(mergeStatus([s('seat-1', 10), s('c2:seat-1', 8)])).toMatchObject({ people: 4, inSeats: 2, fps: 8 });
  });
});
