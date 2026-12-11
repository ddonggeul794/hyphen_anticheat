// 좌표 녹화 파일 (개발 빌드 전용). 영상은 담지 않고 관절 좌표와 정답 구간, 좌석 설정만 담는다.
// 저장하는 파일은 팀원 본인 촬영분만 쓴다 (SPEC 4장).

import type { Config } from '../engine/config';
import type { Phase, SessionSetup } from '../engine/session';
import type { Point, PoseFrame } from '../engine/types';

export const RECORDING_FORMAT = 'anticheat-coords';
export const RECORDING_VERSION = 1;

/** 정답 구간: 이 좌석이 이 시간 동안 "지금 동작함" (Space로 시작·끝 표시) */
export type Label = { seatId: string; startT: number; endT: number; note?: string };

/** 메모리 안의 녹화. 시각은 모두 녹화 시작 기준 ms. */
export type Recording = {
  name: string;
  note: string;
  createdAt: string;
  video: { width: number; height: number };
  model: string;
  /** 녹화할 때의 기준값 (참고용. 평가는 지금 슬라이더 값으로 한다) */
  config: Config;
  setup: SessionSetup;
  phase: Phase;
  frames: PoseFrame[];
  labels: Label[];
};

/** 파일 안의 모양: 관절 순서를 한 번 적고, 사람마다 [x, y, z, visibility]를 관절 순서대로 이어 붙인다. */
type RecordingFile = Omit<Recording, 'name' | 'frames'> & {
  format: typeof RECORDING_FORMAT;
  version: number;
  landmarkIndices: number[];
  frames: [number, number[][]][];
};

const r4 = (v: number) => Math.round(v * 1e4) / 1e4;

export function encodeRecording(rec: Recording, landmarkIndices: number[]): string {
  const file: RecordingFile = {
    format: RECORDING_FORMAT,
    version: RECORDING_VERSION,
    note: rec.note,
    createdAt: rec.createdAt,
    video: rec.video,
    model: rec.model,
    config: rec.config,
    setup: rec.setup,
    phase: rec.phase,
    labels: rec.labels,
    landmarkIndices,
    frames: rec.frames.map((f) => [
      Math.round(f.t),
      f.poses.map((p) =>
        landmarkIndices.flatMap((i) => {
          const q = p.landmarks[i];
          return q ? [r4(q.x), r4(q.y), r4(q.z), r4(q.visibility)] : [0, 0, 0, 0];
        }),
      ),
    ]),
  };
  return JSON.stringify(file);
}

export function decodeRecording(text: string, name: string): Recording {
  const f = JSON.parse(text) as RecordingFile;
  if (f.format !== RECORDING_FORMAT) throw new Error('좌표 녹화 파일이 아닙니다');
  if (f.version !== RECORDING_VERSION) throw new Error(`지원하지 않는 버전: ${f.version}`);
  const idx = f.landmarkIndices;
  return {
    name,
    note: f.note ?? '',
    createdAt: f.createdAt,
    video: f.video,
    model: f.model,
    config: f.config,
    setup: { seats: f.setup?.seats ?? [], zones: f.setup?.zones ?? [], anchors: f.setup?.anchors ?? {} },
    phase: f.phase ?? { baselineStartT: null, examStartT: null },
    labels: f.labels ?? [],
    frames: f.frames.map(([t, poses]) => ({
      t,
      poses: poses.map((flat) => {
        const landmarks: Record<number, Point> = {};
        idx.forEach((li, k) => {
          landmarks[li] = { x: flat[4 * k]!, y: flat[4 * k + 1]!, z: flat[4 * k + 2]!, visibility: flat[4 * k + 3]! };
        });
        return { landmarks };
      }),
    })),
  };
}

export function recordingDurationMs(rec: Recording): number {
  const f = rec.frames;
  return f.length ? f[f.length - 1]!.t - f[0]!.t : 0;
}
