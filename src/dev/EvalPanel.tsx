import { useDeferredValue, useMemo, useRef, useState } from 'react';
import { landmarkIndices, type Config } from '../engine/config';
import { evaluateRecording, resultsCsv, sumSummaries, type EvalSummary } from './evaluate';
import { decodeRecording, encodeRecording, recordingDurationMs, type Recording } from './recording';
import { GROUP_LABELS } from './speedGraph';

// 녹화 파일 평가: 불러온 좌표 파일 전체를 지금 기준값으로 다시 분석해 감지율·오탐을 계산한다.
// 기준값 슬라이더를 움직이면 바로 다시 계산한다. 기획안의 정확도는 이 표의 결과만 쓴다.

export function download(name: string, text: string, type: string): void {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

const pct = (a: number, b: number) => (b ? `${((a / b) * 100).toFixed(0)}%` : '-');
const perMin = (s: EvalSummary) => (s.examSec > 0 ? (s.falsePositives / (s.examSec / 60)).toFixed(2) : '-');
const delay = (s: EvalSummary) => (s.detected ? (s.delaySum / s.detected).toFixed(1) : '-');

export function EvalPanel({
  files,
  setFiles,
  cfg,
  onPlay,
  playingName,
}: {
  files: Recording[];
  setFiles: (f: (prev: Recording[]) => Recording[]) => void;
  cfg: Config;
  onPlay: (r: Recording) => void;
  playingName: string | null;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [detail, setDetail] = useState<string | null>(null);
  const deferredCfg = useDeferredValue(cfg);
  const results = useMemo(
    () => files.map((rec) => ({ rec, result: evaluateRecording(rec, deferredCfg) })),
    [files, deferredCfg],
  );
  const total = sumSummaries(results.map((r) => r.result.summary));
  const stale = deferredCfg !== cfg;

  const load = async (list: FileList) => {
    const loaded: Recording[] = [];
    const errors: string[] = [];
    for (const f of Array.from(list)) {
      try {
        loaded.push(decodeRecording(await f.text(), f.name));
      } catch (e) {
        errors.push(`${f.name}: ${String(e)}`);
      }
    }
    setFiles((prev) => [...prev.filter((p) => !loaded.some((l) => l.name === p.name)), ...loaded]);
    setMsg(`${loaded.length}개 불러옴${errors.length ? ` · 실패: ${errors.join(' / ')}` : ''}`);
  };

  const shown = results.find((r) => r.rec.name === detail);

  return (
    <section style={{ marginTop: 16, padding: 8, background: '#f7f7f2', borderRadius: 6 }}>
      <h2 style={{ fontSize: 16, margin: '4px 0 8px' }}>녹화 파일 평가 (감지율·오탐)</h2>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 6 }}>
        <button onClick={() => inputRef.current?.click()}>좌표 파일 불러오기 (여러 개 가능)</button>
        <button disabled={!files.length} onClick={() => download(`eval-${Date.now()}.csv`, resultsCsv(results, cfg), 'text/csv')}>
          결과 CSV 내보내기
        </button>
        <input
          ref={inputRef} type="file" accept="application/json,.json" multiple style={{ display: 'none' }}
          onChange={(e) => {
            if (e.target.files?.length) void load(e.target.files);
            e.target.value = '';
          }}
        />
        {msg && <span style={{ fontSize: 13, color: '#555' }}>{msg}</span>}
        {stale && <span style={{ fontSize: 13, color: '#b35c00' }}>다시 계산 중…</span>}
      </div>

      <table style={{ fontSize: 13, borderCollapse: 'collapse', width: '100%', fontVariantNumeric: 'tabular-nums' }}>
        <thead>
          <tr style={{ textAlign: 'left', borderBottom: '1px solid #ccc' }}>
            <th>파일</th><th>메모</th><th>길이(초)</th><th>평가 구간(초)</th><th>동작(기준/시험)</th>
            <th>감지/정답</th><th>감지율</th><th>새 신호</th><th>오탐</th><th>오탐/분</th><th>평균 지연(초)</th><th />
          </tr>
        </thead>
        <tbody>
          {results.length === 0 && (
            <tr><td colSpan={12} style={{ color: '#888' }}>불러온 파일 없음. 위에서 [녹화 시작] → 동작 → [녹화 끝]을 하면 파일이 저장되고 여기에 추가된다.</td></tr>
          )}
          {results.map(({ rec, result }) => {
            const s = result.summary;
            return (
              <tr key={rec.name} style={{ background: rec.name === detail ? '#eef' : undefined }}>
                <td>{rec.name}</td>
                <td>{rec.note}</td>
                <td>{(recordingDurationMs(rec) / 1000).toFixed(0)}</td>
                <td>{s.examSec.toFixed(0)}</td>
                <td>{result.baselineSegments}/{result.examSegments}</td>
                <td>{s.detected}/{s.labels}</td>
                <td>{pct(s.detected, s.labels)}</td>
                <td>{s.signals}</td>
                <td style={{ color: s.falsePositives ? '#c00' : undefined }}>{s.falsePositives}</td>
                <td>{perMin(s)}</td>
                <td>{delay(s)}</td>
                <td style={{ whiteSpace: 'nowrap' }}>
                  <button onClick={() => setDetail(detail === rec.name ? null : rec.name)}>자세히</button>
                  <button onClick={() => onPlay(rec)} disabled={playingName === rec.name}>재생</button>
                  <button onClick={() => download(rec.name, encodeRecording(rec, landmarkIndices()), 'application/json')}>저장</button>
                  <button onClick={() => setFiles((p) => p.filter((x) => x !== rec))}>제거</button>
                </td>
              </tr>
            );
          })}
          {results.length > 1 && (
            <tr style={{ borderTop: '1px solid #999', fontWeight: 600 }}>
              <td>합계</td><td /><td /><td>{total.examSec.toFixed(0)}</td><td />
              <td>{total.detected}/{total.labels}</td><td>{pct(total.detected, total.labels)}</td>
              <td>{total.signals}</td><td>{total.falsePositives}</td><td>{perMin(total)}</td><td>{delay(total)}</td><td />
            </tr>
          )}
        </tbody>
      </table>
      <p style={{ fontSize: 12, color: '#666', margin: '4px 0' }}>
        감지 = 정답 구간 앞뒤 {cfg.eval.toleranceSec}초 안에 같은 좌석 신호(새로 남 또는 반복 추가). 오탐 = 정답 구간 밖에서 새로 난 신호.
        기준 수집 중의 정답은 세지 않는다. 신호는 그때까지의 동작만으로 계산한 시각 기준(실제 앱과 같음).
        지연 = 정답 구간 시작부터 첫 신호까지 (반복 {cfg.minRepeats}회가 쌓여야 하므로 길게 나온다).
        저장하는 좌표 파일은 팀원 본인 촬영분만 쓴다.
      </p>

      {shown && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16 }}>
          <div style={{ flex: '1 1 300px' }}>
            <h3 style={{ fontSize: 14, margin: '8px 0 4px' }}>{shown.rec.name} 정답 구간</h3>
            <table style={{ fontSize: 13, borderCollapse: 'collapse', width: '100%', fontVariantNumeric: 'tabular-nums' }}>
              <thead><tr style={{ textAlign: 'left' }}><th>좌석</th><th>시작~끝(초)</th><th>결과</th><th>지연(초)</th></tr></thead>
              <tbody>
                {shown.result.labels.length === 0 && <tr><td colSpan={4} style={{ color: '#888' }}>시험 구간 정답 없음</td></tr>}
                {shown.result.labels.map((l, i) => (
                  <tr key={i} style={{ color: l.detected ? undefined : '#c00' }}>
                    <td>{l.label.seatId}</td>
                    <td>{(l.label.startT / 1000).toFixed(1)}~{(l.label.endT / 1000).toFixed(1)}</td>
                    <td>{l.detected ? '감지' : '놓침'}</td>
                    <td>{l.delaySec?.toFixed(1) ?? '-'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div style={{ flex: '1 1 300px' }}>
            <h3 style={{ fontSize: 14, margin: '8px 0 4px' }}>신호 (시간순)</h3>
            <table style={{ fontSize: 13, borderCollapse: 'collapse', width: '100%', fontVariantNumeric: 'tabular-nums' }}>
              <thead><tr style={{ textAlign: 'left' }}><th>시각(초)</th><th>좌석</th><th>부위</th><th>횟수</th><th>결과</th></tr></thead>
              <tbody>
                {shown.result.events.length === 0 && <tr><td colSpan={5} style={{ color: '#888' }}>신호 없음</td></tr>}
                {shown.result.events.map((e, i) => (
                  <tr key={i} style={{ color: !e.matched && e.first ? '#c00' : undefined, fontWeight: e.first ? 600 : undefined }}>
                    <td>{(e.t / 1000).toFixed(1)}</td>
                    <td>{e.seatId}</td>
                    <td>{e.group ? GROUP_LABELS[e.group] : '-'}</td>
                    <td>{e.count}</td>
                    <td>{e.matched ? '정답 구간' : e.first ? '오탐' : '정답 밖 반복 추가'}{e.first ? ' · 새로 남' : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
}
