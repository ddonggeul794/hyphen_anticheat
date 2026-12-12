// 감지 엔진의 모든 기준값과 관절 목록. 다른 파일에 기준값을 하드코딩하지 않는다.
// "초기 추정"은 근거 없이 정한 출발값이고, "가상 실험값"은 가상 실험에서 정한 값이다. 둘 다 단계 5에서 조정한다.
// 관절 인덱스는 MediaPipe Pose 기준이며 left/right는 사람 기준이다.

export const config = {
  landmarks: { head: [0, 7, 8], leftArm: [11, 13, 15, 19], rightArm: [12, 14, 16, 20] },
  useHandLandmarker: false,
  useZ: false,
  numPoses: 8, // 한 화면에서 찾는 최대 인원. 2026-12-12 4 → 8 (교실 테스트에서 사람을 너무 못 찾음). 많이 늘리면 느려짐
  // 사람 찾기 기준 (MediaPipe 기본 0.5). 앉아 있거나 일부가 가려진 사람을 더 찾도록 낮춤 (2026-12-12, 관절이 더 흔들릴 수 있음)
  detection: { minPoseDetectionConfidence: 0.3, minPosePresenceConfidence: 0.3, minTrackingConfidence: 0.3 },
  // 승인 때 이 시간 안의 최근 프레임에서 한 번이라도 잡힌 사람을 등록 (한 장면만 보면 잠깐 놓친 좌석이 미등록됨)
  registerLookbackSec: 2,
  // 시험 중 미등록 좌석에 사람이 이 시간 이상 계속 앉아 있으면 자동 등록하고 감시 시작 (승인 때 못 찾은 학생). 서 있거나 이동하는 사람은 세지 않음
  autoRegisterSec: 5,
  visibilityMin: 0.5, // 초기 추정
  // 사람-좌석 맞추기에만 쓰는 어깨 보임 기준. 측면 카메라에서는 먼 쪽 어깨가 가려져 보임 값이 낮지만 위치는 대략 맞으므로 낮게 둔다.
  // 동작 분석(정규화·특징값)은 visibilityMin을 그대로 쓴다 → 가려진 부위는 분석하지 않고, 다시 보이면 분석한다 (2026-12-12)
  seatVisibilityMin: 0.2,
  // 좌석 자동 찾기: 어깨너비(가로세로 보정) 배수로 좌석 영역 크기. 가로 폭, 어깨 위(머리), 어깨 아래(책상). 이웃과 겹치면 가운데에서 자름 (초기 추정)
  // 2026-12-12 직접 테스트: 2.2/1.5/1.5에서는 조금만 움직여도 어깨가 영역 밖으로 나가 공백이 됐다 → 키움 (이웃과 겹치는 부분은 그대로 가운데에서 자름)
  // rowSw: 어깨 높이 차이가 어깨너비의 이 배수보다 작으면 같은 줄 (번호 매기기·겹침 자르기 방향)
  autoSeat: { widthSw: 3.6, aboveSw: 2.0, belowSw: 2.5, rowSw: 0.75 },
  // 처리할 최대 프레임 수(초당). 떨림 제거 창(window)·끝 유지(endHoldFrames)가 프레임 수 단위라, 기준값을 맞춘 촬영(약 10fps)과
  // 크게 다른 속도로 돌면 결과가 달라진다. 2026-12-12 휴대폰(16fps)에서 노트북(5fps)보다 감지가 약했다 → 10에서 자른다.
  maxFps: 10,
  // 카메라 여러 대: 한 시험에 붙일 수 있는 다른 기기 카메라 수 (카메라마다 좌석을 따로 그림)
  maxCameras: 4,
  // 실시간 영상(감독관이 누를 때만): 카메라 기기와 감독관 화면이 WebRTC로 직접 연결. 영상은 중계 서버를 거치지 않고 저장하지 않는다.
  // STUN은 서로 다른 망(와이파이·LTE)에서 각 기기의 바깥 주소를 알아내는 데만 쓴다 (영상은 가지 않음). TURN(영상 중계)은 쓰지 않는다.
  live: { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] as RTCIceServer[], maxKbps: 800, connectTimeoutSec: 15 },
  smoothing: { type: 'savgol', window: 7, order: 2 }, // 초기 추정. window는 프레임 수(홀수)라 FPS가 낮으면 시간으로는 길어진다
  // 속도 단위: 어깨너비/초. startSpeed를 넘으면 동작 시작, endSpeed 아래로 endHoldFrames 프레임 유지되면 끝.
  // 속도 기준: 노트북 웹캠 직접 확인(2026-12-11, 약 4fps, 떨림 제거 창 7)에서 가만히 있을 때 약 0.10,
  // 진동할 때 0.15~0.30, 심하게 요동칠 때 0.45~0.55까지 올라가 endSpeed를 그 위인 0.6으로 정했다.
  // startSpeed 1.0은 안경 만지기가 잘리는 것까지 확인. 단계 5 녹화로 다시 조정한다.
  segment: { startSpeed: 1.0, endSpeed: 0.6, endHoldFrames: 3, minSec: 0.3, maxSec: 4 },
  // 머리 묶음만 쓰는 시작·끝 속도. 고개 돌리기는 팔보다 느려 팔 기준(1.0)으로는 거의 잘리지 않았다 (2026-12-12 직접 촬영).
  // 0.6/0.4: head_lite(10fps)에서 고개 돌리기 신호, 평소 동작 파일 4개(약 11분) 신호 0. 더 낮추면 평소 고개 숙였다 들기가 신호로 나왔다.
  // head_full(1280×720, 7fps)·test_head에서는 여전히 못 잡아 불안정하다 (프레임이 적으면 떨림 제거 창이 길어져 속도가 낮게 나옴).
  segmentHead: { startSpeed: 0.6, endSpeed: 0.4 },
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
  // 2026-12-12 직접 촬영 5개(2~3m 4개 + 가까이 1개, lite 모델 약 10fps)로 조정: 5 → 4.
  // 한 동작이 올리기·내리기 등 두세 조각으로 잘려 묶음마다 횟수가 나뉘므로, 5에서는 머리 긁기 7번·근거리 안경 등을 놓쳤다.
  // 4이면 similarity 0.7~0.85, startSpeed 0.8~1.2, endHoldFrames 2~3 어느 조합에서도 5개 파일 모두 감지, 평소 동작 파일(63초) 신호 0.
  // 평소 동작 파일이 짧아 긴 시험에서의 오탐은 아직 모른다 (검증용 긴 촬영으로 확인할 것).
  minRepeats: 4,

  // 제외 규칙 (SPEC 3.8)
  // 시험 전 버릇: 반복 묶음의 중심 벡터가 기준 수집 동작 하나와라도 이 유사도 이상이면 제외. SPEC 0.8 (= similarity와 같은 값으로 시작)
  habitSimilarity: 0.8,
  // 흔한 동작: 같은 묶음(부위 같고 중심 벡터 유사도 ≥ similarity)이 다른 좌석의 이 비율 이상에 있으면 제외
  commonRatio: 0.1, // 가상 실험값
  // 흔한 동작으로 셀 때 다른 좌석 묶음의 최소 횟수. 한 번 비슷하게 움직인 것만으로 빼지 않게 한다 (초기 추정, SPEC에 없음)
  commonMinRepeats: 2,
  // 규칙적 떨림: 동작 시작 간격의 변동계수(표준편차/평균)가 tremorCV 미만이고
  // 평균 간격이 tremorMaxPeriodSec 이하인 "짧은" 반복이면 제외. 느린 규칙적 반복(안경 만지기 등)은 빼지 않기 위함
  tremorCV: 0.15, // 초기 추정
  tremorMaxPeriodSec: 2, // 초기 추정 (SPEC에 없음)

  // 기준 수집(시험 전 버릇 제외) 사용 여부. 2026-12-12 사용자 결정으로 끔:
  // 끄면 앱은 기준 수집 단계 없이 승인 → 시험 시작으로 가고, 시험 시작 후 같은 동작이 minRepeats번 이상이면 신호를 낸다.
  // 흔한 동작(다른 좌석)·규칙적 떨림 제외는 그대로 쓴다. 켜면 SPEC 3.8 원안(기준 수집 5분 + 버릇 제외)으로 돌아간다.
  baselineEnabled: false,
  // 기준 수집 시간 (baselineEnabled일 때만). 개발 빌드에서는 슬라이더로 짧게 줄여 시험한다
  baselineSec: 300,
  // 기준 수집 화면의 좌석별 완료 체크: 기준 수집 시간 중 학생이 보인 비율이 이 값 이상이면 완료 (초기 추정, SPEC에 없음)
  baselineSeenRatio: 0.5,
  occlusionAlertSec: 10, // 초기 추정
  // [순회 중]일 때 가림 경보까지의 시간 (감독관이 돌아다니며 학생을 가리는 일이 잦으므로 늦게 띄운다). 초기 추정, SPEC에 없음
  patrolOcclusionSec: 30,
  // 자리 비움: 일어선 뒤(이동자) 좌석 학생이 leaveSec 이상 안 보이면 "자리 비움", 다시 returnSec 이상 보이면 "복귀".
  // 일어서지 않고 안 보이면 가림으로 본다 (occlusionAlertSec). 초기 추정, SPEC에 없음
  presence: { leaveSec: 5, returnSec: 3 },

  // 좌석과 사람 (SPEC 3.10). 거리 단위는 등록 때의 어깨너비
  seats: {
    // 등록 위치(어깨 중점)에서 이 거리보다 멀리 있는 사람은 그 좌석 학생으로 보지 않는다 (이동자·옆 사람)
    maxOffset: 1.5, // 초기 추정 1.0 → 1.5 (2026-12-12, 몸을 숙이거나 기울이면 이동자로 빠지던 것. 좌석 영역 키운 것과 맞춤)
    // 어깨 중점이 등록 높이보다 이만큼 올라가면 일어선 것으로 보고 이동자로 처리한다
    standRise: 0.6, // 초기 추정
  },

  // 평가 (개발 빌드, SPEC 4장): 정답 구간 앞뒤로 이 시간 안에 같은 좌석 신호가 있으면 감지, 정답 구간 밖에서 새로 난 신호는 오탐
  eval: { toleranceSec: 2 },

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

/**
 * JSON에서 불러온 값을 base 위에 덮어쓴다. base에 있는 키만, 같은 종류(숫자·문자·불·배열·객체)일 때만 받는다.
 * 잘못된 키나 종류는 무시하고 목록으로 돌려준다.
 */
export function mergeConfig(base: Config, input: unknown): { cfg: Config; ignored: string[] } {
  const ignored: string[] = [];
  const kind = (v: unknown) => (Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v);
  const merge = (b: unknown, x: unknown, path: string): unknown => {
    if (kind(b) !== kind(x)) {
      ignored.push(path || '(전체)');
      return b;
    }
    if (kind(b) === 'object') {
      const out: Record<string, unknown> = { ...(b as Record<string, unknown>) };
      for (const [k, v] of Object.entries(x as Record<string, unknown>)) {
        const p = path ? `${path}.${k}` : k;
        if (!(k in out)) ignored.push(p);
        else out[k] = merge(out[k], v, p);
      }
      return out;
    }
    if (typeof x === 'number' && !Number.isFinite(x)) {
      ignored.push(path);
      return b;
    }
    return x;
  };
  return { cfg: merge(base, input, '') as Config, ignored };
}

export const GROUPS =['head', 'leftArm', 'rightArm'] as const satisfies readonly LandmarkGroup[];
