import { formatClock, logsCsv, RESULT_TEXT, type ExamInfo, type LogEntry } from '../model';
import { seatLabel, Steps } from './Setup';

// 종료와 정리 (SPEC 5.2): 요약, 보고서 내려받기, 보관 안내.

function download(name: string, text: string, type: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

export function Summary({ info, logs, elapsed, onRestart }: { info: ExamInfo; logs: LogEntry[]; elapsed: number; onRestart: () => void }) {
  const signals = logs.filter((l) => l.kind === 'signal');
  const byResult = (r: keyof typeof RESULT_TEXT) => signals.filter((l) => l.result === r).length;
  const exceptions = logs.filter((l) => l.kind === 'exception');
  const name = `${info.subject}-${info.room}`.replace(/[\\/:*?"<>|\s]+/g, '_');
  return (
    <div className="page" style={{ maxWidth: 760 }}>
      <Steps cur={6} />
      <div className="panel stack">
        <h1>시험 종료 · 기록 정리</h1>
        <div><strong>{info.subject}</strong> · {info.room} · 응시 {info.examinees}명 · 진행 {formatClock(elapsed)}</div>
        <table className="seatlist">
          <tbody>
            <tr><th>의심 신호</th><td>{signals.length}건 (반복 동작 {signals.filter((l) => l.code === 'signal_repeat').length}, 카메라 가림 {signals.filter((l) => l.code === 'signal_lost').length})</td></tr>
            <tr><th>확인 결과</th><td>이상 없음 {byResult('ok')} · 주의 {byResult('watch')} · 조치 {byResult('action')} · 확인 전 {signals.filter((l) => l.status === 'pending').length}</td></tr>
            <tr><th>예외 상황</th><td>{exceptions.length}건</td></tr>
          </tbody>
        </table>
        {exceptions.length > 0 && (
          <ul style={{ margin: 0 }}>
            {exceptions.map((l) => <li key={l.id}>{formatClock(l.at)} {l.seatId ? `${seatLabel(l.seatId)} ` : ''}{l.text}</li>)}
          </ul>
        )}
        <div className="row">
          <button className="primary" onClick={() => download(`보고서-${name}.csv`, logsCsv(info, logs), 'text/csv')}>보고서 내려받기 (CSV)</button>
          <button onClick={() => download(`로그-${name}.json`, JSON.stringify({ info, logs }, null, 2), 'application/json')}>로그 JSON</button>
        </div>
        <div className="panel" style={{ background: '#f8fafc' }}>
          <p style={{ margin: 0 }}>영상은 처음부터 저장하지 않았습니다. 보관 대상은 의심 신호, 이벤트 로그, 확인 결과뿐입니다.</p>
          <p className="muted" style={{ margin: '6px 0 0' }}>
            보관 기간: 성적 이의신청 기간이 끝날 때까지(학교 규정), 분쟁 중인 기록만 끝날 때까지. 이후 자동 파기.
            <span className="planned">예정</span> 서버 보관과 자동 파기 예정일 계산은 학교 규정 연동 후 제공합니다. 시연에서는 이 기록이 브라우저 메모리에만 있으며 창을 닫으면 사라집니다.
          </p>
        </div>
        <button onClick={onRestart}>새 시험 준비</button>
      </div>
    </div>
  );
}
