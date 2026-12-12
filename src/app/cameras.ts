// 카메라 여러 대 (SPEC 3.10·5.2). 카메라마다 좌석 영역을 따로 그리고, 감독관 화면에서는 좌석 id 앞에 카메라 번호를 붙여 구분한다.
// 카메라 1의 좌석은 번호를 붙이지 않는다 (seat-3 → "3번"). 카메라 2부터는 c2:seat-3 → "3번 (카메라 2)".
// 카메라 기기 안에서는 언제나 번호 없는 id를 쓴다. 번호를 붙이고 떼는 것은 감독관 화면(RemoteLink)만 한다.

import type { NodeEvent, SeatStatus } from './CameraNode';

/** 카메라 방향 (교실 앞에서 학생을 보면 정면, 뒤에서 보면 후면). 화면에서 골라 쓴다 */
export const DIRECTIONS = ['정면', '후면'] as const;

/** 카메라 번호(1부터) → 좌석 id 앞에 붙는 글자 */
export const seatPrefix = (camNo: number): string => (camNo <= 1 ? '' : `c${camNo}:`);

/** 좌석 id → 그 좌석을 보는 카메라 번호 */
export function camNoOfSeat(id: string): number {
  const m = /^c(\d+):/.exec(id);
  return m ? Number(m[1]) : 1;
}

export const toGlobalId = (prefix: string, id: string): string => prefix + id;
export const toLocalId = (prefix: string, id: string): string => (prefix && id.startsWith(prefix) ? id.slice(prefix.length) : id);

/** 화면에 보이는 좌석 이름 */
export function seatLabel(id: string): string {
  const cam = camNoOfSeat(id);
  const n = id.replace(/^c\d+:/, '').replace(/^seat-/, '');
  return cam > 1 ? `${n}번 (카메라 ${cam})` : `${n}번`;
}

/** 카메라 기기에서 온 이벤트의 좌석 id·신호 id에 카메라 번호를 붙인다 */
export function prefixEvent(e: NodeEvent, prefix: string): NodeEvent {
  if (!prefix) return e;
  const g = (id: string) => toGlobalId(prefix, id);
  if (e.type === 'presence') return { ...e, event: { ...e.event, seatId: g(e.event.seatId) } };
  if (e.type === 'status') return { ...e, seats: e.seats.map((s) => ({ ...s, seatId: g(s.seatId) })) };
  return { ...e, signal: { ...e.signal, id: g(e.signal.id), seatId: g(e.signal.seatId) } };
}

export type CameraStatus = { seats: SeatStatus[]; people: number; inSeats: number; fps: number };

/** 카메라별 상태를 하나로 합친다. 처리 속도는 가장 느린 카메라 기준 */
export function mergeStatus(list: CameraStatus[]): CameraStatus | null {
  if (!list.length) return null;
  return {
    seats: list.flatMap((s) => s.seats),
    people: list.reduce((a, s) => a + s.people, 0),
    inSeats: list.reduce((a, s) => a + s.inSeats, 0),
    fps: Math.min(...list.map((s) => s.fps)),
  };
}
