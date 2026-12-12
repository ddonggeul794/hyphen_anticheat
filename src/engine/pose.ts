// MediaPipe PoseLandmarker 초기화와 프레임 처리.
// 영상 프레임은 detectForVideo에 넘기기만 하고 어디에도 저장하지 않는다. 결과는 좌표(PoseFrame)뿐이다.

import { FilesetResolver, PoseLandmarker, type NormalizedLandmark } from '@mediapipe/tasks-vision';
import { config, landmarkIndices, type Config } from './config';
import type { Point, Pose, PoseFrame } from './types';

/** MediaPipe 결과(사람별 33개 관절)에서 config의 관절만 골라 PoseFrame으로 만든다. */
export function toPoseFrame(raw: NormalizedLandmark[][], t: number, indices: number[] = landmarkIndices()): PoseFrame {
  const poses: Pose[] = raw.map((lms) => {
    const landmarks: Record<number, Point> = {};
    for (const i of indices) {
      const p = lms[i];
      if (p) landmarks[i] = { x: p.x, y: p.y, z: p.z, visibility: p.visibility ?? 0 };
    }
    return { landmarks };
  });
  return { t, poses };
}

/** visibility가 기준 이상인지 */
export function isVisible(p: Point | undefined, c: Config = config): p is Point {
  return p !== undefined && p.visibility >= c.visibilityMin;
}

/** 기준 이상으로 보이는 관절 수 */
export function visibleCount(pose: Pose, c: Config = config): number {
  return landmarkIndices(c).filter((i) => isVisible(pose.landmarks[i], c)).length;
}

/** 그릴 선 목록. 양 끝 관절이 모두 config 관절 목록에 있는 선만 남긴다. */
export function skeletonEdges(c: Config = config): [number, number][] {
  const set = new Set(landmarkIndices(c));
  return c.skeleton.filter(([a, b]) => set.has(a) && set.has(b)).map(([a, b]) => [a, b]);
}

export type Delegate = 'GPU' | 'CPU';

export type PoseDetector = {
  /** 비디오의 현재 프레임을 처리한다. t는 단조 증가하는 ms (performance.now 등). */
  detect(video: HTMLVideoElement, t: number): PoseFrame;
  close(): void;
  delegate: Delegate;
  model: string;
};

/**
 * PoseLandmarker를 만든다. 모델과 wasm은 public/models/에서 직접 읽는다 (CDN 사용 안 함).
 * GPU 초기화에 실패하면 CPU로 다시 시도한다.
 */
export async function createPoseDetector(opts: {
  baseUrl: string;
  model?: string;
  delegate?: Delegate;
  c?: Config;
}): Promise<PoseDetector> {
  const c = opts.c ?? config;
  const model = opts.model ?? c.model.pose;
  const fileset = await FilesetResolver.forVisionTasks(`${opts.baseUrl}models/${c.model.wasmDir}`);

  const make = (delegate: Delegate) =>
    PoseLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: `${opts.baseUrl}models/${model}`, delegate },
      runningMode: 'VIDEO',
      numPoses: c.numPoses,
      ...c.detection,
      outputSegmentationMasks: false,
    });

  let delegate: Delegate = opts.delegate ?? c.model.delegate;
  let landmarker: PoseLandmarker;
  try {
    landmarker = await make(delegate);
  } catch (e) {
    if (delegate === 'CPU') throw e;
    console.warn('GPU 초기화 실패, CPU로 다시 시도합니다.', e);
    delegate = 'CPU';
    landmarker = await make(delegate);
  }

  const indices = landmarkIndices(c);
  let lastT = -1;
  return {
    delegate,
    model,
    detect(video, t) {
      // VIDEO 모드는 타임스탬프가 반드시 증가해야 한다.
      const ts = t > lastT ? t : lastT + 1;
      lastT = ts;
      const result = landmarker.detectForVideo(video, ts);
      return toPoseFrame(result.landmarks, ts, indices);
    },
    close() {
      landmarker.close();
    },
  };
}
