// 녹화 파일 평가 (개발 빌드 전용, SPEC 4장).
// 녹화한 좌표를 지금 기준값으로 처음부터 다시 분석하고, 신호가 난 시각을 정답 구간과 비교한다.
// - 감지: 정답 구간 [시작 - 허용, 끝 + 허용] 안에 같은 좌석 신호(새로 남 또는 반복 추가)가 있으면 감지
// - 오탐: 어느 정답 구간(± 허용)에도 들지 않는 시각에 새로 난 신호
// - 기준 수집 중의 정답 구간은 세지 않는다 (시험 중만 평가)
// 이 결과만 정확도 수치로 쓴다 (CLAUDE.md 원칙 5).

import type { Config } from '../engine/config';
import { SessionAnalyzer, splitByPhase, type EmittedSegment } from '../engine/session';
import { signalTimeline, type SignalEvent } from '../engine/signals';
import type { Label, Recording } from './recording';

export type LabelResult = { label: Label; detected: boolean; delaySec: number | null };
export type EventResult = SignalEvent & { matched: boolean };

export type EvalSummary = {
  labels: number;
  detected: number;
  /** 새로 난 신호 수 */
  signals: number;
  falsePositives: number;
  examSec: number;
  delaySum: number;
};

export type EvalResult = {
  labels: LabelResult[];
  events: EventResult[];
  summary: EvalSummary;
  baselineSegments: number;
  examSegments: number;
};

/** 신호 시각과 정답 구간을 비교한다 (순수 함수). window = 평가할 시험 구간. */
export function scoreEvents(
  labels: Label[],
  events: SignalEvent[],
  window: { start: number; end: number },
  toleranceSec: number,
): Omit<EvalResult, 'baselineSegments' | 'examSegments'> {
  const tol = toleranceSec * 1000;
  const inExam = labels.filter((l) => l.endT >= window.start && l.startT <= window.end);
  const near = (e: SignalEvent, l: Label) => e.seatId === l.seatId && e.t >= l.startT - tol && e.t <= l.endT + tol;

  const labelResults: LabelResult[] = inExam.map((l) => {
    const hits = events.filter((e) => near(e, l)).map((e) => e.t);
    const first = hits.length ? Math.min(...hits) : null;
    return { label: l, detected: first !== null, delaySec: first === null ? null : (first - l.startT) / 1000 };
  });
  const eventResults: EventResult[] = events.map((e) => ({ ...e, matched: inExam.some((l) => near(e, l)) }));
  const firsts = eventResults.filter((e) => e.first);
  return {
    labels: labelResults,
    events: eventResults,
    summary: {
      labels: labelResults.length,
      detected: labelResults.filter((l) => l.detected).length,
      signals: firsts.length,
      falsePositives: firsts.filter((e) => !e.matched).length,
      examSec: Math.max(0, window.end - window.start) / 1000,
      delaySum: labelResults.reduce((s, l) => s + (l.delaySec !== null ? Math.max(0, l.delaySec) : 0), 0),
    },
  };
}

/** 녹화 좌표를 분석기에 다시 넣어 잘린 동작을 얻는다 */
export function replaySegments(rec: Recording, c: Config): EmittedSegment[] {
  const a = new SessionAnalyzer(rec.setup, c);
  a.phase = rec.phase;
  const aspect = rec.video.width / rec.video.height;
  const out: EmittedSegment[] = [];
  for (const f of rec.frames) out.push(...a.push(f, aspect).segments);
  return out;
}

export function evaluateRecording(rec: Recording, c: Config): EvalResult {
  const segs = replaySegments(rec, c);
  const { baseline, exam } = splitByPhase(segs, rec.phase);
  const reg = Object.keys(rec.setup.anchors);
  const seatIds = reg.length ? reg : rec.setup.seats.map((s) => s.id);
  const events = signalTimeline({ baseline, exam: exam.map((e) => ({ ...e, t: e.item.emittedAt })), seatIds }, c);
  const first = rec.frames[0]?.t ?? 0;
  const last = rec.frames[rec.frames.length - 1]?.t ?? 0;
  const start = rec.phase.baselineStartT === null ? first : (rec.phase.examStartT ?? last);
  return {
    ...scoreEvents(rec.labels, events, { start: Math.max(first, start), end: last }, c.eval.toleranceSec),
    baselineSegments: baseline.length,
    examSegments: exam.length,
  };
}

export function sumSummaries(list: EvalSummary[]): EvalSummary {
  return list.reduce(
    (a, b) => ({
      labels: a.labels + b.labels,
      detected: a.detected + b.detected,
      signals: a.signals + b.signals,
      falsePositives: a.falsePositives + b.falsePositives,
      examSec: a.examSec + b.examSec,
      delaySum: a.delaySum + b.delaySum,
    }),
    { labels: 0, detected: 0, signals: 0, falsePositives: 0, examSec: 0, delaySum: 0 },
  );
}

const csvCell = (v: unknown) => {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** 평가 결과 CSV. 파일별 요약 + 정답 구간 + 신호 행, 마지막에 기준값 */
export function resultsCsv(items: { rec: Recording; result: EvalResult }[], c: Config): string {
  const rows: unknown[][] = [['종류', '파일', '좌석', '시작(초)', '끝(초)', '부위', '횟수', '결과', '지연(초)', '비고']];
  const sec = (ms: number) => (ms / 1000).toFixed(2);
  for (const { rec, result } of items) {
    const s = result.summary;
    rows.push([
      '요약', rec.name, '', '', sec(s.examSec * 1000), '', '',
      `정답 ${s.labels} 감지 ${s.detected} 신호 ${s.signals} 오탐 ${s.falsePositives}`,
      s.detected ? (s.delaySum / s.detected).toFixed(2) : '', rec.note,
    ]);
    for (const l of result.labels) {
      rows.push(['정답', rec.name, l.label.seatId, sec(l.label.startT), sec(l.label.endT), '', '', l.detected ? '감지' : '놓침', l.delaySec?.toFixed(2) ?? '', l.label.note ?? '']);
    }
    for (const e of result.events) {
      rows.push(['신호', rec.name, e.seatId, sec(e.t), '', e.group ?? '', e.count, e.matched ? '정답 구간' : e.first ? '오탐' : '정답 밖 반복 추가', '', e.first ? '새로 남' : '반복 추가']);
    }
  }
  rows.push([]);
  rows.push(['기준값', JSON.stringify(c)]);
  return '﻿' + rows.map((r) => r.map(csvCell).join(',')).join('\n');
}
