import type { RepeatCluster } from '../engine/repeat';
import { GROUP_LABELS } from './speedGraph';

// 반복 묶음 목록. 횟수가 기준 이상이면 "반복 후보"로 표시한다 (판정은 감독관이 한다).

export function RepeatTable({
  clusters,
  latestId,
  minRepeats,
  rel,
}: {
  clusters: RepeatCluster[];
  latestId: number | null;
  minRepeats: number;
  rel: (t: number) => string;
}) {
  const rows = [...clusters].sort((a, b) => b.count - a.count || b.id - a.id).slice(0, 15);
  return (
    <>
      <h3 style={{ fontSize: 14, margin: '12px 0 4px' }}>
        반복 묶음 ({clusters.length}개, 횟수 순 상위 15개 · 기준 {minRepeats}회 이상 = 반복 후보)
      </h3>
      <table style={{ fontSize: 13, borderCollapse: 'collapse', width: '100%', fontVariantNumeric: 'tabular-nums' }}>
        <thead>
          <tr style={{ textAlign: 'left', borderBottom: '1px solid #ccc' }}>
            <th>묶음 #</th><th>부위</th><th>횟수</th><th>최근 유사도</th><th>처음(초)</th><th>마지막(초)</th><th />
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && (
            <tr><td colSpan={7} style={{ color: '#888' }}>반복 묶음 없음</td></tr>
          )}
          {rows.map((cl) => {
            const last = cl.members[cl.members.length - 1]!;
            const candidate = cl.count >= minRepeats;
            return (
              <tr
                key={cl.id}
                style={{
                  background: cl.id === latestId ? '#fff6cc' : undefined,
                  color: candidate ? '#b35c00' : undefined,
                  fontWeight: candidate ? 600 : undefined,
                }}
              >
                <td>#{cl.id}</td>
                <td>{GROUP_LABELS[cl.group]}</td>
                <td>{cl.count}</td>
                <td>{cl.count > 1 ? last.similarity.toFixed(2) : '-'}</td>
                <td>{rel(cl.members[0]!.startT)}</td>
                <td>{rel(last.startT)}</td>
                <td>{candidate ? '반복 후보' : cl.id === latestId ? '방금 추가' : ''}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </>
  );
}
