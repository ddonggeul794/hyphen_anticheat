import { describe, expect, it } from 'vitest';
import { config, landmarkIndices } from '../engine/config';
import type { SignalEvent } from '../engine/signals';
import { synthFrames, times } from '../engine/testFrames';
import { evaluateRecording, replaySegments, resultsCsv, scoreEvents } from './evaluate';
import { decodeRecording, encodeRecording, type Recording } from './recording';

const WHOLE = { id: 'seat-1', rect: { x: 0, y: 0, w: 1, h: 1 } };

function rec(partial: Partial<Recording> & Pick<Recording, 'frames'>): Recording {
  return {
    name: 'test.json',
    note: '',
    createdAt: '2026-12-11T00:00:00Z',
    video: { width: 640, height: 480 },
    model: 'pose_landmarker_lite.task',
    config,
    setup: { seats: [WHOLE], zones: [], anchors: {} },
    phase: { baselineStartT: null, examStartT: null },
    labels: [],
    ...partial,
  };
}

const ev = (t: number, first: boolean, seatId = 'seat-1'): SignalEvent =>
  ({ t, seatId, group: 'rightArm', signalId: `s-${seatId}`, count: 5, first });

describe('scoreEvents', () => {
  const labels = [{ seatId: 'seat-1', startT: 10_000, endT: 30_000 }];
  const win = { start: 0, end: 60_000 };

  it('정답 구간 ± 허용 안의 신호는 감지, 밖에서 새로 난 신호는 오탐', () => {
    const r = scoreEvents(labels, [ev(31_500, true), ev(45_000, true, 'seat-2')], win, 2);
    expect(r.summary).toMatchObject({ labels: 1, detected: 1, signals: 2, falsePositives: 1 });
    expect(r.labels[0]!.delaySec).toBe(21.5);
  });

  it('다른 좌석 신호나 허용 밖 신호로는 감지되지 않는다', () => {
    const r = scoreEvents(labels, [ev(20_000, true, 'seat-2'), ev(32_500, true)], win, 2);
    expect(r.summary.detected).toBe(0);
    expect(r.summary.falsePositives).toBe(2);
  });

  it('반복 추가는 감지에는 쓰지만 오탐으로 세지 않는다', () => {
    const r = scoreEvents(labels, [ev(5_000, true), ev(20_000, false)], win, 2);
    expect(r.summary).toMatchObject({ detected: 1, signals: 1, falsePositives: 1 });
  });

  it('시험 구간 밖(기준 수집 중) 정답은 세지 않는다', () => {
    expect(scoreEvents(labels, [], { start: 40_000, end: 60_000 }, 2).summary.labels).toBe(0);
  });
});

describe('녹화 파일', () => {
  it('저장하고 다시 읽으면 좌표가 (소수 4자리까지) 같다', () => {
    const r = rec({ frames: synthFrames({ durSec: 1, fps: 10, people: [{ dx: 0, script: [] }] }), labels: [{ seatId: 'seat-1', startT: 0, endT: 500 }] });
    const back = decodeRecording(encodeRecording(r, landmarkIndices()), 'x.json');
    expect(back.frames).toHaveLength(r.frames.length);
    expect(back.frames[3]!.poses[0]!.landmarks[16]!.y).toBeCloseTo(r.frames[3]!.poses[0]!.landmarks[16]!.y, 4);
    expect(back.labels).toEqual(r.labels);
    expect(back.setup.seats).toEqual([WHOLE]);
  });

  it('다른 파일은 거부한다', () => {
    expect(() => decodeRecording('{"format":"x"}', 'x.json')).toThrow();
  });
});

// 합성 프레임으로 녹화 → 재분석 → 평가 전체를 확인한다 (실제 카메라 정확도가 아니다).
describe('evaluateRecording (합성 프레임)', () => {
  it('합성 동작이 실제로 동작으로 잘린다', () => {
    const frames = synthFrames({ durSec: 20, fps: 10, people: [{ dx: 0, script: times(2, 4, 4, 'glasses') }] });
    const segs = replaySegments(rec({ frames }), config);
    expect(segs.length).toBeGreaterThanOrEqual(4);
    expect(segs.every((s) => s.group === 'rightArm')).toBe(true);
  });

  it('처음 하는 반복은 감지, 가만히 있는 구간에는 신호 없음', () => {
    const frames = synthFrames({ durSec: 60, fps: 10, people: [{ dx: 0, script: times(20, 7, 5, 'glasses') }] });
    const r = evaluateRecording(rec({ frames, labels: [{ seatId: 'seat-1', startT: 19_000, endT: 56_000 }] }), config);
    expect(r.summary).toMatchObject({ labels: 1, detected: 1, falsePositives: 0 });
  });

  it('기준 수집을 켜면: 기준 수집 때 한 동작은 시험 중 반복해도 신호가 없다', () => {
    const frames = synthFrames({
      durSec: 80, fps: 10,
      people: [{ dx: 0, script: [...times(3, 2, 6, 'glasses'), ...times(30, 7, 5, 'glasses')] }],
    });
    const r = evaluateRecording(rec({ frames, phase: { baselineStartT: 0, examStartT: 20_000 } }), { ...config, baselineEnabled: true });
    expect(r.baselineSegments).toBeGreaterThan(0);
    expect(r.summary.signals).toBe(0);
  });

  it('CSV에 요약·정답·신호 행이 들어간다', () => {
    const frames = synthFrames({ durSec: 60, fps: 10, people: [{ dx: 0, script: times(20, 7, 5, 'glasses') }] });
    const r0 = rec({ frames, labels: [{ seatId: 'seat-1', startT: 19_000, endT: 56_000 }] });
    const csv = resultsCsv([{ rec: r0, result: evaluateRecording(r0, config) }], config);
    expect(csv).toContain('요약,test.json');
    expect(csv).toContain('정답,test.json,seat-1');
    expect(csv).toContain('신호,test.json,seat-1');
  });
});
