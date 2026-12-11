import type { Config } from '../engine/config';

// 단계 2 기준값 슬라이더. 바꾼 값은 바로 분석에 반영되고, config.ts에는 직접 옮겨 적는다.

type SliderDef = {
  label: string;
  min: number;
  max: number;
  step: number;
  get: (c: Config) => number;
  set: (c: Config, v: number) => Config;
};

const seg = (c: Config, patch: Partial<Config['segment']>): Config => ({ ...c, segment: { ...c.segment, ...patch } });

const SLIDERS: SliderDef[] = [
  { label: '시작 속도 (어깨너비/초)', min: 0.1, max: 5, step: 0.05, get: (c) => c.segment.startSpeed, set: (c, v) => seg(c, { startSpeed: v }) },
  { label: '끝 속도 (어깨너비/초)', min: 0.05, max: 3, step: 0.05, get: (c) => c.segment.endSpeed, set: (c, v) => seg(c, { endSpeed: v }) },
  { label: '끝 유지 프레임', min: 1, max: 10, step: 1, get: (c) => c.segment.endHoldFrames, set: (c, v) => seg(c, { endHoldFrames: v }) },
  { label: '최소 길이 (초)', min: 0.1, max: 2, step: 0.05, get: (c) => c.segment.minSec, set: (c, v) => seg(c, { minSec: v }) },
  { label: '최대 길이 (초)', min: 1, max: 10, step: 0.5, get: (c) => c.segment.maxSec, set: (c, v) => seg(c, { maxSec: v }) },
  {
    label: '떨림 제거 창 (프레임, 홀수)', min: 1, max: 15, step: 2,
    get: (c) => c.smoothing.window, set: (c, v) => ({ ...c, smoothing: { ...c.smoothing, window: v } }),
  },
  { label: '유사도 기준 (반복 묶기)', min: 0.5, max: 0.99, step: 0.01, get: (c) => c.similarity, set: (c, v) => ({ ...c, similarity: v }) },
  { label: '반복 횟수 기준', min: 2, max: 10, step: 1, get: (c) => c.minRepeats, set: (c, v) => ({ ...c, minRepeats: v }) },
  { label: '리샘플링 길이 L', min: 8, max: 40, step: 1, get: (c) => c.resampleLength, set: (c, v) => ({ ...c, resampleLength: v }) },
  { label: 'visibility 기준', min: 0, max: 1, step: 0.05, get: (c) => c.visibilityMin, set: (c, v) => ({ ...c, visibilityMin: v }) },
];

export function Sliders({ cfg, onChange }: { cfg: Config; onChange: (c: Config) => void }) {
  const values = {
    smoothing: cfg.smoothing, segment: cfg.segment, visibilityMin: cfg.visibilityMin, numPoses: cfg.numPoses,
    resampleLength: cfg.resampleLength, vectorNorm: cfg.vectorNorm, vectorUseSpeed: cfg.vectorUseSpeed,
    similarity: cfg.similarity, minRepeats: cfg.minRepeats,
  };
  return (
    <section style={{ marginTop: 12 }}>
      <h2 style={{ fontSize: 16, margin: '8px 0' }}>기준값</h2>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: '6px 16px' }}>
        {SLIDERS.map((s) => (
          <label key={s.label} style={{ fontSize: 13 }}>
            {s.label}: <strong style={{ fontVariantNumeric: 'tabular-nums' }}>{s.get(cfg)}</strong>
            <input
              type="range" min={s.min} max={s.max} step={s.step} value={s.get(cfg)}
              onChange={(e) => onChange(s.set(cfg, Number(e.target.value)))}
              style={{ width: '100%' }}
            />
          </label>
        ))}
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, fontSize: 13, marginTop: 6 }}>
        <label>
          벡터 정규화{' '}
          <select value={cfg.vectorNorm} onChange={(e) => onChange({ ...cfg, vectorNorm: e.target.value as Config['vectorNorm'] })}>
            <option value="axisCenter">축마다 평균 빼기 (axisCenter)</option>
            <option value="global">전체 z-정규화 (global, SPEC 원안)</option>
          </select>
        </label>
        <label>
          <input type="checkbox" checked={cfg.vectorUseSpeed} onChange={(e) => onChange({ ...cfg, vectorUseSpeed: e.target.checked })} />{' '}
          손목 속도 축을 벡터에 넣기
        </label>
      </div>
      <p style={{ fontSize: 12, color: '#666', margin: '4px 0' }}>
        반복 묶기 기준값을 바꾸면 지금까지 잘린 동작을 처음부터 다시 묶는다 (동작 자르기 기준은 앞으로 들어올 동작부터 적용).
      </p>
      {cfg.segment.endSpeed > cfg.segment.startSpeed && (
        <p style={{ color: '#c00', fontSize: 13 }}>끝 속도가 시작 속도보다 큽니다. 끝 속도는 시작 속도보다 작아야 합니다.</p>
      )}
      <pre style={{ fontSize: 12, background: '#f3f3f3', padding: 8, overflowX: 'auto' }}>{JSON.stringify(values)}</pre>
    </section>
  );
}
