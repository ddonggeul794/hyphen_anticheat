import { useRef, useState } from 'react';
import { config, mergeConfig, type Config } from '../engine/config';

// 기준값 슬라이더. 바꾼 값은 바로 분석에 반영된다.
// [JSON 내보내기]로 받은 파일은 [JSON 불러오기]로 다시 넣을 수 있고, 단계 6에서 config.ts에 옮겨 고정한다.
// 내보내는 파일에는 기준값만 들어 있다 (영상·좌표 없음).

type SliderDef = {
  label: string;
  min: number;
  max: number;
  step: number;
  get: (c: Config) => number;
  set: (c: Config, v: number) => Config;
};

type Section = { title: string; sliders: SliderDef[] };

const seg = (c: Config, patch: Partial<Config['segment']>): Config => ({ ...c, segment: { ...c.segment, ...patch } });
const seats = (c: Config, patch: Partial<Config['seats']>): Config => ({ ...c, seats: { ...c.seats, ...patch } });
const top = <K extends keyof Config>(key: K) => ({
  get: (c: Config) => c[key] as number,
  set: (c: Config, v: number) => ({ ...c, [key]: v }),
});

const SECTIONS: Section[] = [
  {
    title: '좌표·떨림 제거',
    sliders: [
      { label: 'visibility 기준', min: 0, max: 1, step: 0.05, ...top('visibilityMin') },
      {
        label: '떨림 제거 창 (프레임, 홀수)', min: 1, max: 15, step: 2,
        get: (c) => c.smoothing.window, set: (c, v) => ({ ...c, smoothing: { ...c.smoothing, window: v } }),
      },
      {
        label: '떨림 제거 차수', min: 1, max: 4, step: 1,
        get: (c) => c.smoothing.order, set: (c, v) => ({ ...c, smoothing: { ...c.smoothing, order: v } }),
      },
    ],
  },
  {
    title: '동작 자르기',
    sliders: [
      { label: '시작 속도 (어깨너비/초)', min: 0.1, max: 5, step: 0.05, get: (c) => c.segment.startSpeed, set: (c, v) => seg(c, { startSpeed: v }) },
      { label: '끝 속도 (어깨너비/초)', min: 0.05, max: 3, step: 0.05, get: (c) => c.segment.endSpeed, set: (c, v) => seg(c, { endSpeed: v }) },
      { label: '머리: 시작 속도', min: 0.1, max: 5, step: 0.05, get: (c) => c.segmentHead.startSpeed, set: (c, v) => ({ ...c, segmentHead: { ...c.segmentHead, startSpeed: v } }) },
      { label: '머리: 끝 속도', min: 0.05, max: 3, step: 0.05, get: (c) => c.segmentHead.endSpeed, set: (c, v) => ({ ...c, segmentHead: { ...c.segmentHead, endSpeed: v } }) },
      { label: '끝 유지 프레임', min: 1, max: 10, step: 1, get: (c) => c.segment.endHoldFrames, set: (c, v) => seg(c, { endHoldFrames: v }) },
      { label: '최소 길이 (초)', min: 0.1, max: 2, step: 0.05, get: (c) => c.segment.minSec, set: (c, v) => seg(c, { minSec: v }) },
      { label: '최대 길이 (초)', min: 1, max: 10, step: 0.5, get: (c) => c.segment.maxSec, set: (c, v) => seg(c, { maxSec: v }) },
    ],
  },
  {
    title: '반복 묶기',
    sliders: [
      { label: '리샘플링 길이 L', min: 8, max: 40, step: 1, ...top('resampleLength') },
      { label: '유사도 기준 (반복 묶기)', min: 0.5, max: 0.99, step: 0.01, ...top('similarity') },
      { label: '반복 횟수 기준 (신호)', min: 2, max: 10, step: 1, ...top('minRepeats') },
    ],
  },
  {
    title: '제외 규칙',
    sliders: [
      { label: '시험 전 버릇: 유사도 기준', min: 0.5, max: 0.99, step: 0.01, ...top('habitSimilarity') },
      { label: '흔한 동작: 다른 좌석 비율', min: 0.05, max: 1, step: 0.05, ...top('commonRatio') },
      { label: '흔한 동작: 다른 좌석 최소 횟수', min: 1, max: 10, step: 1, ...top('commonMinRepeats') },
      { label: '규칙적 떨림: 간격 변동계수 미만', min: 0, max: 0.5, step: 0.01, ...top('tremorCV') },
      { label: '규칙적 떨림: 평균 간격 이하 (초)', min: 0.2, max: 10, step: 0.1, ...top('tremorMaxPeriodSec') },
    ],
  },
  {
    title: '좌석·기준 수집·가림',
    sliders: [
      { label: '기준 수집 시간 (초, 개발용으로 짧게)', min: 5, max: 300, step: 5, ...top('baselineSec') },
      { label: '가림 신호까지 (초)', min: 2, max: 60, step: 1, ...top('occlusionAlertSec') },
      { label: '등록 위치에서 최대 거리 (어깨너비)', min: 0.2, max: 3, step: 0.1, get: (c) => c.seats.maxOffset, set: (c, v) => seats(c, { maxOffset: v }) },
      { label: '일어섬: 어깨 상승 (어깨너비)', min: 0.1, max: 2, step: 0.05, get: (c) => c.seats.standRise, set: (c, v) => seats(c, { standRise: v }) },
    ],
  },
];

function stamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

export function Sliders({ cfg, onChange }: { cfg: Config; onChange: (c: Config) => void }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const exportJson = () => {
    const blob = new Blob([JSON.stringify(cfg, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `config-${stamp()}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const importJson = async (file: File) => {
    try {
      const { cfg: next, ignored } = mergeConfig(config, JSON.parse(await file.text()));
      onChange(next);
      setMsg(`불러옴: ${file.name}${ignored.length ? ` (무시한 항목: ${ignored.join(', ')})` : ''}`);
    } catch (e) {
      setMsg(`불러오기 실패: ${String(e)}`);
    }
  };

  return (
    <section style={{ marginTop: 12 }}>
      <h2 style={{ fontSize: 16, margin: '8px 0' }}>기준값</h2>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 6 }}>
        <button onClick={exportJson}>JSON 내보내기</button>
        <button onClick={() => fileRef.current?.click()}>JSON 불러오기</button>
        <button onClick={() => { onChange({ ...config, numPoses: cfg.numPoses }); setMsg('config.ts 초기값으로 되돌림'); }}>초기값으로</button>
        <input
          ref={fileRef} type="file" accept="application/json,.json" style={{ display: 'none' }}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void importJson(f);
            e.target.value = '';
          }}
        />
        {msg && <span style={{ fontSize: 13, color: '#555' }}>{msg}</span>}
      </div>
      {SECTIONS.map((sec) => (
        <div key={sec.title}>
          <h3 style={{ fontSize: 13, margin: '8px 0 2px', color: '#444' }}>{sec.title}</h3>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: '6px 16px' }}>
            {sec.sliders.map((s) => (
              <label key={s.label} style={{ fontSize: 13, color: s.get(cfg) !== s.get(config) ? '#0a58ca' : undefined }}>
                {s.label}: <strong style={{ fontVariantNumeric: 'tabular-nums' }}>{s.get(cfg)}</strong>
                <input
                  type="range" min={s.min} max={s.max} step={s.step} value={s.get(cfg)}
                  onChange={(e) => onChange(s.set(cfg, Number(e.target.value)))}
                  style={{ width: '100%' }}
                />
              </label>
            ))}
          </div>
        </div>
      ))}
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
        <label>
          <input type="checkbox" checked={cfg.baselineEnabled} onChange={(e) => onChange({ ...cfg, baselineEnabled: e.target.checked })} />{' '}
          기준 수집 동작(버릇) 제외 사용 (끄면 시험 중 반복 횟수만으로 신호)
        </label>
      </div>
      <p style={{ fontSize: 12, color: '#666', margin: '4px 0' }}>
        파란 글자 = config.ts 초기값과 다름. 반복 묶기·제외 기준값을 바꾸면 지금까지 잘린 동작을 처음부터 다시 계산한다
        (동작 자르기·좌석 기준은 앞으로 들어올 프레임부터 적용).
      </p>
      {cfg.segment.endSpeed > cfg.segment.startSpeed && (
        <p style={{ color: '#c00', fontSize: 13 }}>끝 속도가 시작 속도보다 큽니다. 끝 속도는 시작 속도보다 작아야 합니다.</p>
      )}
    </section>
  );
}
