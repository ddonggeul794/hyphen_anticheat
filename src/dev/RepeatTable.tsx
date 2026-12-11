import type { Exclusion, ExclusionReason } from '../engine/exclude';
import type { RepeatCluster } from '../engine/repeat';
import { GROUP_LABELS } from './speedGraph';

// 반복 묶음 목록. 횟수가 기준 이상이고 제외 규칙에 안 걸리면 "의심 신호"로 표시한다 (판정은 감독관이 한다).

export const REASON_TEXT: Record<ExclusionReason, string> = {
  habit: '시험 전 버릇',
  common: '흔한 동작',
  tremor: '규칙적 떨림',
};

const f2 = (v: number | null) => (v === null ? '-' : v.toFixed(2));

export function RepeatTable({
  clusters,
  exclusions,
  latestId,
  minRepeats,
  rel,
}: {
  clusters: RepeatCluster[];
  exclusions: Map<number, Exclusion>;
  latestId: number | null;
  minRepeats: number;
  rel: (t: number) => string;
}) {
  const rows = [...clusters].sort((a, b) => b.count - a.count || b.id - a.id).slice(0, 15);
  return (
    <>
      <h3 style={{ fontSize: 14, margin: '12px 0 4px' }}>
        시험 중 반복 묶음 ({clusters.length}개, 횟수 순 상위 15개 · {minRepeats}회 이상이고 제외 규칙에 안 걸리면 의심 신호)
      </h3>
      <table style={{ fontSize: 13, borderCollapse: 'collapse', width: '100%', fontVariantNumeric: 'tabular-nums' }}>
        <thead>
          <tr style={{ textAlign: 'left', borderBottom: '1px solid #ccc' }}>
            <th>묶음</th><th>좌석</th><th>부위</th><th>횟수</th><th>처음~마지막(초)</th>
            <th title="기준 수집 동작과의 최고 유사도">버릇</th>
            <th title="같은 묶음이 있는 다른 좌석 비율">흔함</th>
            <th title="동작 시작 간격의 변동계수 / 평균 간격(초)">간격 CV/평균</th>
            <th>결과</th>
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && (
            <tr><td colSpan={9} style={{ color: '#888' }}>반복 묶음 없음</td></tr>
          )}
          {rows.map((cl) => {
            const last = cl.members[cl.members.length - 1]!;
            const ex = exclusions.get(cl.id);
            const enough = cl.count >= minRepeats;
            const signal = enough && !ex?.reason;
            return (
              <tr
                key={cl.id}
                style={{
                  background: cl.id === latestId ? '#fff6cc' : undefined,
                  color: signal ? '#b35c00' : enough ? '#777' : undefined,
                  fontWeight: signal ? 600 : undefined,
                }}
              >
                <td>#{cl.id}</td>
                <td>{cl.seatId}</td>
                <td>{GROUP_LABELS[cl.group]}</td>
                <td>{cl.count}</td>
                <td>{rel(cl.members[0]!.startT)}~{rel(last.startT)}</td>
                <td>{f2(ex?.habitSimilarity ?? null)}</td>
                <td>{f2(ex?.commonRatio ?? null)}</td>
                <td>{f2(ex?.intervalCV ?? null)} / {f2(ex?.meanIntervalSec ?? null)}</td>
                <td>
                  {ex?.reason ? `제외: ${REASON_TEXT[ex.reason]}` : signal ? '의심 신호' : cl.id === latestId ? '방금 추가' : ''}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </>
  );
}
