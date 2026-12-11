import { useState } from 'react';
import { config, landmarkIndices } from '../../engine/config';
import type { Rect, SeatArea } from '../../engine/seats';
import { RESOLUTIONS, type CameraChoice } from '../../shared/camera';
import type { CameraNode, SeatStatus } from '../CameraNode';
import { CameraView } from '../components/CameraView';
import type { ExamInfo, User } from '../model';

// 시험 시작 전 화면: 로그인 → 시험 정보 → 카메라 연결 → 인식 확인과 승인 → 기준 수집 (SPEC 5.1, 5.2)

export const STEPS = ['로그인', '시험 정보', '카메라 연결', '인식 확인', '기준 수집', '시험 중', '종료'];

export function Steps({ cur }: { cur: number }) {
  return (
    <div className="steps">
      {STEPS.map((s, i) => (
        <span key={s} className={i === cur ? 'cur' : undefined}>{i > 0 && '› '}{s}</span>
      ))}
    </div>
  );
}

export const seatLabel = (id: string) => `${id.replace(/^seat-/, '')}번`;

// ---------------- 로그인 ----------------
export function Login({ onLogin }: { onLogin: (u: User) => void }) {
  const [id, setId] = useState('');
  return (
    <div className="page narrow">
      <Steps cur={0} />
      <div className="panel stack">
        <h1>시험 감독 보조</h1>
        <p className="muted">대면 종이 시험에서 한 학생에게만 되풀이되는 움직임을 표시합니다. 판정은 감독관이 합니다. 영상은 저장하지 않습니다.</p>
        <label className="field">
          학교 계정
          <input value={id} onChange={(e) => setId(e.target.value)} placeholder="예: proctor01 (admin으로 시작하면 관리자)" autoFocus
            onKeyDown={(e) => e.key === 'Enter' && id.trim() && onLogin({ id: id.trim(), role: id.trim().startsWith('admin') ? 'admin' : 'proctor' })} />
        </label>
        <button className="primary" disabled={!id.trim()} onClick={() => onLogin({ id: id.trim(), role: id.trim().startsWith('admin') ? 'admin' : 'proctor' })}>
          로그인
        </button>
        <p className="muted"><span className="planned">예정</span> 시연용 가짜 계정입니다. 학교 계정 인증과 권한 연동은 예정입니다.</p>
      </div>
    </div>
  );
}

// ---------------- 시험 정보 ----------------
export function ExamForm({ user, onNext }: { user: User; onNext: (info: ExamInfo) => void }) {
  const [info, setInfo] = useState<ExamInfo>({
    subject: '', room: '', scheduledAt: '10:00', durationMin: 60, examinees: 1, baselineSec: config.baselineSec,
  });
  const set = <K extends keyof ExamInfo>(k: K, v: ExamInfo[K]) => setInfo({ ...info, [k]: v });
  const ok = info.subject.trim() && info.room.trim() && info.durationMin > 0 && info.examinees > 0 && info.baselineSec > 0;
  return (
    <div className="page narrow">
      <Steps cur={1} />
      <div className="panel stack">
        <div className="row"><h1 style={{ margin: 0 }}>시험 정보</h1><span className="muted">{user.id} · {user.role === 'admin' ? '관리자' : '감독관'}</span></div>
        <p className="muted"><span className="planned">예정</span> 담당 시험 목록은 학사 시스템 연동 시 자동으로 불러옵니다. 시연에서는 직접 입력합니다.</p>
        <label className="field">과목<input value={info.subject} onChange={(e) => set('subject', e.target.value)} placeholder="예: 미적분학" /></label>
        <label className="field">강의실<input value={info.room} onChange={(e) => set('room', e.target.value)} placeholder="예: 공학관 301" /></label>
        <div className="row">
          <label className="field">예정 시각<input type="time" value={info.scheduledAt} onChange={(e) => set('scheduledAt', e.target.value)} /></label>
          <label className="field">시험 시간(분)<input type="number" min={1} value={info.durationMin} onChange={(e) => set('durationMin', Number(e.target.value))} style={{ width: 100 }} /></label>
          <label className="field">응시 인원<input type="number" min={1} value={info.examinees} onChange={(e) => set('examinees', Number(e.target.value))} style={{ width: 100 }} /></label>
        </div>
        <label className="field">
          기준 수집 시간(초)
          <input type="number" min={5} value={info.baselineSec} onChange={(e) => set('baselineSec', Number(e.target.value))} style={{ width: 120 }} />
          <span className="muted">실제 운영은 {config.baselineSec / 60}분. 시연에서는 짧게 줄일 수 있으며, 줄이면 화면에 표시됩니다.</span>
        </label>
        {ok && (
          <div className="panel" style={{ background: '#f8fafc' }}>
            <strong>{info.subject}</strong> · {info.room} · {info.scheduledAt} 예정 · {info.durationMin}분 · 응시 {info.examinees}명
            <p className="muted" style={{ margin: '6px 0 0' }}><span className="planned">예정</span> 좌석 배치도 미리보기는 학사 시스템 연동 후 표시합니다. 좌석 영역은 인식 확인 화면에서 지정합니다.</p>
          </div>
        )}
        <button className="primary" disabled={!ok} onClick={() => onNext(info)}>시험 준비 시작</button>
      </div>
    </div>
  );
}

// ---------------- 카메라 연결 ----------------
export function CameraConnect({
  node, connected, modelInfo, error, direction, setDirection, onConnect, onNext,
}: {
  node: CameraNode;
  connected: boolean;
  modelInfo: string;
  error: string | null;
  direction: string;
  setDirection: (s: string) => void;
  onConnect: (choice: CameraChoice, res: number) => void;
  onNext: () => void;
}) {
  const [choice, setChoice] = useState<CameraChoice>('facing:environment');
  const [res, setRes] = useState(0);
  return (
    <div className="page" style={{ maxWidth: 760 }}>
      <Steps cur={2} />
      <div className="panel stack">
        <h1>카메라 연결</h1>
        <div className="panel" style={{ background: '#f8fafc' }}>
          <div className="row"><strong>연결 코드</strong><span className="planned">예정 (단계 7)</span></div>
          <p className="muted" style={{ margin: '4px 0 0' }}>다른 기기(휴대폰·교실 PC)의 카메라를 코드로 연결하는 기능은 다음 단계에서 만듭니다. 지금은 이 기기 카메라만 연결합니다.</p>
        </div>
        <div className="row">
          <label className="field">카메라
            <select value={choice} onChange={(e) => setChoice(e.target.value)}>
              <option value="facing:environment">후면 카메라 (휴대폰)</option>
              <option value="facing:user">전면·노트북 카메라</option>
            </select>
          </label>
          <label className="field">해상도
            <select value={res} onChange={(e) => setRes(Number(e.target.value))}>
              {RESOLUTIONS.map((r, i) => <option key={r.label} value={i}>{r.label}</option>)}
            </select>
          </label>
          <label className="field">방향 이름<input value={direction} onChange={(e) => setDirection(e.target.value)} style={{ width: 120 }} /></label>
          <button className="primary" onClick={() => onConnect(choice, res)} style={{ alignSelf: 'end' }}>{connected ? '다시 연결' : '카메라 연결'}</button>
        </div>
        {error && <p className="bad">{error} → [다시 연결]을 누르세요.</p>}
        <table className="seatlist">
          <thead><tr><th>연결된 카메라</th><th>방향</th><th>상태</th><th>담당 좌석</th></tr></thead>
          <tbody>
            <tr>
              <td>이 기기 카메라 ({node.cameraId})</td>
              <td>{direction}</td>
              <td><span style={{ color: connected ? 'var(--ok)' : 'var(--lost)' }}>●</span> {connected ? `연결됨 · ${node.size.w}×${node.size.h} · ${modelInfo}` : '연결 안 됨'}</td>
              <td>인식 확인에서 지정</td>
            </tr>
          </tbody>
        </table>
        <div className="row"><button className="primary" disabled={!connected} onClick={onNext}>다음: 인식 확인</button></div>
      </div>
    </div>
  );
}

// ---------------- 인식 확인과 승인 ----------------
type Tool = 'none' | 'seat' | 'zone' | 'move';

export function Approve({
  node, info, seats, setSeats, zones, setZones, status, onApprove,
}: {
  node: CameraNode;
  info: ExamInfo;
  seats: SeatArea[];
  setSeats: (s: SeatArea[]) => void;
  zones: Rect[];
  setZones: (z: Rect[]) => void;
  status: { seats: SeatStatus[]; people: number; inSeats: number; fps: number } | null;
  onApprove: (partialSeats: string[]) => void;
}) {
  const [tool, setTool] = useState<Tool>('seat');
  const [moveSeat, setMoveSeat] = useState<string | null>(null);
  const [partialOk, setPartialOk] = useState(false);
  const [mirror, setMirror] = useState(false);
  const nJoints = landmarkIndices().length;
  const st = (id: string) => status?.seats.find((s) => s.seatId === id);
  const partial = seats.filter((s) => (st(s.id)?.joints ?? 0) > 0 && (st(s.id)?.joints ?? 0) < nJoints).map((s) => s.id);
  const empty = seats.filter((s) => !st(s.id) || st(s.id)!.status !== 'tracked').map((s) => s.id);
  const canApprove = seats.length > 0 && seats.length > empty.length && (partial.length === 0 || partialOk);

  const onRect = (r: Rect) => {
    if (tool === 'seat') {
      let n = seats.length + 1;
      while (seats.some((s) => s.id === `seat-${n}`)) n++;
      setSeats([...seats, { id: `seat-${n}`, rect: r }]);
    } else if (tool === 'zone') setZones([...zones, r]);
    else if (tool === 'move' && moveSeat) {
      setSeats(seats.map((s) => (s.id === moveSeat ? { ...s, rect: r } : s)));
      setMoveSeat(null);
      setTool('none');
    }
  };

  return (
    <div className="page">
      <Steps cur={3} />
      <h1>인식 확인과 승인</h1>
      <div className="approve">
        <div>
          <CameraView
            node={node} seats={seats} zones={zones} mirror={mirror}
            draw={tool === 'seat' || tool === 'zone' || (tool === 'move' && moveSeat) ? { kind: tool === 'zone' ? 'zone' : 'seat', onRect } : null}
          />
          <div className="row" style={{ marginTop: 8 }}>
            <button className={tool === 'seat' ? 'on' : ''} onClick={() => setTool('seat')}>영역 그리기</button>
            <button className={tool === 'zone' ? 'on' : ''} onClick={() => setTool('zone')}>통로 지정</button>
            <button className={tool === 'move' ? 'on' : ''} onClick={() => setTool('move')}>자리 이동 조정</button>
            <button className={tool === 'none' ? 'on' : ''} onClick={() => setTool('none')}>그리기 끄기</button>
            <button onClick={() => setZones(zones.slice(0, -1))} disabled={!zones.length}>마지막 통로 지우기</button>
            <label className="muted"><input type="checkbox" checked={mirror} onChange={(e) => setMirror(e.target.checked)} /> 좌우 반전 표시</label>
          </div>
          <p className="muted">
            {tool === 'seat' && '영상 위를 끌어 좌석 영역을 그립니다. 학생의 양 어깨 중점이 영역 안에 있으면 그 좌석입니다.'}
            {tool === 'zone' && '통로를 끌어 지정합니다. 통로 안의 사람은 분석하지 않습니다.'}
            {tool === 'move' && (moveSeat ? `${seatLabel(moveSeat)} 영역을 다시 그리세요.` : '배치표와 다른 자리에 앉은 경우: 오른쪽 목록에서 좌석을 고르고 실제 자리에 영역을 다시 그립니다.')}
            {tool === 'none' && '그리기 꺼짐.'}
          </p>
        </div>
        <div className="panel stack" style={{ alignContent: 'start' }}>
          <div>
            <strong style={{ fontSize: 20 }}>인식 {status?.inSeats ?? 0}명</strong> / 응시 {info.examinees}명
            <div className="muted">화면 전체 {status?.people ?? 0}명 중 좌석 밖·통로 {Math.max(0, (status?.people ?? 0) - (status?.inSeats ?? 0))}명은 분석 제외 · 처리 {status?.fps.toFixed(1) ?? '-'} FPS</div>
            {(status?.inSeats ?? 0) !== info.examinees && seats.length > 0 && <div className="warn">인식 인원과 응시 인원이 다릅니다. 좌석 영역을 확인하세요.</div>}
          </div>
          <table className="seatlist">
            <thead><tr><th>좌석</th><th>관절</th><th>상태</th><th /></tr></thead>
            <tbody>
              {seats.length === 0 && <tr><td colSpan={4} className="muted">왼쪽 영상에서 좌석 영역을 그리세요.</td></tr>}
              {seats.map((s) => {
                const x = st(s.id);
                const j = x?.status === 'tracked' ? x.joints : 0;
                return (
                  <tr key={s.id}>
                    <td>{seatLabel(s.id)}</td>
                    <td className={j === 0 ? 'bad' : j < nJoints ? 'warn' : undefined}>{j}/{nJoints}</td>
                    <td>{j === 0 ? '사람 없음' : j < nJoints ? '일부 관절 안 보임' : '정상'}</td>
                    <td style={{ whiteSpace: 'nowrap' }}>
                      {tool === 'move' && <button onClick={() => setMoveSeat(s.id)}>다시 그리기</button>}
                      <button onClick={() => setSeats(seats.filter((q) => q.id !== s.id))}>삭제</button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {partial.length > 0 && (
            <label className="warn">
              <input type="checkbox" checked={partialOk} onChange={(e) => setPartialOk(e.target.checked)} /> 부분 감시로 승인 ({partial.map(seatLabel).join(', ')}: 일부 관절이 안 보이는 채로 감시)
            </label>
          )}
          {empty.length > 0 && seats.length > 0 && <div className="muted">사람이 없는 좌석({empty.map(seatLabel).join(', ')})은 감시하지 않습니다.</div>}
          <button className="primary" disabled={!canApprove} onClick={() => onApprove(partialOk ? partial : [])}>승인하고 기준 수집 시작</button>
          <p className="muted">승인 시점에 앉아 있는 사람만 학생으로 셉니다. 이후 들어온 사람, 일어서서 이동하는 사람은 분석하지 않습니다. 얼굴 인식은 쓰지 않습니다.</p>
        </div>
      </div>
    </div>
  );
}

// ---------------- 기준 수집 ----------------
export function Baseline({
  info, seatIds, elapsedSec, seen, onStart,
}: {
  info: ExamInfo;
  seatIds: string[];
  elapsedSec: number;
  /** 좌석별 기준 수집 중 학생이 보인 비율 */
  seen: Record<string, number>;
  onStart: () => void;
}) {
  const done = elapsedSec >= info.baselineSec;
  const shortened = info.baselineSec < config.baselineSec;
  return (
    <div className="page narrow">
      <Steps cur={4} />
      <div className="panel stack">
        <h1>기준 수집</h1>
        <p style={{ fontSize: 18, fontWeight: 700, color: done ? 'var(--ok)' : 'var(--lost)' }}>
          {done ? '기준 수집 완료. 시험지를 배부하세요.' : '시험지를 아직 배부하지 마세요.'}
        </p>
        <progress value={Math.min(elapsedSec, info.baselineSec)} max={info.baselineSec} style={{ width: '100%', height: 18 }} />
        <div className="row muted">
          {Math.min(elapsedSec, info.baselineSec).toFixed(0)} / {info.baselineSec}초
          {shortened && <span className="planned">시연용으로 짧게 설정 (실제 운영 {config.baselineSec / 60}분)</span>}
        </div>
        <p className="muted" style={{ margin: 0 }}>시험지를 받기 전 학생들의 평소 움직임(버릇)을 기록합니다. 이때 한 동작은 시험 중 반복해도 신호를 내지 않습니다.</p>
        <table className="seatlist">
          <thead><tr><th>좌석</th><th>보인 비율</th><th>완료</th></tr></thead>
          <tbody>
            {seatIds.map((id) => {
              const r = seen[id] ?? 0;
              const ok = r >= config.baselineSeenRatio;
              return (
                <tr key={id}>
                  <td>{seatLabel(id)}</td>
                  <td>{(r * 100).toFixed(0)}%</td>
                  <td>{done ? (ok ? '✓' : <span className="warn">기록 부족</span>) : '수집 중'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <button className="primary" disabled={!done} onClick={onStart}>시험지 배부 완료, 시험 시작</button>
        <p className="muted">이 버튼을 누른 시각이 실제 시험 시작 시각이 됩니다.</p>
      </div>
    </div>
  );
}
