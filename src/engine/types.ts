// 엔진 공통 타입. 좌표는 모두 정규화 좌표(0~1)이며 left/right는 사람 기준이다.

/** 관절 하나의 좌표. z는 카메라 1대에서 부정확해 config.useZ가 false면 쓰지 않는다. */
export type Point = { x: number; y: number; z: number; visibility: number };

/** 한 사람의 관절. 키는 MediaPipe Pose 인덱스이며 config의 관절만 담는다. */
export type Pose = { landmarks: Record<number, Point> };

/** 한 프레임의 처리 결과. 영상은 담지 않고 좌표만 담는다. */
export type PoseFrame = { t: number; poses: Pose[] };

/** 정규화된 좌표 (원점 = 양 어깨 중점, 단위 = 어깨너비, 가로세로 비율 보정). 결측이면 null. */
export type Vec2 = { x: number; y: number };

/** 정규화된 한 사람. 키는 MediaPipe Pose 인덱스. 어깨가 안 보이면 프레임 전체가 결측이다. */
export type NormPose = { t: number; points: Record<number, Vec2 | null> };

export type Group = 'head' | 'leftArm' | 'rightArm';

/** 잘린 동작 하나. frames는 동작 구간의 특징값 시계열 (좌표에서 계산한 숫자만). */
export type Segment = {
  group: Group;
  startT: number;
  endT: number;
  frames: { t: number; features: number[] }[];
};

/** 의심 신호 (SPEC 3.9). 판정이 아니라 "확인 필요" 표시다. 좌표에서 계산한 숫자만 담는다. */
export type Signal = {
  id: string;
  seatId: string;
  type: 'repeat' | 'camera_lost';
  group?: Group;
  count?: number; // 반복 횟수
  firstAt: number; // 시험 시작 기준 ms
  lastAt: number;
  centroid?: number[]; // 궤적 그래프용 (좌표만)
  cameraIds: string[];
};
