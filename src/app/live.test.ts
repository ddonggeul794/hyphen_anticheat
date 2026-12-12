import { describe, expect, it } from 'vitest';
import { decodePoses, encodePoses } from './live';

describe('관절 표시용 좌표 (직접 연결 데이터 채널)', () => {
  it('보낸 좌표를 그대로 되살린다 (소수 셋째 자리)', () => {
    const f = { t: 5, poses: [{ landmarks: { 0: { x: 0.12345, y: 0.5, z: 0.3, visibility: 0.91 }, 11: { x: 0.4, y: 0.6, z: 0, visibility: 0.2 } } }] };
    const back = decodePoses(JSON.parse(JSON.stringify(encodePoses(f, [0]))));
    expect(back.tracked).toEqual([0]);
    expect(back.frame.poses[0]!.landmarks[0]).toEqual({ x: 0.123, y: 0.5, z: 0, visibility: 0.91 });
    expect(back.frame.poses[0]!.landmarks[11]!.visibility).toBe(0.2);
  });
});
