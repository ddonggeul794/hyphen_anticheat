// 감독관 화면의 상태: 시험 정보, 이벤트 로그, 좌석 표시 상태, 시험 시간.
// 좌석 상태는 로그에서 계산한다 → 타임라인으로 지난 시점을 고르면 그 시점까지의 로그로 같은 함수를 쓴다.
// 앱은 표시만 하고 판정은 감독관이 한다. 문구는 "의심 신호", "확인 필요"로 쓴다.

import { config, type Config } from '../engine/config';
import { FEATURE_NAMES, SPEED_AXES } from '../engine/features';
import type { Group } from '../engine/types';

export type User = { id: string; role: 'proctor' | 'admin' };

export type ExamInfo = {
  subject: string;
  room: string;
  /** 예정 시각 (HH:MM, 표시용) */
  scheduledAt: string;
  durationMin: number;
  examinees: number;
  /** 기준 수집 시간. 실제 운영은 config.baselineSec(5분), 시연에서는 짧게 줄일 수 있다 */
  baselineSec: number;
};

export type ReviewResult = 'ok' | 'watch' | 'action';

/** 로그가 뜻하는 일 (화면 상태 계산용). SPEC 6장의 LogEntry에 더한 칸 */
export type LogCode =
  | 'exam_start' | 'exam_end' | 'approve' | 'partial'
  | 'signal_repeat' | 'signal_lost' | 'review'
  | 'left' | 'returned' | 'return_ack' | 'auto_register'
  | 'exc_delay' | 'exc_correction' | 'exc_toilet' | 'exc_sick' | 'exc_late' | 'exc_extend'
  | 'exc_camera' | 'exc_halt' | 'exc_resume' | 'exc_other'
  | 'live_view' | 'patrol_on' | 'patrol_off' | 'camera_on' | 'camera_off';

export type LogEntry = {
  id: string;
  /** 시험 시작 기준 ms (시작 전은 음수) */
  at: number;
  seatId?: string;
  kind: 'signal' | 'review' | 'exception' | 'seat' | 'camera' | 'live_view' | 'system';
  text: string;
  status?: 'pending' | 'reviewed';
  result?: ReviewResult;
  memo?: string;
  code: LogCode;
  /** 신호 로그와 확인 로그를 잇는 id */
  signalId?: string;
  minutes?: number;
  /** 신호 상세 (팝업·궤적 그래프용, 좌표에서 계산한 숫자만) */
  signal?: { type: 'repeat' | 'camera_lost'; group?: Group; count?: number; firstAt: number; centroid?: number[] };
};

export const RESULT_TEXT: Record<ReviewResult, string> = { ok: '이상 없음', watch: '주의', action: '조치' };

export type SeatMode = 'normal' | 'away' | 'ended' | 'direct';

export type SeatView = {
  seatId: string;
  partial: boolean;
  mode: SeatMode;
  /** 확인하지 않은 신호 id */
  pending: string[];
  /** 확인 결과 주의·조치가 있었는지 */
  watch: boolean;
  action: boolean;
  /** 확인하지 않은 카메라 가림 신호가 있는지 */
  lost: boolean;
  late: boolean;
  awaitingReturnAck: boolean;
  extendMin: number;
  /** 카메라 기기와 연결이 끊겨 신호를 받을 수 없음 (단계 7) */
  disconnected: boolean;
};

/** 시각 t(시험 시작 기준 ms)까지의 로그로 좌석 표시 상태를 계산한다. 리뷰 로그가 신호보다 나중에 와도 된다. */
export function seatViewsAt(seatIds: string[], logs: LogEntry[], t: number = Infinity): Record<string, SeatView> {
  const v: Record<string, SeatView> = {};
  for (const id of seatIds) {
    v[id] = { seatId: id, partial: false, mode: 'normal', pending: [], watch: false, action: false, lost: false, late: false, awaitingReturnAck: false, extendMin: 0, disconnected: false };
  }
  const lostIds = new Map<string, string>(); // signalId → seatId
  for (const l of [...logs].sort((a, b) => a.at - b.at)) {
    if (l.at > t) break;
    // 카메라 연결 끊김·다시 연결은 좌석 전체에 적용
    if (l.code === 'camera_off' || l.code === 'camera_on') {
      for (const x of Object.values(v)) x.disconnected = l.code === 'camera_off';
      continue;
    }
    const s = l.seatId ? v[l.seatId] : undefined;
    if (!s) continue;
    switch (l.code) {
      case 'partial': s.partial = true; break;
      case 'signal_repeat': if (l.signalId) s.pending.push(l.signalId); break;
      case 'signal_lost':
        if (l.signalId) {
          s.pending.push(l.signalId);
          lostIds.set(l.signalId, s.seatId);
        }
        s.lost = true;
        break;
      case 'review':
        s.pending = s.pending.filter((p) => p !== l.signalId);
        if (l.signalId && lostIds.has(l.signalId)) s.lost = [...lostIds].some(([id, seat]) => seat === s.seatId && s.pending.includes(id));
        if (l.result === 'watch') s.watch = true;
        if (l.result === 'action') s.action = true;
        break;
      case 'left': case 'exc_toilet': s.mode = 'away'; s.awaitingReturnAck = false; break;
      case 'returned': s.mode = 'normal'; s.awaitingReturnAck = true; break;
      case 'return_ack': s.awaitingReturnAck = false; break;
      case 'exc_sick': s.mode = 'ended'; break;
      case 'exc_camera': s.mode = 'direct'; break;
      case 'exc_late': s.late = true; s.mode = 'normal'; break;
      case 'auto_register': s.mode = 'normal'; break;
      case 'exc_extend': s.extendMin += l.minutes ?? 0; break;
      default: break;
    }
  }
  return v;
}

/** 좌석 지도 색 (정상 / 부분 감시·일시 중지 점선 / 의심 신호 주황 / 카메라 끊김 빨강, SPEC 5.2) */
export function seatTone(s: SeatView, occludedNow = false): { tone: 'normal' | 'dashed' | 'signal' | 'lost'; label: string } {
  if (s.disconnected && s.mode !== 'ended' && s.mode !== 'direct') return { tone: 'lost', label: '카메라 연결 끊김' };
  if (s.lost) return { tone: 'lost', label: '카메라 가림 확인 필요' };
  if (s.pending.length) return { tone: 'signal', label: '의심 신호 확인 필요' };
  if (s.mode === 'away') return { tone: 'dashed', label: '자리 비움' };
  if (s.mode === 'ended') return { tone: 'dashed', label: '감시 종료' };
  if (s.mode === 'direct') return { tone: 'dashed', label: '직접 감독' };
  if (occludedNow) return { tone: 'dashed', label: '가려짐' };
  if (s.awaitingReturnAck) return { tone: 'dashed', label: '복귀 확인 필요' };
  if (s.partial) return { tone: 'dashed', label: '부분 감시' };
  if (s.action) return { tone: 'normal', label: '조치함' };
  if (s.watch) return { tone: 'normal', label: '주의' };
  return { tone: 'normal', label: '정상' };
}

/** 시험 시간. 시각은 performance.now 기준 ms. 정지(정전 등) 동안은 시간을 세지 않는다. */
export type ExamClock = {
  startedAt: number | null;
  durationMin: number;
  extendMin: number;
  pausedTotal: number;
  pausedSince: number | null;
  endedAt: number | null;
};

export function newClock(durationMin: number): ExamClock {
  return { startedAt: null, durationMin, extendMin: 0, pausedTotal: 0, pausedSince: null, endedAt: null };
}

/** 정지 시간을 뺀 경과 시간(ms) */
export function elapsedMs(c: ExamClock, now: number): number {
  if (c.startedAt === null) return 0;
  const end = c.endedAt ?? now;
  const pausing = c.pausedSince !== null ? end - c.pausedSince : 0;
  return Math.max(0, end - c.startedAt - c.pausedTotal - pausing);
}

export function remainingMs(c: ExamClock, now: number, seatExtendMin = 0): number {
  return (c.durationMin + c.extendMin + seatExtendMin) * 60_000 - elapsedMs(c, now);
}

export function pauseClock(c: ExamClock, now: number): ExamClock {
  return c.pausedSince !== null ? c : { ...c, pausedSince: now };
}

export function resumeClock(c: ExamClock, now: number): ExamClock {
  return c.pausedSince === null ? c : { ...c, pausedTotal: c.pausedTotal + (now - c.pausedSince), pausedSince: null };
}

export function formatClock(ms: number): string {
  const neg = ms < 0;
  const s = Math.floor(Math.abs(ms) / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${neg ? '-' : ''}${h ? `${h}:` : ''}${p(m)}:${p(ss)}`;
}

/**
 * 신호 중심 벡터에서 궤적 그래프용 (x, y) 점을 꺼낸다. 팔은 손목, 머리는 코.
 * 벡터는 축마다 L개씩 이어 붙인 모양이며, 정규화돼 있어 크기는 상대값이다 (좌표에서 계산한 숫자만).
 */
export function centroidPath(group: Group, centroid: number[], c: Config = config): { x: number; y: number }[] {
  const names = FEATURE_NAMES[group];
  const drop = c.vectorUseSpeed ? [] : SPEED_AXES[group];
  const axes = names.map((_, i) => i).filter((i) => !drop.includes(i));
  const want = group === 'head' ? [0, 1] : [2, 3];
  const L = c.resampleLength;
  const [ix, iy] = want.map((w) => axes.indexOf(w));
  if (ix === undefined || iy === undefined || ix < 0 || iy < 0 || centroid.length < (Math.max(ix, iy) + 1) * L) return [];
  return Array.from({ length: L }, (_, k) => ({ x: centroid[ix * L + k]!, y: centroid[iy * L + k]! }));
}

let seq = 0;
export function logId(): string {
  return `log-${Date.now().toString(36)}-${(++seq).toString(36)}`;
}

/** 로그 CSV (보고서 내려받기). 영상·좌표 없이 로그 칸만 */
export function logsCsv(info: ExamInfo, logs: LogEntry[]): string {
  const cell = (v: unknown) => {
    const s = String(v ?? '');
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const rows: unknown[][] = [
    ['과목', info.subject, '강의실', info.room, '응시 인원', info.examinees],
    [],
    ['시험 시작 기준(초)', '좌석', '종류', '내용', '상태', '확인 결과', '메모'],
    ...[...logs].sort((a, b) => a.at - b.at).map((l) => [
      (l.at / 1000).toFixed(1), l.seatId ?? '', l.kind, l.text,
      l.status === 'pending' ? '확인 전' : l.status === 'reviewed' ? '확인함' : '',
      l.result ? RESULT_TEXT[l.result] : '', l.memo ?? '',
    ]),
  ];
  return '﻿' + rows.map((r) => r.map(cell).join(',')).join('\n');
}
