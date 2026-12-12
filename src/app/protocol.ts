// 카메라 기기 ↔ 감독관 화면 메시지 (단계 7). 중계 서버는 이 내용을 열어 보지 않고 전달만 한다.
// 영상·관절 좌표 원본은 들어가지 않는다. 좌석 영역(사각형 좌표), 좌석 상태 숫자, 의심 신호, 명령뿐이다.
// 실시간 영상은 감독관이 누를 때만 두 기기가 직접(WebRTC) 연결한다. 중계 서버로는 연결 정보(SDP)만 오가고 영상은 지나가지 않는다.
// 관절 표시용 좌표도 그 직접 연결(데이터 채널)로만, 열람 중일 때만 보낸다 (live.ts).

import type { Rect, SeatArea } from '../engine/seats';
import type { SeatMode } from '../engine/session';
import type { NodeEvent } from './CameraNode';

/** 감독관 화면 → 카메라 기기 */
export type CameraCommand =
  /** 감독관 화면에서 그린 좌석·통로 (승인 전). rev: 감독관 화면이 고친 차례 번호 */
  | { cmd: 'setup'; rev: number; seats: SeatArea[]; zones: Rect[] }
  | { cmd: 'register'; reqId: number }
  /** 좌석 자동 찾기: 지금 보이는 사람으로 좌석 영역을 만들어 답한다 (반영은 감독관 화면이 setup으로 다시 보냄) */
  | { cmd: 'autoSeats'; reqId: number }
  | { cmd: 'registerSeat'; reqId: number; seatId: string }
  | { cmd: 'startBaseline' }
  | { cmd: 'startExam' }
  | { cmd: 'setMode'; seatId: string; mode: SeatMode }
  | { cmd: 'setPaused'; on: boolean }
  | { cmd: 'setPatrol'; on: boolean }
  | { cmd: 'setChecking'; seatId: string; on: boolean }
  /** 다른 카메라가 이미 연결돼 있어 받지 않음 */
  | { cmd: 'reject'; reason: string }
  /** 실시간 영상 열기·닫기 (sid: 열람 한 번의 번호) */
  | { cmd: 'live'; sid: string; on: boolean }
  /** 실시간 영상 연결 응답 (감독관 화면의 SDP answer) */
  | { cmd: 'rtc'; sid: string; sdp: string }
  | { cmd: 'end' };

/** 카메라 기기 → 감독관 화면. now = 보낸 시각(카메라 기기의 performance.now), 시각 맞추기용 */
export type CameraReport = { now: number } & CameraReportBody;
export type CameraReportBody =
  | NodeEvent
  /** rev: 마지막으로 반영한 감독관 화면의 좌석 고침 번호 (그보다 오래된 보고로 감독관 화면의 새 좌석을 덮지 않게) */
  | { type: 'setup'; rev: number; seats: SeatArea[]; zones: Rect[]; size: { w: number; h: number }; model: string; name: string; cameraOpen: boolean }
  | { type: 'reply'; reqId: number; ok: boolean; ids?: string[]; seats?: SeatArea[] }
  /** 실시간 영상 연결 제안 (카메라 기기의 SDP offer) 또는 실패 */
  | { type: 'rtc'; sid: string; sdp: string }
  | { type: 'live_error'; sid: string; reason: string };

/** 연결이 끊긴 동안 버리면 안 되는 보고 (다시 연결되면 차례로 보낸다) */
export const mustDeliver = (r: CameraReport): boolean => r.type === 'signal' || r.type === 'presence' || r.type === 'reply';
