// 카메라 기기 ↔ 감독관 화면 메시지 (단계 7). 중계 서버는 이 내용을 열어 보지 않고 전달만 한다.
// 영상·관절 좌표 원본은 들어가지 않는다. 좌석 영역(사각형 좌표), 좌석 상태 숫자, 의심 신호, 명령뿐이다.

import type { Rect, SeatArea } from '../engine/seats';
import type { SeatMode } from '../engine/session';
import type { NodeEvent } from './CameraNode';

/** 감독관 화면 → 카메라 기기 */
export type CameraCommand =
  | { cmd: 'register'; reqId: number }
  | { cmd: 'registerSeat'; reqId: number; seatId: string }
  | { cmd: 'startBaseline' }
  | { cmd: 'startExam' }
  | { cmd: 'setMode'; seatId: string; mode: SeatMode }
  | { cmd: 'setPaused'; on: boolean }
  | { cmd: 'setPatrol'; on: boolean }
  | { cmd: 'setChecking'; seatId: string; on: boolean }
  /** 다른 카메라가 이미 연결돼 있어 받지 않음 */
  | { cmd: 'reject'; reason: string }
  | { cmd: 'end' };

/** 카메라 기기 → 감독관 화면. now = 보낸 시각(카메라 기기의 performance.now), 시각 맞추기용 */
export type CameraReport = { now: number } & CameraReportBody;
export type CameraReportBody =
  | NodeEvent
  | { type: 'setup'; seats: SeatArea[]; zones: Rect[]; size: { w: number; h: number }; model: string; name: string; cameraOpen: boolean }
  | { type: 'reply'; reqId: number; ok: boolean; ids?: string[] };

/** 연결이 끊긴 동안 버리면 안 되는 보고 (다시 연결되면 차례로 보낸다) */
export const mustDeliver = (r: CameraReport): boolean => r.type === 'signal' || r.type === 'presence' || r.type === 'reply';
