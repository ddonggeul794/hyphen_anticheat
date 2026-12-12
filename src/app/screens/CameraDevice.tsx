import { useEffect, useRef, useState } from 'react';
import type { Rect, SeatArea } from '../../engine/seats';
import { RESOLUTIONS, type CameraChoice } from '../../shared/camera';
import { RELAY_ERROR_TEXT, RelayClient, relayUrl, setRelayUrl, wakeRelay, type RelayState } from '../../shared/relay';
import { CameraNode, type NodeEvent } from '../CameraNode';
import { CameraView } from '../components/CameraView';
import { InstallCard } from '../components/InstallCard';
import { DIRECTIONS } from '../cameras';
import { LiveSender } from '../live';
import { mustDeliver, type CameraCommand, type CameraReport, type CameraReportBody } from '../protocol';
import { seatLabel } from './Setup';

// 카메라 기기 화면 (단계 7): 휴대폰·태블릿·노트북을 교실 카메라로 쓴다.
// 감독관 화면의 연결 코드를 넣으면 중계 서버로 이어진다. 분석은 이 기기 안에서 하고, 보내는 것은 의심 신호·좌석 상태·좌석 영역뿐이다.
// 영상은 저장하지 않는다. 감독관이 [실시간 영상]을 누른 동안에만 감독관 화면과 직접(WebRTC) 연결해 보여주고, 그때는 이 화면에 표시한다.

type Phase = 'setup' | 'baseline' | 'exam' | 'paused' | 'ended';
const PHASE_TEXT: Record<Phase, string> = {
  setup: '준비 중 · 좌석 영역을 그리고 감독관 승인을 기다립니다',
  baseline: '기준 수집 중',
  exam: '시험 감시 중',
  paused: '시험 정지 (분석 멈춤)',
  ended: '시험 종료',
};
type Tool = 'none' | 'seat' | 'zone' | 'move';

export function CameraDevice({ onBack }: { onBack: () => void }) {
  const [code, setCode] = useState('');
  const [name, setName] = useState('정면');
  const [url, setUrl] = useState(relayUrl());
  const [relayState, setRelayState] = useState<RelayState>('closed');
  const [joined, setJoined] = useState<string | null>(null);
  const [hostOn, setHostOn] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [choice, setChoice] = useState<CameraChoice>('facing:environment');
  const [res, setRes] = useState(0);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [modelInfo, setModelInfo] = useState('');
  const [camError, setCamError] = useState<string | null>(null);
  const [mirror, setMirror] = useState(false);
  const [preview, setPreview] = useState(true);

  const [seats, setSeats] = useState<SeatArea[]>([]);
  const [zones, setZones] = useState<Rect[]>([]);
  const [tool, setTool] = useState<Tool>('none');
  const [moveSeat, setMoveSeat] = useState<string | null>(null);
  const [registered, setRegistered] = useState<string[] | null>(null);
  const [phase, setPhase] = useState<Phase>('setup');
  const [status, setStatus] = useState<{ people: number; inSeats: number; fps: number } | null>(null);
  const [queued, setQueued] = useState(0);
  const [watching, setWatching] = useState(0);

  const relayRef = useRef<RelayClient | null>(null);
  const nodeRef = useRef<CameraNode | null>(null);
  const queueRef = useRef<CameraReport[]>([]);
  /** 감독관 화면에서 받은 좌석 고침 번호 */
  const revRef = useRef(0);
  const hostOnRef = useRef(false);
  const live = useRef({ seats, zones, name, cameraOpen, modelInfo, registered });
  live.current = { seats, zones, name, cameraOpen, modelInfo, registered };

  // ---- 감독관 화면으로 보내기 (끊긴 동안 신호는 모아 두었다가 다시 붙으면 보냄) ----
  const report = (r: CameraReportBody) => {
    const msg = { ...r, now: performance.now() } as CameraReport;
    const relay = relayRef.current;
    const ok = hostOnRef.current && relay?.state === 'open' && relay.send(msg);
    if (!ok && mustDeliver(msg)) {
      queueRef.current.push(msg);
      setQueued(queueRef.current.length);
    }
  };
  const flush = () => {
    const relay = relayRef.current;
    if (!relay || !hostOnRef.current) return;
    const q = queueRef.current;
    queueRef.current = [];
    for (const m of q) if (!relay.send(m)) queueRef.current.push(m);
    setQueued(queueRef.current.length);
  };
  const sendSetup = () => {
    const n = nodeRef.current;
    const l = live.current;
    report({ type: 'setup', rev: revRef.current, seats: l.seats, zones: l.zones, size: n?.size ?? { w: 0, h: 0 }, model: l.modelInfo, name: l.name, cameraOpen: l.cameraOpen });
  };

  const senderRef = useRef<LiveSender | null>(null);
  const sender = () => (senderRef.current ??= new LiveSender((r) => report(r), setWatching));

  const node = () => (nodeRef.current ??= new CameraNode('local', (e: NodeEvent) => {
    if (e.type === 'status') setStatus({ people: e.people, inSeats: e.inSeats, fps: e.fps });
    if (e.type === 'presence' && e.event.kind === 'registered') {
      const id = e.event.seatId;
      setRegistered((r) => (r && !r.includes(id) ? [...r, id] : r));
    }
    report(e);
  }));

  // ---- 감독관 화면에서 온 명령 ----
  const onCommand = (c: CameraCommand) => {
    const n = nodeRef.current;
    const t = performance.now();
    switch (c.cmd) {
      case 'setup':
        // 감독관 화면에서 좌석을 그림 (승인 뒤에는 잠김)
        if (live.current.registered) break;
        revRef.current = Math.max(revRef.current, c.rev);
        setSeats(c.seats);
        setZones(c.zones);
        setTool('none');
        break;
      case 'register': {
        if (!n || !live.current.cameraOpen) return report({ type: 'reply', reqId: c.reqId, ok: false });
        n.setSetup({ seats: live.current.seats, zones: live.current.zones, anchors: {} });
        const ids = n.register();
        setRegistered(ids);
        setTool('none');
        report({ type: 'reply', reqId: c.reqId, ok: ids.length > 0, ids });
        break;
      }
      case 'autoSeats': {
        if (!n || !live.current.cameraOpen || live.current.registered) return report({ type: 'reply', reqId: c.reqId, ok: false });
        report({ type: 'reply', reqId: c.reqId, ok: true, seats: n.autoSeats() });
        break;
      }
      case 'registerSeat': {
        const ok = !!n && n.registerSeat(c.seatId);
        if (ok) setRegistered((r) => (r && !r.includes(c.seatId) ? [...r, c.seatId] : r));
        report({ type: 'reply', reqId: c.reqId, ok });
        break;
      }
      case 'startBaseline': n?.startBaseline(t); setPhase('baseline'); break;
      case 'startExam': n?.startExam(t); setPhase('exam'); break;
      case 'setMode': n?.setMode(c.seatId, c.mode); break;
      case 'setPaused': n?.setPaused(c.on); setPhase(c.on ? 'paused' : 'exam'); break;
      case 'setPatrol': n?.setPatrol(c.on); break;
      case 'setChecking': n?.setChecking(c.seatId, c.on); break;
      case 'live':
        if (c.on) void sender().start(c.sid, n?.mediaStream ?? null, n);
        else sender().stop(c.sid);
        break;
      case 'rtc': void sender().answer(c.sid, c.sdp); break;
      case 'reject':
        setError(`감독관 화면이 연결을 받지 않았습니다: ${c.reason}`);
        relayRef.current?.stop();
        setJoined(null);
        break;
      case 'end':
        senderRef.current?.stopAll();
        n?.close();
        setCameraOpen(false);
        setPhase('ended');
        break;
      default: break;
    }
  };
  const cmdRef = useRef(onCommand);
  cmdRef.current = onCommand;

  const connect = () => {
    setError(null);
    if (url !== relayUrl()) setRelayUrl(url);
    relayRef.current?.stop();
    const relay = new RelayClient((e) => {
      switch (e.t) {
        case 'state': setRelayState(e.state); break;
        case 'joined':
          setJoined(e.cameraId);
          hostOnRef.current = e.host;
          setHostOn(e.host);
          sendSetup();
          flush();
          break;
        case 'host':
          hostOnRef.current = e.on;
          setHostOn(e.on);
          if (!e.on) senderRef.current?.stopAll();
          if (e.on) { sendSetup(); flush(); }
          break;
        case 'msg': if (e.from === 'host') cmdRef.current(e.data as CameraCommand); break;
        case 'error':
          setError(RELAY_ERROR_TEXT[e.reason] ?? e.reason);
          if (e.reason === 'no_room') {
            setJoined(null);
            hostOnRef.current = false;
            setHostOn(false);
          }
          break;
        case 'closed':
          senderRef.current?.stopAll();
          if (e.reason === 'ended') {
            // 감독관이 시험을 끝냄: 카메라를 끄고 종료 화면
            nodeRef.current?.close();
            setCameraOpen(false);
            setPhase('ended');
          } else setError(RELAY_ERROR_TEXT[e.reason] ?? e.reason);
          setJoined(null);
          hostOnRef.current = false;
          setHostOn(false);
          break;
        default: break;
      }
    }, url);
    relayRef.current = relay;
    void wakeRelay(url);
    relay.join(code.trim(), name);
  };

  const openCamera = async () => {
    setCamError(null);
    const r = RESOLUTIONS[res] ?? RESOLUTIONS[0];
    try {
      setModelInfo(await node().open(choice, r.width, r.height, import.meta.env.BASE_URL));
      setCameraOpen(true);
    } catch (err) {
      setCameraOpen(false);
      setCamError(`카메라를 열 수 없습니다: ${String(err)}`);
    }
  };

  // 좌석 영역·카메라 상태가 바뀌면 감독관 화면에 알린다 (승인 전 미리보기용으로 분석기에도 반영)
  useEffect(() => {
    if (!registered) nodeRef.current?.setSetup({ seats, zones, anchors: {} });
    if (joined) sendSetup();
  }, [seats, zones, cameraOpen, modelInfo, name, joined]);

  // 휴대폰 화면이 꺼지면 카메라가 멈추므로, 카메라가 열려 있는 동안 화면 꺼짐을 막는다
  useEffect(() => {
    if (!cameraOpen || !('wakeLock' in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    let gone = false;
    const take = () => navigator.wakeLock.request('screen').then((l) => { if (gone) void l.release(); else lock = l; }, () => undefined);
    void take();
    const onVis = () => document.visibilityState === 'visible' && void take();
    document.addEventListener('visibilitychange', onVis);
    return () => {
      gone = true;
      document.removeEventListener('visibilitychange', onVis);
      void lock?.release();
    };
  }, [cameraOpen]);

  useEffect(() => () => {
    senderRef.current?.stopAll();
    relayRef.current?.stop();
    nodeRef.current?.dispose();
  }, []);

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
  const locked = registered !== null;
  const dot = (ok: boolean) => <span style={{ color: ok ? 'var(--ok)' : 'var(--lost)' }}>●</span>;

  return (
    <div className="page" style={{ maxWidth: 980 }}>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h1 style={{ margin: 0 }}>카메라 기기</h1>
        {!joined && <button onClick={onBack}>감독관 화면으로</button>}
      </div>
      <p className="muted">이 기기를 교실 카메라로 씁니다. 영상은 저장하지 않습니다. 감독관 화면에는 의심 신호와 좌석 상태만 가고, 감독관이 [실시간 영상]을 누른 동안에만 영상이 감독관 화면에 직접 보입니다.</p>

      {phase === 'ended' ? null : !joined ? (
        <div className="panel stack">
          <strong>1. 연결 코드 입력</strong>
          <div className="row">
            <label className="field">연결 코드 (감독관 화면에 표시된 6자리)
              <input value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} inputMode="numeric"
                style={{ fontSize: 28, letterSpacing: 6, width: 200 }} placeholder="000000" autoFocus />
            </label>
            <label className="field">카메라 방향
              <div className="row" role="group" aria-label="카메라 방향">
                {DIRECTIONS.map((d) => <button key={d} type="button" className={name === d ? 'on' : ''} onClick={() => setName(d)}>{d}</button>)}
              </div>
            </label>
            <button className="primary" style={{ alignSelf: 'end' }} disabled={code.length !== 6 || relayState === 'connecting'} onClick={connect}>
              {relayState === 'connecting' ? '연결 중…' : '연결'}
            </button>
          </div>
          {relayState === 'connecting' && <p className="muted">처음 연결은 서버가 깨어나느라 30초~1분 걸릴 수 있습니다.</p>}
          {error && <p className="bad">{error}</p>}
          <details>
            <summary className="muted">중계 서버 주소</summary>
            <input value={url} onChange={(e) => setUrl(e.target.value)} style={{ width: '100%' }} />
          </details>
        </div>
      ) : (
        <div className="panel row" style={{ justifyContent: 'space-between' }}>
          <div>
            <strong>{name}</strong> ({joined}) · 중계 서버 {dot(relayState === 'open')} {relayState === 'open' ? '연결됨' : '다시 연결 중'}
            {' · '}감독관 화면 {dot(hostOn)} {hostOn ? '연결됨' : '연결 안 됨'}
            {queued > 0 && <span className="warn"> · 보내지 못한 신호 {queued}건 (다시 연결되면 보냄)</span>}
          </div>
          <strong>{PHASE_TEXT[phase]}</strong>
        </div>
      )}
      {joined && error && <p className="bad">{error}</p>}
      {watching > 0 && (
        <div className="linkbar" style={{ background: '#fff7ed', color: '#9a3412', borderColor: '#fdba74' }}>
          ● 감독관이 이 카메라의 실시간 영상을 보는 중입니다 (두 기기 직접 연결, 저장 안 함)
        </div>
      )}

      {joined && phase !== 'ended' && (
        <div className="panel stack" style={{ marginTop: 12 }}>
          <strong>2. 카메라 열기</strong>
          <div className="row">
            <label className="field">카메라
              <select value={choice} onChange={(e) => setChoice(e.target.value)} disabled={locked}>
                <option value="facing:environment">후면 카메라 (휴대폰)</option>
                <option value="facing:user">전면·노트북 카메라</option>
              </select>
            </label>
            <label className="field">해상도
              <select value={res} onChange={(e) => setRes(Number(e.target.value))} disabled={locked}>
                {RESOLUTIONS.map((r, i) => <option key={r.label} value={i}>{r.label}</option>)}
              </select>
            </label>
            <button className="primary" style={{ alignSelf: 'end' }} onClick={() => void openCamera()} disabled={locked && cameraOpen}>
              {cameraOpen ? '다시 열기' : '카메라 열기'}
            </button>
            {cameraOpen && <span className="muted" style={{ alignSelf: 'end' }}>{nodeRef.current?.size.w}×{nodeRef.current?.size.h} · {modelInfo} · {status?.fps.toFixed(1) ?? '-'} FPS</span>}
          </div>
          {camError && <p className="bad">{camError}</p>}
        </div>
      )}

      {joined && cameraOpen && nodeRef.current && (
        <div className="approve" style={{ marginTop: 12 }}>
          <div>
            {preview ? (
              <CameraView
                node={nodeRef.current} seats={seats} zones={zones} mirror={mirror} registered={registered ?? []}
                draw={!locked && (tool === 'seat' || tool === 'zone' || (tool === 'move' && moveSeat)) ? { kind: tool === 'zone' ? 'zone' : 'seat', onRect } : null}
              />
            ) : (
              <div className="panel muted" style={{ textAlign: 'center', padding: 40 }}>미리보기 꺼짐 · 분석은 계속합니다</div>
            )}
            <div className="row" style={{ marginTop: 8 }}>
              {!locked && <>
                <button onClick={() => { const found = nodeRef.current?.autoSeats() ?? []; if (found.length) setSeats(found); }}>좌석 자동으로 찾기</button>
                <button className={tool === 'seat' ? 'on' : ''} onClick={() => setTool('seat')}>영역 그리기</button>
                <button className={tool === 'zone' ? 'on' : ''} onClick={() => setTool('zone')}>통로 지정</button>
                <button className={tool === 'move' ? 'on' : ''} onClick={() => setTool('move')}>자리 이동 조정</button>
                <button className={tool === 'none' ? 'on' : ''} onClick={() => setTool('none')}>그리기 끄기</button>
                <button onClick={() => setZones(zones.slice(0, -1))} disabled={!zones.length}>마지막 통로 지우기</button>
              </>}
              <label className="muted"><input type="checkbox" checked={mirror} onChange={(e) => setMirror(e.target.checked)} /> 좌우 반전 표시</label>
              <label className="muted"><input type="checkbox" checked={preview} onChange={(e) => setPreview(e.target.checked)} /> 미리보기</label>
            </div>
          </div>
          <div className="panel stack" style={{ alignContent: 'start' }}>
            <strong>3. 좌석 영역</strong>
            {locked
              ? <p className="muted" style={{ margin: 0 }}>감독관이 승인해 좌석 영역이 잠겼습니다. 카메라를 움직이지 마세요.</p>
              : <p className="muted" style={{ margin: 0 }}>좌석은 감독관 화면(인식 확인)에서 자동으로 찾습니다. 못 찾으면 감독관 화면이나 여기서 직접 그립니다. 어느 쪽에서 고쳐도 양쪽에 같이 보입니다.</p>}
            <div className="muted">인식 {status?.inSeats ?? 0}명 · 화면 전체 {status?.people ?? 0}명</div>
            <table className="seatlist">
              <tbody>
                {seats.length === 0 && <tr><td className="muted">아직 좌석이 없습니다.</td></tr>}
                {seats.map((s) => (
                  <tr key={s.id}>
                    <td>{seatLabel(s.id)}</td>
                    <td>{registered ? (registered.includes(s.id) ? '감시 중' : '빈 좌석') : ''}</td>
                    <td style={{ whiteSpace: 'nowrap' }}>
                      {!locked && tool === 'move' && <button onClick={() => setMoveSeat(s.id)}>다시 그리기</button>}
                      {!locked && <button onClick={() => setSeats(seats.filter((q) => q.id !== s.id))}>삭제</button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {tool === 'move' && !locked && <p className="muted">{moveSeat ? `${seatLabel(moveSeat)} 영역을 다시 그리세요.` : '목록에서 좌석을 고르고 실제 자리에 다시 그립니다.'}</p>}
            <p className="muted">카메라를 세워 두는 동안 화면이 꺼지지 않게 합니다. 이 창을 닫거나 새로고침하지 마세요.</p>
          </div>
        </div>
      )}

      {!joined && phase !== 'ended' && <InstallCard />}

      {phase === 'ended' && (
        <div className="panel" style={{ marginTop: 12 }}>
          <strong>시험이 끝났습니다.</strong> 카메라를 껐습니다. 이 창을 닫아도 됩니다. 이 기기에는 영상도 기록도 남지 않습니다.
        </div>
      )}
    </div>
  );
}
