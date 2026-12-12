// 관절 점과 선을 캔버스에 그린다. 캔버스에는 좌표만 그리고 영상 프레임은 그리지 않는다.
// 좌표(0~1)를 픽셀로 바꾸는 것은 여기(UI)에서만 한다.

import { config, landmarkIndices } from '../engine/config';
import { isVisible, skeletonEdges } from '../engine/pose';
import type { Rect, SeatFrame, SeatArea } from '../engine/seats';
import type { PoseFrame } from '../engine/types';

export const PERSON_COLORS = ['#ff3b30', '#34c759', '#0a84ff', '#ffcc00', '#bf5af2', '#ff9f0a', '#64d2ff', '#ff375f'];

/** 기준 미만 관절의 투명도 */
const DIM_ALPHA = 0.25;

export function personColor(i: number): string {
  return PERSON_COLORS[i % PERSON_COLORS.length]!;
}

/** tracked: 분석 중인 사람의 순번 목록. 어깨 사이에 흰 네모로 표시한다. */
/** dimAlpha: 기준 미만(가려진) 관절의 투명도. 감독관 영상에서는 영상 위에서도 보이게 진하게 그린다 */
export function drawPoses(ctx: CanvasRenderingContext2D, frame: PoseFrame | null, tracked: number[] = [], dimAlpha = DIM_ALPHA): void {
  const { width: w, height: h } = ctx.canvas;
  if (!frame) return;

  const r = Math.max(3, Math.round(Math.min(w, h) / 120));
  const indices = landmarkIndices();
  const edges = skeletonEdges();

  frame.poses.forEach((pose, pi) => {
    const color = personColor(pi);
    const ls = pose.landmarks[config.roles.leftShoulder];
    const rs = pose.landmarks[config.roles.rightShoulder];
    if (tracked.includes(pi) && ls && rs) {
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
      ctx.globalAlpha = isVisible(pa, config) && isVisible(pb, config) ? 1 : dimAlpha;
      ctx.beginPath();
      ctx.moveTo(pa.x * w, pa.y * h);
      ctx.lineTo(pb.x * w, pb.y * h);
      ctx.stroke();
    }

    for (const i of indices) {
      const p = pose.landmarks[i];
      if (!p) continue;
      const visible = isVisible(p, config);
      ctx.globalAlpha = visible ? 1 : dimAlpha;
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

export type SeatOverlay = {
  seats: SeatArea[];
  zones: Rect[];
  frames: SeatFrame[];
  registered: Set<string>;
  /** 의심 신호가 있는 좌석 (주황 테두리) */
  flagged: Set<string>;
  /** 끌어서 그리는 중인 사각형 */
  draft: { rect: Rect; kind: 'seat' | 'zone' } | null;
  /** 화면을 좌우 반전해 보여주는지 (글자만 다시 뒤집어 읽히게 한다) */
  mirror: boolean;
  /** 좌석 이름 (없으면 id) */
  label?: (seatId: string) => string;
};

const STATUS_TEXT: Record<SeatFrame['status'], string> = { tracked: '', missing: '안 보임(공백)', mover: '이동자 무시' };

/** 좌석 영역(실선, 미등록은 점선), 통로(회색 빗금 대신 반투명 회색), 그리는 중인 사각형을 그린다. */
export function drawSeats(ctx: CanvasRenderingContext2D, o: SeatOverlay): void {
  const { width: w, height: h } = ctx.canvas;
  const lw = Math.max(2, Math.round(Math.min(w, h) / 240));
  const font = Math.max(12, Math.round(Math.min(w, h) / 28));
  ctx.save();
  ctx.lineWidth = lw;
  ctx.font = `600 ${font}px system-ui, sans-serif`;

  for (const z of o.zones) {
    ctx.fillStyle = 'rgba(120, 120, 120, 0.35)';
    ctx.fillRect(z.x * w, z.y * h, z.w * w, z.h * h);
    label(ctx, '통로(제외)', z.x * w + 4, z.y * h + font + 2, o.mirror, '#ddd');
  }

  for (const s of o.seats) {
    const f = o.frames.find((x) => x.seatId === s.id);
    const reg = o.registered.has(s.id);
    const flagged = o.flagged.has(s.id);
    const hidden = f && f.status !== 'tracked';
    ctx.strokeStyle = flagged ? '#ff9f0a' : '#fff';
    ctx.setLineDash(!reg || hidden ? [lw * 3, lw * 2] : []);
    ctx.lineWidth = flagged ? lw * 2 : lw;
    ctx.strokeRect(s.rect.x * w, s.rect.y * h, s.rect.w * w, s.rect.h * h);
    const text = `${o.label ? o.label(s.id) : s.id}${reg ? '' : ' (미등록)'}${f && STATUS_TEXT[f.status] ? ` · ${STATUS_TEXT[f.status]}` : ''}`;
    label(ctx, text, s.rect.x * w + 4, s.rect.y * h + font + 2, o.mirror, flagged ? '#ff9f0a' : '#fff');
  }
  ctx.setLineDash([]);

  if (o.draft) {
    const r = o.draft.rect;
    ctx.setLineDash([lw * 2, lw * 2]);
    ctx.strokeStyle = o.draft.kind === 'seat' ? '#64d2ff' : '#aaa';
    ctx.strokeRect(r.x * w, r.y * h, r.w * w, r.h * h);
  }
  ctx.restore();
}

/** 좌우 반전 화면에서도 글자가 읽히게 그린다 (x는 반전 전 좌표). */
function label(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, mirror: boolean, color: string): void {
  ctx.save();
  if (mirror) {
    ctx.translate(x, 0);
    ctx.scale(-1, 1);
    ctx.translate(-x, 0);
    ctx.textAlign = 'right';
  }
  ctx.lineWidth = 3;
  ctx.strokeStyle = 'rgba(0,0,0,0.7)';
  ctx.setLineDash([]);
  ctx.strokeText(text, x, y);
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
  ctx.restore();
}
