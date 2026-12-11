// 묶음별 속도 그래프와 잘린 동작 구간을 그린다 (좌표에서 계산한 숫자만 그림).

import { GROUPS, type Config } from '../engine/config';
import type { SegmenterState } from '../engine/segment';
import type { Group, Segment } from '../engine/types';

export const GROUP_LABELS: Record<Group, string> = { head: '머리', leftArm: '왼팔', rightArm: '오른팔' };

export type HistoryPoint = { t: number; speed: Record<Group, number | null>; state: Record<Group, SegmenterState> };

export const GRAPH_WINDOW_MS = 20_000;

export function drawSpeedGraph(
  ctx: CanvasRenderingContext2D,
  history: HistoryPoint[],
  segments: (Segment & { n: number })[],
  c: Config,
  labels: Map<number, string> = new Map(),
): void {
  const dpr = window.devicePixelRatio || 1;
  const cssW = ctx.canvas.clientWidth;
  const cssH = ctx.canvas.clientHeight;
  if (ctx.canvas.width !== Math.round(cssW * dpr) || ctx.canvas.height !== Math.round(cssH * dpr)) {
    ctx.canvas.width = Math.round(cssW * dpr);
    ctx.canvas.height = Math.round(cssH * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);
  ctx.font = '12px system-ui, sans-serif';

  const now = history.length ? history[history.length - 1]!.t : 0;
  const t0 = now - GRAPH_WINDOW_MS;
  const left = 52;
  const w = cssW - left - 8;
  const rowH = cssH / GROUPS.length;
  const tx = (t: number) => left + ((t - t0) / GRAPH_WINDOW_MS) * w;
  const { startSpeed, endSpeed } = c.segment;

  GROUPS.forEach((g, row) => {
    const top = row * rowH + 4;
    const h = rowH - 18;
    let ymax = Math.max(startSpeed * 2, 0.5);
    for (const p of history) if (p.t >= t0 && p.speed[g] !== null) ymax = Math.max(ymax, Math.min(p.speed[g]!, 10));
    const ty = (v: number) => top + h - (Math.min(v, ymax) / ymax) * h;

    ctx.fillStyle = '#f6f6f6';
    ctx.fillRect(left, top, w, h);

    // 결측 구간 (회색 빗금 대신 진한 회색)
    ctx.fillStyle = '#d0d0d0';
    for (let i = 1; i < history.length; i++) {
      const a = history[i - 1]!;
      const b = history[i]!;
      if (b.t < t0) continue;
      if (b.speed[g] === null) ctx.fillRect(tx(Math.max(a.t, t0)), top, tx(b.t) - tx(Math.max(a.t, t0)), h);
    }

    // 자르는 중인 구간 (노랑)
    ctx.fillStyle = 'rgba(255, 204, 0, 0.35)';
    for (let i = 1; i < history.length; i++) {
      const a = history[i - 1]!;
      const b = history[i]!;
      if (b.t < t0 || b.state[g] !== 'active') continue;
      ctx.fillRect(tx(Math.max(a.t, t0)), top, tx(b.t) - tx(Math.max(a.t, t0)), h);
    }

    // 잘린 동작 (초록) + 번호
    for (const s of segments) {
      if (s.group !== g || s.endT < t0) continue;
      const x0 = tx(Math.max(s.startT, t0));
      const x1 = tx(s.endT);
      ctx.fillStyle = 'rgba(52, 199, 89, 0.35)';
      ctx.fillRect(x0, top, Math.max(2, x1 - x0), h);
      ctx.fillStyle = '#1b7f3a';
      ctx.fillText(`#${s.n}${labels.get(s.n) ?? ''}`, x0 + 2, top + 12);
    }

    // 기준선: 시작(빨강), 끝(파랑)
    ctx.setLineDash([4, 4]);
    ctx.lineWidth = 1;
    ctx.strokeStyle = '#ff3b30';
    ctx.beginPath();
    ctx.moveTo(left, ty(startSpeed));
    ctx.lineTo(left + w, ty(startSpeed));
    ctx.stroke();
    ctx.strokeStyle = '#0a84ff';
    ctx.beginPath();
    ctx.moveTo(left, ty(endSpeed));
    ctx.lineTo(left + w, ty(endSpeed));
    ctx.stroke();
    ctx.setLineDash([]);

    // 속도 선
    ctx.strokeStyle = '#222';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    let pen = false;
    for (const p of history) {
      if (p.t < t0) continue;
      const v = p.speed[g];
      if (v === null) {
        pen = false;
        continue;
      }
      if (pen) ctx.lineTo(tx(p.t), ty(v));
      else ctx.moveTo(tx(p.t), ty(v));
      pen = true;
    }
    ctx.stroke();

    // 축 글자
    ctx.fillStyle = '#333';
    ctx.fillText(GROUP_LABELS[g], 4, top + 14);
    ctx.fillStyle = '#888';
    ctx.fillText(ymax.toFixed(1), 4, top + 28);
    ctx.fillText('0', 4, top + h);
  });

  ctx.fillStyle = '#888';
  ctx.fillText(`최근 ${GRAPH_WINDOW_MS / 1000}초 · 세로 = 속도(어깨너비/초)`, left, cssH - 2);
}
