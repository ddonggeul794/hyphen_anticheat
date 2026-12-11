// 감지 엔진의 모든 기준값과 관절 목록. 다른 파일에 기준값을 하드코딩하지 않는다.
// "초기 추정"은 근거 없이 정한 출발값이고, "가상 실험값"은 가상 실험에서 정한 값이다. 둘 다 단계 5에서 조정한다.
// 관절 인덱스는 MediaPipe Pose 기준이며 left/right는 사람 기준이다.

export const config = {
  landmarks: { head: [0, 7, 8], leftArm: [11, 13, 15, 19], rightArm: [12, 14, 16, 20] },
  useHandLandmarker: false,
  useZ: false,
  numPoses: 4, // 시연 인원에 맞춤. 많이 늘리면 느려짐
  visibilityMin: 0.5, // 초기 추정
  smoothing: { type: 'savgol', window: 7, order: 2 }, // 초기 추정. window는 프레임 수(홀수)라 FPS가 낮으면 시간으로는 길어진다
  // 속도 단위: 어깨너비/초. startSpeed를 넘으면 동작 시작, endSpeed 아래로 endHoldFrames 프레임 유지되면 끝.
  // 속도 기준: 노트북 웹캠 직접 확인(2026-12-11, 약 4fps, 떨림 제거 창 7)에서 가만히 있을 때 약 0.10,
  // 진동할 때 0.15~0.30, 심하게 요동칠 때 0.45~0.55까지 올라가 endSpeed를 그 위인 0.6으로 정했다.
  // startSpeed 1.0은 안경 만지기가 잘리는 것까지 확인. 단계 5 녹화로 다시 조정한다.
  segment: { startSpeed: 1.0, endSpeed: 0.6, endHoldFrames: 3, minSec: 0.3, maxSec: 4 },
  resampleLength: 20, // 초기 추정
  // 벡터 정규화 방식.
  // 'global' = 이어 붙인 뒤 전체 z-정규화 (SPEC 3.6 원안). 축마다 평균 높이(자세)가 달라 자세가 유사도를 좌우한다.
  //   합성 실험에서 필기와 옆으로 손 뻗기를 같은 묶음으로 묶었다.
  // 'axisCenter' = 축마다 평균을 빼서 자세를 없앤 뒤 전체 표준편차로 나눔. 합성 실험에서 세 동작을 모두 나눴다.
  // 합성 실험 결과일 뿐이라 단계 5에서 실측으로 다시 정한다.
  vectorNorm: 'axisCenter' as 'global' | 'axisCenter',
  // 손목 속도 축을 벡터에 넣을지. 넣으면 같은 동작을 느리게 했을 때 유사도가 떨어진다
  // (합성 실험: 2배 느린 같은 동작 0.83 → 빼면 0.97). 속도는 동작 자르기에는 그대로 쓴다.
  vectorUseSpeed: false,
  similarity: 0.8, // 가상 실험값
  minRepeats: 5, // 가상 실험값
  commonRatio: 0.1, // 가상 실험값
  tremorCV: 0.15, // 초기 추정
  baselineSec: 300,
  occlusionAlertSec: 10, // 초기 추정

  // 특징값 계산에 쓰는 관절의 역할. 값은 모두 landmarks 안에 있어야 한다.
  // HandLandmarker를 켜면 leftIndex/rightIndex가 손 모델의 검지 끝으로 바뀐다.
  roles: {
    nose: 0, leftEar: 7, rightEar: 8,
    leftShoulder: 11, rightShoulder: 12,
    leftElbow: 13, rightElbow: 14,
    leftWrist: 15, rightWrist: 16,
    leftIndex: 19, rightIndex: 20,
  },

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

export const GROUPS = ['head', 'leftArm', 'rightArm'] as const satisfies readonly LandmarkGroup[];
