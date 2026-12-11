// 엔진 공통 타입. 좌표는 모두 정규화 좌표(0~1)이며 left/right는 사람 기준이다.

/** 관절 하나의 좌표. z는 카메라 1대에서 부정확해 config.useZ가 false면 쓰지 않는다. */
export type Point = { x: number; y: number; z: number; visibility: number };

/** 한 사람의 관절. 키는 MediaPipe Pose 인덱스이며 config의 관절만 담는다. */
export type Pose = { landmarks: Record<number, Point> };

/** 한 프레임의 처리 결과. 영상은 담지 않고 좌표만 담는다. */
export type PoseFrame = { t: number; poses: Pose[] };
