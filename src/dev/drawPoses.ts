// 관절 점과 선을 캔버스에 그린다. 캔버스에는 좌표만 그리고 영상 프레임은 그리지 않는다.
// 좌표(0~1)를 픽셀로 바꾸는 것은 여기(UI)에서만 한다.

import { config, landmarkIndices } from '../engine/config';
import { isVisible, skeletonEdges } from '../engine/pose';
import type { PoseFrame } from '../engine/types';

export const PERSON_COLORS = ['#ff3b30', '#34c759', '#0a84ff', '#ffcc00', '#bf5af2', '#ff9f0a', '#64d2ff', '#ff375f'];

/** 기준 미만 관절의 투명도 */
const DIM_ALPHA = 0.25;

export function personColor(i: number): string {
  return PERSON_COLORS[i % PERSON_COLORS.length]!;
}

/** tracked: 분석 중인 사람의 순번 (-1이면 없음). 어깨 사이에 표시한다. */
export function drawPoses(ctx: CanvasRenderingContext2D, frame: PoseFrame | null, tracked = -1): void {
  const { width: w, height: h } = ctx.canvas;
  ctx.clearRect(0, 0, w, h);
  if (!frame) return;

  const r = Math.max(3, Math.round(Math.min(w, h) / 120));
  const indices = landmarkIndices();
  const edges = skeletonEdges();

  frame.poses.forEach((pose, pi) => {
    const color = personColor(pi);
    const ls = pose.landmarks[config.roles.leftShoulder];
    const rs = pose.landmarks[config.roles.rightShoulder];
    if (pi === tracked && ls && rs) {
      // 분석 대상 표시: 어깨 중점에 흰 테두리 사각형
      ctx.globalAlpha = 1;
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#fff';
      const cx = ((ls.x + rs.x) / 2) * w;
      const cy = ((ls.y + rs.y) / 2) * h;
      ctx.strokeRect(cx - r * 2, cy - r * 2, r * 4, r * 4);
    }
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = Math.max(2, r / 2);

    for (const [a, b] of edges) {
      const pa = pose.landmarks[a];
      const pb = pose.landmarks[b];
      if (!pa || !pb) continue;
      ctx.globalAlpha = isVisible(pa, config) && isVisible(pb, config) ? 1 : DIM_ALPHA;
      ctx.beginPath();
      ctx.moveTo(pa.x * w, pa.y * h);
      ctx.lineTo(pb.x * w, pb.y * h);
      ctx.stroke();
    }

    for (const i of indices) {
      const p = pose.landmarks[i];
      if (!p) continue;
      const visible = isVisible(p, config);
      ctx.globalAlpha = visible ? 1 : DIM_ALPHA;
      ctx.beginPath();
      ctx.arc(p.x * w, p.y * h, r, 0, Math.PI * 2);
      if (visible) {
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = '#fff';
        ctx.stroke();
        ctx.strokeStyle = color;
        ctx.lineWidth = Math.max(2, r / 2);
      } else {
        ctx.stroke(); // 흐린 관절은 속이 빈 원
      }
    }
  });
  ctx.globalAlpha = 1;
}
