// 감지 엔진의 모든 기준값과 관절 목록. 다른 파일에 기준값을 하드코딩하지 않는다.
// "초기 추정"은 근거 없이 정한 출발값이고, "가상 실험값"은 가상 실험에서 정한 값이다. 둘 다 단계 5에서 조정한다.
// 관절 인덱스는 MediaPipe Pose 기준이며 left/right는 사람 기준이다.

export const config = {
  landmarks: { head: [0, 7, 8], leftArm: [11, 13, 15, 19], rightArm: [12, 14, 16, 20] },
  useHandLandmarker: false,
  useZ: false,
  numPoses: 4, // 시연 인원에 맞춤. 많이 늘리면 느려짐
  visibilityMin: 0.5, // 초기 추정
  smoothing: { type: 'savgol', window: 7, order: 2 }, // 초기 추정
  segment: { startSpeed: 0, endSpeed: 0, endHoldFrames: 3, minSec: 0.3, maxSec: 4 }, // 속도 기준은 단계 2에서 정함
  resampleLength: 20, // 초기 추정
  similarity: 0.8, // 가상 실험값
  minRepeats: 5, // 가상 실험값
  commonRatio: 0.1, // 가상 실험값
  tremorCV: 0.15, // 초기 추정
  baselineSec: 300,
  occlusionAlertSec: 10, // 초기 추정

  // 관절을 잇는 선 (그리기용). 양 끝이 landmarks에 없으면 그리지 않는다.
  skeleton: [
    [7, 0], [0, 8], // 귀-코-귀
    [11, 12], // 어깨-어깨
    [11, 13], [13, 15], [15, 19], // 왼팔
    [12, 14], [14, 16], [16, 20], // 오른팔
  ] as [number, number][],

  // 모델 파일 (public/models/ 아래, 버전은 public/models/VERSION.json)
  model: { pose: 'pose_landmarker_lite.task', wasmDir: 'wasm', delegate: 'GPU' as 'GPU' | 'CPU' },
};

export type Config = typeof config;
export type LandmarkGroup = keyof Config['landmarks'];

/** 설정에 들어 있는 관절 인덱스 전체 (중복 없음, 오름차순) */
export function landmarkIndices(c: Config = config): number[] {
  return [...new Set(Object.values(c.landmarks).flat())].sort((a, b) => a - b);
}

/** 축 수 = 관절 수 × 좌표 수 (x, y, 그리고 useZ면 z) */
export function axisCount(c: Config = config): number {
  return landmarkIndices(c).length * (c.useZ ? 3 : 2);
}
