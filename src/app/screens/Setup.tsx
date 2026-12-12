import { useEffect, useState } from 'react';
import { config, landmarkIndices } from '../../engine/config';
import type { Rect, SeatArea } from '../../engine/seats';
import { RESOLUTIONS, type CameraChoice } from '../../shared/camera';
import { camNoOfSeat, DIRECTIONS, seatLabel, seatPrefix } from '../cameras';
import { RemoteLiveView } from '../components/RemoteLiveView';
import type { LiveState } from '../live';
import type { CameraNode, SeatStatus } from '../CameraNode';
import { CameraView } from '../components/CameraView';
import { InstallCard } from '../components/InstallCard';
import { formatClock, type ExamInfo, type User } from '../model';
import { relayUrl, setRelayUrl, type RelayState, type RoomInfo } from '../../shared/relay';

// 시험 시작 전 화면: 로그인 → 시험 정보 → 카메라 연결 → 인식 확인과 승인 → 기준 수집 (SPEC 5.1, 5.2)

export const STEPS = ['로그인', '시험 정보', '카메라 연결', '인식 확인', '기준 수집', '시험 중', '종료'];

/** cur는 STEPS의 번호. 기준 수집을 끈 설정이면 그 단계는 보이지 않는다 */
export function Steps({ cur }: { cur: number }) {
  return (
    <div className="steps">
      {STEPS.map((s, i) => (i === 4 && !config.baselineEnabled ? null : (
        <span key={s} className={i === cur ? 'cur' : undefined}>{i > 0 && '› '}{s}</span>
      )))}
    </div>
  );
}

export { seatLabel };

// ---------------- 로그인 ----------------
export function Login({ onLogin, onCameraMode }: { onLogin: (u: User) => void; onCameraMode: () => void }) {
  const [id, setId] = useState('');
  return (
    <div className="page narrow">
      <Steps cur={0} />
      <div className="panel stack">
        <h1>Repeat Watch</h1>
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
      <div className="panel stack" style={{ marginTop: 12 }}>
        <strong>카메라로 쓸 기기인가요?</strong>
        <p className="muted" style={{ margin: 0 }}>교실에 세워 둘 휴대폰·태블릿·노트북이면 로그인 없이 감독관 화면의 연결 코드만 입력합니다.</p>
        <button onClick={onCameraMode}>이 기기를 카메라로 쓰기</button>
      </div>
      <InstallCard />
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
        {config.baselineEnabled && <label className="field">
          기준 수집 시간(초)
          <input type="number" min={5} value={info.baselineSec} onChange={(e) => set('baselineSec', Number(e.target.value))} style={{ width: 120 }} />
          <span className="muted">실제 운영은 {config.baselineSec / 60}분. 시연에서는 짧게 줄일 수 있으며, 줄이면 화면에 표시됩니다.</span>
        </label>}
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
export type RemoteCamera = {
  cameraId: string;
  /** 감독관 화면에서 붙인 카메라 번호 (1부터) */
  camNo: number;
  name: string;
  /** 카메라 기기에서 그린 좌석 (id에 카메라 번호가 붙어 있음) */
  seats: SeatArea[];
  zones: Rect[];
  on: boolean;
  cameraOpen: boolean;
  size: { w: number; h: number };
  model: string;
};

export function CameraConnect({
  user, room, relayState, relayError, onRenew, onRetryRelay, remotes, onRemove,
  node, localConnected, modelInfo, error, direction, setDirection, onConnect, onNext,
}: {
  user: User;
  room: RoomInfo | null;
  relayState: RelayState;
  relayError: string | null;
  onRenew: () => void;
  onRetryRelay: () => void;
  /** 연결 코드로 붙은 카메라 기기들 (최대 config.maxCameras) */
  remotes: RemoteCamera[];
  onRemove: (cameraId: string) => void;
  /** 이 기기 카메라 */
  node: CameraNode | null;
  localConnected: boolean;
  modelInfo: string;
  error: string | null;
  direction: string;
  setDirection: (s: string) => void;
  onConnect: (choice: CameraChoice, res: number) => void;
  onNext: () => void;
}) {
  const [choice, setChoice] = useState<CameraChoice>('facing:environment');
  const [res, setRes] = useState(0);
  const [hide, setHide] = useState(false);
  const [url, setUrl] = useState(relayUrl());
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  const left = room ? Math.max(0, room.expiresAt - now) : 0;
  const remoteReady = remotes.length > 0 && remotes.every((r) => r.on && r.cameraOpen);
  const ready = remoteReady || localConnected;
  const dot = (ok: boolean) => <span style={{ color: ok ? 'var(--ok)' : 'var(--lost)' }}>●</span>;
  return (
    <div className="page" style={{ maxWidth: 820 }}>
      <Steps cur={2} />
      <div className="panel stack">
        <h1>카메라 연결</h1>
        <div className="panel" style={{ background: '#f8fafc' }}>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <strong>연결 코드</strong>
            <span className="muted">{user.role === 'admin' ? '관리자' : '감독관'}만 보는 화면 · 시험마다 새로 만들고 시험이 끝나면 만료</span>
          </div>
          {room ? (
            <div className="row" style={{ alignItems: 'center', marginTop: 6 }}>
              <span className="code" aria-label="연결 코드">{hide ? '••••••' : `${room.code.slice(0, 3)} ${room.code.slice(3)}`}</span>
              <span className={left > 0 ? 'muted' : 'bad'}>{left > 0 ? `남은 유효 시간 ${formatClock(left)}` : '만료됨 (이미 연결된 카메라는 유지)'}</span>
              <button onClick={() => setHide(!hide)}>{hide ? '코드 보이기' : '코드 가리기'}</button>
              <button onClick={onRenew}>새 코드</button>
            </div>
          ) : (
            <p className="muted" style={{ margin: '6px 0 0' }}>
              {relayState === 'connecting' ? '중계 서버에 연결 중… (처음에는 서버가 깨어나느라 30초~1분 걸릴 수 있음)' : '중계 서버에 연결되지 않았습니다.'}
            </p>
          )}
          {relayError && <p className="bad" style={{ margin: '6px 0 0' }}>{relayError} <button onClick={onRetryRelay}>다시 시도</button></p>}
          <details style={{ marginTop: 6 }}>
            <summary className="muted">중계 서버 주소</summary>
            <div className="row">
              <input value={url} onChange={(e) => setUrl(e.target.value)} style={{ flex: 1, minWidth: 240 }} />
              <button onClick={() => { setRelayUrl(url); onRetryRelay(); }}>저장하고 다시 연결</button>
            </div>
            <p className="muted" style={{ margin: 0 }}>비우고 저장하면 기본 주소로 돌아갑니다. 카메라 기기에도 같은 주소를 넣어야 합니다.</p>
          </details>
          <p className="muted" style={{ margin: '6px 0 0' }}>
            카메라로 쓸 휴대폰·태블릿에서 이 앱 주소를 열고 [이 기기를 카메라로 쓰기] → 코드를 입력합니다. 같은 코드로 최대 {config.maxCameras}대까지 붙일 수 있고,
            카메라 방향(정면·후면)을 고르고 카메라를 열면, 좌석은 다음 화면에서 자동으로 찾습니다. 평소에는 의심 신호와 좌석 상태만 오고, 영상은 [실시간 영상]을 누른 동안에만 두 기기가 직접 연결해 보여줍니다 (저장 안 함).
          </p>
        </div>

        <table className="seatlist">
          <thead><tr><th>연결된 카메라</th><th>방향</th><th>상태</th><th>담당 좌석</th></tr></thead>
          <tbody>
            {!remotes.length && !localConnected && <tr><td colSpan={4} className="muted">아직 연결된 카메라가 없습니다.</td></tr>}
            {remotes.map((remote) => (
              <tr key={remote.cameraId}>
                <td>카메라 {remote.camNo} · 다른 기기</td>
                <td>{remote.name}</td>
                <td>{dot(remote.on && remote.cameraOpen)} {!remote.on ? '연결 끊김' : remote.cameraOpen ? `연결됨 · ${remote.size.w}×${remote.size.h} · ${remote.model}` : '연결됨 · 카메라 열기 기다리는 중'}</td>
                <td style={{ whiteSpace: 'nowrap' }}>{remote.seats.length ? `${remote.seats.length}석` : '카메라 기기에서 지정'} <button onClick={() => onRemove(remote.cameraId)}>빼기</button></td>
              </tr>
            ))}
            {localConnected && node && (
              <tr>
                <td>이 기기 카메라</td>
                <td>{direction}</td>
                <td>{dot(true)} 연결됨 · {node.size.w}×{node.size.h} · {modelInfo}</td>
                <td>인식 확인에서 지정</td>
              </tr>
            )}
          </tbody>
        </table>

        {remotes.length > 1 && <p className="muted" style={{ margin: 0 }}>카메라마다 맡은 좌석을 따로 분석합니다. 좌석 영역이 겹치지 않게 그리세요. <span className="planned">예정</span> 한 좌석을 두 방향 카메라로 함께 보는 분석(한쪽이 가려져도 이어 감시)은 예정입니다.</p>}

        <details open={!!error}>
          <summary className="muted">다른 기기 없이 이 기기 카메라로 진행 (감독관 화면과 카메라가 같은 기기)</summary>
          <div className="row" style={{ marginTop: 8 }}>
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
            <label className="field">카메라 방향
              <div className="row" role="group" aria-label="카메라 방향">
                {DIRECTIONS.map((d) => <button key={d} type="button" className={direction === d ? 'on' : ''} onClick={() => setDirection(d)}>{d}</button>)}
              </div>
            </label>
            <button className="primary" disabled={remotes.length > 0} onClick={() => onConnect(choice, res)} style={{ alignSelf: 'end' }}>{localConnected ? '다시 연결' : '이 기기 카메라 연결'}</button>
          </div>
          {remotes.length > 0 && <p className="muted">다른 기기 카메라가 연결돼 있어 쓸 수 없습니다. 이 기기 카메라는 다른 기기 없이 한 대로 진행할 때만 씁니다.</p>}
          {error && <p className="bad">{error} → [다시 연결]을 누르세요.</p>}
        </details>
        <div className="row">
          <button className="primary" disabled={!ready} onClick={onNext}>다음: 인식 확인</button>
          {remotes.length > 0 && !remoteReady && <span className="muted">모든 카메라가 연결되고 카메라를 연 뒤 넘어갈 수 있습니다 (안 쓰는 카메라는 [빼기]).</span>}
        </div>
      </div>
    </div>
  );
}

// ---------------- 인식 확인과 승인 ----------------
type Tool = 'none' | 'seat' | 'zone' | 'move';

export function Approve({
  node, cameras, onCameraSetup, onAutoSeats, openLive, info, seats, setSeats, zones, setZones, status, onApprove,
}: {
  onCameraSetup: (cameraId: string, seats: SeatArea[], zones: Rect[]) => void;
  /** 좌석 자동 찾기 (null = 이 기기 카메라). 찾은 사람 수 */
  onAutoSeats: (cameraId: string | null) => Promise<number>;
  openLive: (cameraId: string, onState: (s: LiveState) => void) => () => void;
  /** 같은 기기 카메라면 영상 위에서 그린다. 다른 기기 카메라면(null) 그 기기에서 그린 좌석 배치만 보인다 */
  node: CameraNode | null;
  /** 다른 기기 카메라들 (카메라마다 좌석 배치를 따로 보여준다) */
  cameras: RemoteCamera[];
  info: ExamInfo;
  seats: SeatArea[];
  setSeats: (s: SeatArea[]) => void;
  zones: Rect[];
  setZones: (z: Rect[]) => void;
  status: { seats: SeatStatus[]; people: number; inSeats: number; fps: number } | null;
  onApprove: (partialSeats: string[]) => Promise<string | null>;
}) {
  const [busy, setBusy] = useState(false);
  const [approveErr, setApproveErr] = useState<string | null>(null);
  const [tool, setTool] = useState<Tool>('none');
  const [autoMsg, setAutoMsg] = useState<Record<string, string>>({});
  const [manual, setManual] = useState(false);
  const [moveSeat, setMoveSeat] = useState<string | null>(null);
  const [mirror, setMirror] = useState(false);
  const [camSel, setCamSel] = useState<string | null>(cameras[0]?.cameraId ?? null);
  const cam = cameras.find((c) => c.cameraId === camSel) ?? cameras[0] ?? null;

  // 좌석 자동 찾기: 카메라마다 앉은 사람으로 좌석을 만든다. 못 찾으면 감독관이 직접 그린다
  const runAuto = async (cameraId: string | null, label: string) => {
    const key = cameraId ?? 'local';
    setAutoMsg((m) => ({ ...m, [key]: `${label}: 찾는 중…` }));
    const n = await onAutoSeats(cameraId);
    setAutoMsg((m) => ({ ...m, [key]: n ? `${label}: ${n}명을 찾아 좌석을 만들었습니다.` : `${label}: 앉은 사람을 찾지 못했습니다. 카메라 방향을 확인하거나 직접 그리세요.` }));
    if (!n) setManual(true);
  };
  const autoKey = cam?.cameraId ?? 'local';
  // 처음 들어오면 좌석이 없는 카메라는 자동으로 찾는다 (카메라가 사람을 볼 시간을 조금 준다)
  useEffect(() => {
    const t = setTimeout(() => {
      if (node && seats.length === 0) void runAuto(null, '이 기기 카메라');
      for (const c of cameras) if (c.seats.length === 0) void runAuto(c.cameraId, `카메라 ${c.camNo}`);
    }, 1500);
    return () => clearTimeout(t);
  }, []);
  const nJoints = landmarkIndices().length;
  const st = (id: string) => status?.seats.find((s) => s.seatId === id);
  const partial = seats.filter((s) => (st(s.id)?.joints ?? 0) > 0 && (st(s.id)?.joints ?? 0) < nJoints).map((s) => s.id);
  const empty = seats.filter((s) => !st(s.id) || st(s.id)!.status !== 'tracked').map((s) => s.id);
  // 일부 관절이 안 보이는 좌석(측면 카메라 등)도 그대로 승인한다: 보이는 부위만 분석하고, 시험 중 다시 보이면 그 부위도 분석에 들어간다
  const canApprove = seats.length > 0 && seats.length > empty.length;

  // 좌석·통로 고치기: 이 기기 카메라면 바로, 다른 기기 카메라면 고른 카메라의 것을 고쳐 그 기기로 보낸다
  const curSeats = node ? seats : cam?.seats ?? [];
  const curZones = node ? zones : cam?.zones ?? [];
  const edit = (ns: SeatArea[], nz: Rect[]) => {
    if (node) { setSeats(ns); setZones(nz); } else if (cam) onCameraSetup(cam.cameraId, ns, nz);
  };
  const removeSeat = (id: string) => {
    if (node) return setSeats(seats.filter((q) => q.id !== id));
    const c = cameras.find((x) => x.camNo === camNoOfSeat(id));
    if (c) onCameraSetup(c.cameraId, c.seats.filter((q) => q.id !== id), c.zones);
  };
  const onRect = (r: Rect) => {
    if (tool === 'seat') {
      const pre = node || !cam ? '' : seatPrefix(cam.camNo);
      let n = curSeats.length + 1;
      while (curSeats.some((s) => s.id === `${pre}seat-${n}`)) n++;
      edit([...curSeats, { id: `${pre}seat-${n}`, rect: r }], curZones);
    } else if (tool === 'zone') edit(curSeats, [...curZones, r]);
    else if (tool === 'move' && moveSeat) {
      edit(curSeats.map((s) => (s.id === moveSeat ? { ...s, rect: r } : s)), curZones);
      setMoveSeat(null);
      setTool('none');
    }
  };
  const drawProp = tool === 'seat' || tool === 'zone' || (tool === 'move' && moveSeat) ? { kind: tool === 'zone' ? 'zone' as const : 'seat' as const, onRect } : null;
  const tools = (
    <div className="row" style={{ marginTop: 8 }}>
      <button className={tool === 'seat' ? 'on' : ''} onClick={() => setTool('seat')}>영역 그리기</button>
      <button className={tool === 'zone' ? 'on' : ''} onClick={() => setTool('zone')}>통로 지정</button>
      <button className={tool === 'move' ? 'on' : ''} onClick={() => setTool('move')}>자리 이동 조정</button>
      <button className={tool === 'none' ? 'on' : ''} onClick={() => setTool('none')}>그리기 끄기</button>
      <button onClick={() => edit(curSeats, curZones.slice(0, -1))} disabled={!curZones.length}>마지막 통로 지우기</button>
      {node && <label className="muted"><input type="checkbox" checked={mirror} onChange={(e) => setMirror(e.target.checked)} /> 좌우 반전 표시</label>}
    </div>
  );

  return (
    <div className="page">
      <Steps cur={3} />
      <h1>인식 확인과 승인</h1>
      <div className="approve">
        <div>
          {node ? (
            <CameraView node={node} seats={seats} zones={zones} mirror={mirror} draw={drawProp} />
          ) : cam ? (<>
            <div className="row" style={{ marginBottom: 6 }}>
              {cameras.map((c) => (
                <button key={c.cameraId} className={c.cameraId === cam.cameraId ? 'on' : ''} onClick={() => { setCamSel(c.cameraId); setMoveSeat(null); }}>
                  카메라 {c.camNo} · {c.name} ({c.seats.length}석)
                </button>
              ))}
            </div>
            <RemoteLiveView key={cam.cameraId} cam={cam} open={openLive} registered={[]} flagged={moveSeat ? [moveSeat] : []} hidden={[]} draw={drawProp} title={false} />
          </>) : <p className="muted">연결된 카메라가 없습니다.</p>}
          <div className="row" style={{ marginTop: 8 }}>
            <button className="primary" onClick={() => void runAuto(node ? null : cam?.cameraId ?? null, node ? '이 기기 카메라' : `카메라 ${cam?.camNo ?? ''}`)}>
              {curSeats.length ? '좌석 자동으로 다시 찾기' : '좌석 자동으로 찾기'}
            </button>
            <label className="muted"><input type="checkbox" checked={manual} onChange={(e) => { setManual(e.target.checked); if (!e.target.checked) setTool('none'); }} /> 직접 그리기 (자동으로 못 찾았거나 고칠 때)</label>
          </div>
          {autoMsg[autoKey] && <p className="muted" style={{ margin: '6px 0 0' }}>{autoMsg[autoKey]}</p>}
          {manual && tools}
          {manual && <p className="muted">
            {tool === 'seat' && '영상 위를 끌어 좌석 영역을 그립니다. 학생의 양 어깨 중점이 영역 안에 있으면 그 좌석입니다.'}
            {tool === 'zone' && '통로를 끌어 지정합니다. 통로 안의 사람은 분석하지 않습니다.'}
            {tool === 'move' && (moveSeat ? `${seatLabel(moveSeat)} 영역을 다시 그리세요.` : '배치표와 다른 자리에 앉은 경우: 오른쪽 목록에서 좌석을 고르고 실제 자리에 영역을 다시 그립니다.')}
            {tool === 'none' && '그리기 꺼짐.'}
          </p>}
          {!node && <p className="muted" style={{ margin: 0 }}>다른 기기 카메라 영상은 이 화면에 있는 동안만 직접 연결해 보여주고 저장하지 않습니다 (열람 기록이 남음). 좌석 영역은 그 카메라 기기로 보내집니다.</p>}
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
                    <td>{j === 0 ? '사람 없음' : j < nJoints ? '부분 감시 (보이는 부위만)' : '정상'}</td>
                    <td style={{ whiteSpace: 'nowrap' }}>
                      {tool === 'move' && (node || camNoOfSeat(s.id) === cam?.camNo) && <button onClick={() => setMoveSeat(s.id)}>다시 그리기</button>}
                      <button onClick={() => removeSeat(s.id)}>삭제</button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {partial.length > 0 && (
            <div className="muted">일부 관절이 안 보이는 좌석({partial.map(seatLabel).join(', ')})은 <strong>부분 감시</strong>로 승인됩니다. 보이는 부위만 분석하고, 시험 중 자세가 바뀌어 다시 보이면 그 부위도 분석합니다.</div>
          )}
          {empty.length > 0 && seats.length > 0 && <div className="muted">사람이 없는 좌석({empty.map(seatLabel).join(', ')})은 감시하지 않습니다.</div>}
          <button className="primary" disabled={!canApprove || busy} onClick={async () => {
            setBusy(true);
            setApproveErr(await onApprove(partial));
            setBusy(false);
          }}>{busy ? '승인 중…' : config.baselineEnabled ? '승인하고 기준 수집 시작' : '승인하고 시험 시작 (시험지 배부 완료)'}</button>
          {!config.baselineEnabled && <p className="muted" style={{ margin: 0 }}>누른 시각이 시험 시작 시각이 됩니다. 그 뒤로 한 학생에게 같은 동작이 {config.minRepeats}번 이상 되풀이되면 신호를 띄웁니다.</p>}
          {approveErr && <p className="bad">{approveErr}</p>}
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
