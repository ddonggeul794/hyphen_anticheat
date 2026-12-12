import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Rect, SeatArea } from '../engine/seats';
import { RESOLUTIONS, type CameraChoice } from '../shared/camera';
import { RELAY_ERROR_TEXT, RelayClient, wakeRelay, type RelayEvent, type RelayState, type RoomInfo } from '../shared/relay';
import { config } from '../engine/config';
import { CameraNode, type NodeEvent } from './CameraNode';
import { mergeStatus, seatPrefix, type CameraStatus } from './cameras';
import { LiveReceiver, type LiveState } from './live';
import { LocalLink, MultiLink, RemoteLink } from './link';
import type { CameraReport } from './protocol';
import {
  elapsedMs, logId, newClock, pauseClock, RESULT_TEXT, resumeClock,
  type ExamClock, type ExamInfo, type LogEntry, type ReviewResult, type User,
} from './model';
import { Monitor, type ExceptionInput } from './screens/Monitor';
import { CameraDevice } from './screens/CameraDevice';
import { Approve, Baseline, CameraConnect, ExamForm, Login, seatLabel, type RemoteCamera } from './screens/Setup';
import { Summary } from './screens/Summary';
import './app.css';

// 앱 빌드 (감독관 화면). 흐름: 로그인 → 시험 정보 → 카메라 연결 → 인식 확인·승인 → 기준 수집 → 시험 중 → 종료 (SPEC 5.1).
// 카메라는 두 가지: 연결 코드로 붙은 다른 기기 여러 대(중계 서버로 신호만 받음, 최대 config.maxCameras) 또는 이 기기 카메라 한 대.
// 화면은 MultiLink 하나로 명령을 보내고 NodeEvent만 받는다. 카메라마다 좌석을 따로 그리고, 좌석 id에 카메라 번호를 붙여 구분한다 (cameras.ts).
// 기준값은 src/engine/config.ts에서 읽는다 (개발 빌드에서 정한 값으로 고정).

type Screen = 'login' | 'exam' | 'camera' | 'approve' | 'baseline' | 'monitor' | 'summary';
type Status = CameraStatus;

const CAMERA_ID = 'local';
const GROUP_TEXT = { head: '머리', leftArm: '왼팔', rightArm: '오른팔' } as const;

export function App() {
  const [cameraMode, setCameraMode] = useState(() => location.hash === '#camera');
  if (cameraMode) return <CameraDevice onBack={() => { history.replaceState(null, '', location.pathname); setCameraMode(false); }} />;
  return <Supervisor onCameraMode={() => { history.replaceState(null, '', '#camera'); setCameraMode(true); }} />;
}

function Supervisor({ onCameraMode }: { onCameraMode: () => void }) {
  const [screen, setScreen] = useState<Screen>('login');
  const [user, setUser] = useState<User | null>(null);
  const [info, setInfo] = useState<ExamInfo | null>(null);

  const nodeRef = useRef<CameraNode | null>(null);
  const linkRef = useRef<MultiLink>(new MultiLink());
  /** 다른 기기 카메라에 붙인 번호 (1부터, 붙은 차례) */
  const camNoRef = useRef(0);
  const statusByCam = useRef<Record<string, Status>>({});
  const liveRef = useRef(new Map<string, LiveReceiver>());
  const [connected, setConnected] = useState(false);
  const relayRef = useRef<RelayClient | null>(null);
  const [room, setRoom] = useState<RoomInfo | null>(null);
  const [relayState, setRelayState] = useState<RelayState>('closed');
  const [relayError, setRelayError] = useState<string | null>(null);
  const [remotes, setRemotes] = useState<RemoteCamera[]>([]);
  const remotesRef = useRef(remotes);
  remotesRef.current = remotes;
  const approvedRef = useRef(false);
  const [modelInfo, setModelInfo] = useState('');
  const [camError, setCamError] = useState<string | null>(null);
  const [direction, setDirection] = useState('정면');

  const [seats, setSeats] = useState<SeatArea[]>([]);
  const [zones, setZones] = useState<Rect[]>([]);
  const [registered, setRegistered] = useState<string[]>([]);
  const [status, setStatus] = useState<Status | null>(null);

  const [logs, setLogs] = useState<LogEntry[]>([]);
  const prepT0 = useRef(0);
  const examStartRef = useRef<number | null>(null);
  const [clock, setClock] = useState<ExamClock>(newClock(60));
  const [baselineStart, setBaselineStart] = useState<number | null>(null);
  const seenRef = useRef<Record<string, { seen: number; total: number }>>({});
  const [patrol, setPatrol] = useState(false);
  const [paused, setPaused] = useState(false);
  const [now, setNow] = useState(performance.now());
  /** 시험을 다시 시작(배부 지연)하면 신호 묶음 번호가 처음부터 다시 매겨지므로 로그 id를 구분한다 */
  const epochRef = useRef(0);
  /** 합쳐진 신호 id → 팝업을 띄운 신호 id */
  const aliasRef = useRef(new Map<string, string>());
  const logsRef = useRef<LogEntry[]>([]);

  useEffect(() => {
    const id = setInterval(() => setNow(performance.now()), 500);
    return () => clearInterval(id);
  }, []);

  /** 시각(performance.now) → 로그 시각 (시험 시작 기준 ms, 시작 전에는 준비 시작 기준이었다가 시작 때 음수로 바뀜) */
  const atOf = (t: number) => t - (examStartRef.current ?? prepT0.current);
  const addLog = useCallback((e: Omit<LogEntry, 'id' | 'at'>, t = performance.now()) => {
    const entry: LogEntry = { ...e, id: logId(), at: atOf(t) };
    setLogs((prev) => [...prev, entry]);
    return entry;
  }, []);

  // ---- 카메라 기기에서 오는 이벤트 (단계 7에서는 중계 서버로 받는다) ----
  const onNodeEvent = (e: NodeEvent, cameraId = CAMERA_ID) => {
    if (e.type === 'status') {
      statusByCam.current[cameraId] = { seats: e.seats, people: e.people, inSeats: e.inSeats, fps: e.fps };
      setStatus(mergeStatus(Object.values(statusByCam.current)));
      if (screenRef.current === 'baseline') {
        for (const s of e.seats) {
          const r = (seenRef.current[s.seatId] ??= { seen: 0, total: 0 });
          r.total++;
          if (s.status === 'tracked') r.seen++;
        }
      }
      return;
    }
    if (e.type === 'presence') {
      const { seatId, kind, t } = e.event;
      if (kind === 'left') addLog({ kind: 'seat', code: 'left', seatId, text: '자리 비움 (예외 처리 없이 자리를 떠남)' }, t);
      else if (kind === 'registered') {
        setRegistered((r) => (r.includes(seatId) ? r : [...r, seatId]));
        addLog({ kind: 'seat', code: 'auto_register', seatId, text: `승인 때 안 보였던 학생이 ${config.autoRegisterSec}초 이상 보여 감시 시작 (자동 등록)` }, t);
      } else addLog({ kind: 'seat', code: 'returned', seatId, text: '자리로 돌아옴 · 자동 연결, 복귀 확인 필요' }, t);
      return;
    }
    const s = e.signal;
    let signalId = `${epochRef.current}:${s.id}`;
    // 같은 좌석·같은 부위에 확인 전 신호가 이미 있으면 그 팝업에 합친다 (한 동작이 올리기·내리기 두 묶음으로 잡혀도 팝업은 하나)
    signalId = aliasRef.current.get(signalId) ?? signalId;
    if (e.isNew && s.type === 'repeat') {
      const open = logsRef.current.find((l) => l.kind === 'signal' && l.status === 'pending' && l.seatId === s.seatId && l.signal?.type === 'repeat' && l.signal.group === s.group);
      if (open?.signalId) {
        aliasRef.current.set(signalId, open.signalId);
        signalId = open.signalId;
        setLogs((prev) => prev.map((l) => {
          if (l.id !== open.id || !l.signal) return l;
          const count = Math.max(l.signal.count ?? 0, s.count ?? 0);
          return { ...l, text: `반복 동작 의심 신호 (${s.group ? GROUP_TEXT[s.group] : ''} ${count}회)`, signal: { ...l.signal, count } };
        }));
        return;
      }
    }
    const detail = { type: s.type, group: s.group, count: s.count, firstAt: s.firstAt, centroid: s.centroid };
    const text = s.type === 'repeat'
      ? `반복 동작 의심 신호 (${s.group ? GROUP_TEXT[s.group] : ''} ${s.count}회)`
      : '카메라 가림 · 모든 방향에서 오래 안 보임';
    if (e.isNew) {
      // 신호가 생긴 시각으로 기록한다 (카메라 기기 연결이 끊긴 동안 모였다가 늦게 도착해도 타임라인 위치가 맞게)
      const es = examStartRef.current;
      const t = es !== null ? Math.min(performance.now(), es + s.lastAt) : performance.now();
      addLog({ kind: 'signal', code: s.type === 'repeat' ? 'signal_repeat' : 'signal_lost', seatId: s.seatId, text, status: 'pending', signalId, signal: detail }, t);
    } else {
      // 이미 낸 신호에 반복이 더해짐: 같은 로그의 횟수만 갱신 (확인했으면 다시 띄우지 않음)
      setLogs((prev) => prev.map((l) => {
        if (l.signalId !== signalId || l.kind !== 'signal' || !l.signal) return l;
        const count = Math.max(l.signal.count ?? 0, s.count ?? 0);
        return { ...l, text: `반복 동작 의심 신호 (${s.group ? GROUP_TEXT[s.group] : ''} ${count}회)`, signal: { ...l.signal, count } };
      }));
    }
  };
  logsRef.current = logs;
  const handlerRef = useRef(onNodeEvent);
  handlerRef.current = onNodeEvent;
  const screenRef = useRef(screen);
  screenRef.current = screen;

  const node = () => (nodeRef.current ??= new CameraNode(CAMERA_ID, (e) => handlerRef.current(e)));
  const link = () => linkRef.current;
  const localUsed = () => link().list().some((l) => l.kind === 'local');

  /** 승인 전에는 카메라 기기에서 그린 좌석을 모아 보여준다 */
  const updateRemote = (cameraId: string, f: (r: RemoteCamera) => RemoteCamera) => {
    const next = remotesRef.current.map((r) => (r.cameraId === cameraId ? f(r) : r));
    remotesRef.current = next;
    setRemotes(next);
    if (!approvedRef.current) setSeats(next.flatMap((r) => r.seats));
  };

  const removeRemote = (cameraId: string) => {
    relayRef.current?.send({ cmd: 'reject', reason: '감독관이 이 카메라를 뺐습니다.' }, cameraId);
    relayRef.current?.kick(cameraId);
    link().remove(cameraId);
    delete statusByCam.current[cameraId];
    setStatus(mergeStatus(Object.values(statusByCam.current)));
    const name = remotesRef.current.find((r) => r.cameraId === cameraId)?.name ?? cameraId;
    const next = remotesRef.current.filter((r) => r.cameraId !== cameraId);
    remotesRef.current = next;
    setRemotes(next);
    setSeats(next.flatMap((r) => r.seats));
    addLog({ kind: 'camera', code: 'camera_off', text: `카메라 뺌: 다른 기기 (${name})` });
  };

  /** 인식 확인 화면에서 감독관이 그린 좌석·통로 → 그 카메라 기기로 보낸다 */
  const setCameraSetup = (cameraId: string, seats: SeatArea[], zones: Rect[]) => {
    if (approvedRef.current) return;
    updateRemote(cameraId, (r) => ({ ...r, seats, zones }));
    link().get(cameraId)?.setSetup(seats, zones);
  };

  /** 좌석 자동 찾기: 카메라 하나(null이면 이 기기 카메라)에서 지금 앉은 사람마다 좌석을 만든다. 찾은 수 */
  const autoSeatsFor = async (cameraId: string | null): Promise<number> => {
    if (approvedRef.current) return 0;
    if (cameraId === null) {
      const l = link().list().find((x) => x.kind === 'local');
      const found = l ? await l.autoSeats() : [];
      if (found.length) setSeats(found);
      return found.length;
    }
    const found = (await link().get(cameraId)?.autoSeats()) ?? [];
    const cam = remotesRef.current.find((r) => r.cameraId === cameraId);
    if (found.length && cam) setCameraSetup(cameraId, found, cam.zones);
    return found.length;
  };

  /** 좌석을 그리려고 연 실시간 영상: 시험 중 열람과 같이 기록을 남긴다 */
  const openSetupLive = (cameraId: string, onState: (s: LiveState) => void): (() => void) => {
    const cam = remotesRef.current.find((r) => r.cameraId === cameraId);
    const name = cam ? `카메라 ${cam.camNo} · ${cam.name}` : cameraId;
    addLog({ kind: 'live_view', code: 'live_view', text: `실시간 영상 열람 시작 (${name}, 좌석 지정용) · 저장 안 함` });
    const close = openLive(cameraId, onState);
    return () => {
      close();
      addLog({ kind: 'live_view', code: 'live_view', text: `실시간 영상 닫음 (${name})` });
    };
  };

  /** 다른 기기 카메라의 실시간 영상 열기 (닫는 함수를 돌려준다) */
  const openLive = (cameraId: string, onState: (s: LiveState) => void): (() => void) => {
    const rl = link().get(cameraId);
    if (!(rl instanceof RemoteLink)) {
      onState({ phase: 'error', stream: null, error: '카메라를 찾을 수 없습니다.' });
      return () => undefined;
    }
    const rec = new LiveReceiver((c) => rl.sendNow(c), onState);
    liveRef.current.set(rec.sid, rec);
    rec.open();
    return () => {
      rec.close();
      liveRef.current.delete(rec.sid);
    };
  };

  // ---- 중계 서버 (연결 코드로 붙은 카메라 기기) ----
  const onRelay = (e: RelayEvent) => {
    const relay = relayRef.current;
    const reject = (cameraId: string, reason: string) => {
      relay?.send({ cmd: 'reject', reason }, cameraId);
      relay?.kick(cameraId);
    };
    switch (e.t) {
      case 'state': setRelayState(e.state); break;
      case 'room': setRoom(e.room); setRelayError(null); break;
      case 'peer': {
        const known = link().get(e.cameraId);
        const rl = known instanceof RemoteLink ? known : null;
        if (e.on) {
          if (rl) {
            rl.setOnline(true);
            updateRemote(e.cameraId, (r) => ({ ...r, on: true }));
            addLog({ kind: 'camera', code: 'camera_on', text: `카메라 기기 다시 연결됨 (${e.name})` });
          } else if (localUsed()) {
            reject(e.cameraId, '감독관 화면이 이 기기 카메라로 진행 중이라 다른 기기 카메라를 받지 않습니다');
          } else if (approvedRef.current) {
            reject(e.cameraId, '시험이 이미 시작돼 새 카메라를 붙일 수 없습니다');
          } else if (remotesRef.current.length >= config.maxCameras) {
            reject(e.cameraId, `카메라는 최대 ${config.maxCameras}대까지 붙일 수 있습니다`);
          } else {
            const camNo = ++camNoRef.current;
            const r = new RemoteLink(e.cameraId, () => relayRef.current, (ev) => handlerRef.current(ev, e.cameraId), seatPrefix(camNo));
            link().add(r);
            r.setOnline(true);
            const next = [...remotesRef.current, { cameraId: e.cameraId, camNo, name: e.name, on: true, cameraOpen: false, size: { w: 0, h: 0 }, model: '', seats: [], zones: [] }];
            remotesRef.current = next;
            setRemotes(next);
            addLog({ kind: 'camera', code: 'camera_on', text: `카메라 ${camNo} 연결: 다른 기기 (${e.name})` });
          }
        } else if (rl) {
          rl.setOnline(false);
          updateRemote(e.cameraId, (r) => ({ ...r, on: false }));
          addLog({ kind: 'camera', code: 'camera_off', text: `카메라 기기 연결 끊김 (${e.name}) · 다시 연결될 때까지 그 카메라 좌석의 신호를 받을 수 없음` });
        }
        break;
      }
      case 'msg': {
        const known = link().get(e.from);
        if (!(known instanceof RemoteLink)) break;
        const r = e.data as CameraReport;
        if (r.type === 'setup') {
          const pre = known.prefix;
          updateRemote(e.from, (x) => ({
            ...x, name: r.name, cameraOpen: r.cameraOpen, size: r.size, model: r.model,
            // 감독관 화면에서 고친 것을 카메라 기기가 아직 반영하지 않은 보고면 좌석은 덮지 않는다
            ...(approvedRef.current || r.rev < known.setupRev ? {} : { seats: r.seats.map((s) => ({ ...s, id: pre + s.id })), zones: r.zones }),
          }));
        } else if (r.type === 'rtc') {
          void liveRef.current.get(r.sid)?.onOffer(r.sdp);
        } else if (r.type === 'live_error') {
          liveRef.current.get(r.sid)?.onError(r.reason);
        }
        known.receive(r);
        break;
      }
      case 'error': setRelayError(RELAY_ERROR_TEXT[e.reason] ?? e.reason); break;
      case 'closed': setRelayError(RELAY_ERROR_TEXT[e.reason] ?? e.reason); setRoom(null); break;
      default: break;
    }
  };
  const relayHandlerRef = useRef(onRelay);
  relayHandlerRef.current = onRelay;

  const startRelay = () => {
    relayRef.current?.stop();
    setRelayError(null);
    setRoom(null);
    const r = new RelayClient((e) => relayHandlerRef.current(e));
    relayRef.current = r;
    void wakeRelay();
    r.host();
  };
  useEffect(() => {
    if (screen === 'camera' && !relayRef.current) startRelay();
  }, [screen]);

  // 확인하러 간 좌석(팝업이 떠 있는 좌석)은 가림 경보를 내지 않는다
  const popupSeat = useMemo(
    () => logs.filter((l) => l.kind === 'signal' && l.status === 'pending').sort((a, b) => a.at - b.at)[0]?.seatId ?? null,
    [logs],
  );
  useEffect(() => {
    const n = linkRef.current;
    if (!n || !popupSeat) return;
    n.setChecking(popupSeat, true);
    return () => n.setChecking(popupSeat, false);
  }, [popupSeat]);

  useEffect(() => () => {
    liveRef.current.forEach((r) => r.close());
    nodeRef.current?.dispose();
    relayRef.current?.stop();
  }, []);

  // ---- 화면별 동작 ----
  const connect = async (choice: CameraChoice, res: number) => {
    if (remotesRef.current.length) return;
    setCamError(null);
    const r = RESOLUTIONS[res] ?? RESOLUTIONS[0];
    try {
      setModelInfo(await node().open(choice, r.width, r.height, import.meta.env.BASE_URL));
      if (!localUsed()) link().add(new LocalLink(node()));
      setConnected(true);
      addLog({ kind: 'camera', code: 'camera_on', text: `카메라 연결: 이 기기 (${direction}, ${node().size.w}×${node().size.h})` });
    } catch (err) {
      setConnected(false);
      setCamError(`카메라를 열 수 없습니다: ${String(err)}`);
    }
  };

  // 인식 확인 화면에서 좌석·통로를 바꾸면 분석기에 바로 반영 (미리보기)
  useEffect(() => {
    if (screen === 'approve') linkRef.current?.setSetup(seats, zones);
  }, [screen, seats, zones]);

  const approve = async (partial: string[]): Promise<string | null> => {
    const n = link();
    n.setSetup(seats, zones);
    const ids = await n.register();
    if (!ids.length) return '좌석에 앉은 사람을 등록하지 못했습니다. 카메라 연결과 좌석 영역을 확인하세요.';
    approvedRef.current = true;
    setRegistered(ids);
    const empty = seats.filter((s) => !ids.includes(s.id)).map((s) => seatLabel(s.id));
    addLog({ kind: 'system', code: 'approve', text: `감독관 승인: 좌석 ${ids.length}개 등록${empty.length ? ` (사람 없음: ${empty.join(', ')})` : ''}` });
    for (const id of partial.filter((p) => ids.includes(p))) addLog({ kind: 'seat', code: 'partial', seatId: id, text: '부분 감시로 승인 (일부 관절 안 보임)' });
    const t = performance.now();
    if (!config.baselineEnabled) {
      // 기준 수집 없이 바로 시험 시작 (config.baselineEnabled = false)
      startExam();
      return null;
    }
    seenRef.current = {};
    n.startBaseline();
    setBaselineStart(t);
    addLog({ kind: 'system', code: 'approve', text: `기준 수집 시작 (${info!.baselineSec}초)` }, t);
    setScreen('baseline');
    return null;
  };

  const startExam = () => {
    const t = performance.now();
    const shift = t - prepT0.current;
    setLogs((prev) => prev.map((l) => ({ ...l, at: l.at - shift })));
    examStartRef.current = t;
    setClock({ ...newClock(info!.durationMin), startedAt: t });
    link().startExam();
    addLog({ kind: 'system', code: 'exam_start', text: '시험지 배부 완료, 시험 시작' }, t);
    setScreen('monitor');
  };

  const review = (log: LogEntry, result: ReviewResult, memo: string) => {
    setLogs((prev) => prev.map((l) => (l.id === log.id ? { ...l, status: 'reviewed', result, memo: memo || undefined } : l)));
    addLog({ kind: 'review', code: 'review', seatId: log.seatId, signalId: log.signalId, result, memo: memo || undefined, text: `신호 확인: ${RESULT_TEXT[result]}` });
  };

  const applyExceptions = async (list: ExceptionInput[]): Promise<string | null> => {
    const n = link();
    // 먼저 실패할 수 있는 것(지각 입실 등록)을 확인한다
    for (const e of list) {
      if (e.code === 'exc_late' && e.seatId && !(await n.registerSeat(e.seatId))) return `${seatLabel(e.seatId)}에 사람이 보이지 않아 등록하지 못했습니다.`;
    }
    const t = performance.now();
    for (const e of list) {
      const seat = e.seatId;
      switch (e.code) {
        case 'exc_delay': {
          const old = examStartRef.current!;
          setLogs((prev) => prev.map((l) => ({ ...l, at: l.at - (t - old) })));
          examStartRef.current = t;
          epochRef.current++;
          setClock((c) => ({ ...c, startedAt: t, pausedTotal: 0, pausedSince: c.pausedSince !== null ? t : null }));
          n.startExam();
          addLog({ kind: 'exception', code: e.code, text: config.baselineEnabled ? '시험지 배부 지연: 시험 시작 시각을 지금으로 다시 맞춤 (그 전은 기준 수집)' : '시험지 배부 지연: 시험 시작 시각을 지금으로 다시 맞춤 (그 전 동작은 세지 않음)' }, t);
          break;
        }
        case 'exc_correction':
          setClock((c) => ({ ...c, extendMin: c.extendMin + (e.minutes ?? 0) }));
          addLog({ kind: 'exception', code: e.code, minutes: e.minutes, text: `시험지 오류·정정 공지: 전체 시간 ${e.minutes}분 연장` }, t);
          break;
        case 'exc_toilet':
          n.setMode(seat!, 'away');
          addLog({ kind: 'exception', code: e.code, seatId: seat, text: '화장실 이동: 비어 있음 대기 (돌아오면 자동 연결)' }, t);
          break;
        case 'exc_sick':
          n.setMode(seat!, 'ended');
          addLog({ kind: 'exception', code: e.code, seatId: seat, text: '몸이 안 좋음·조기 퇴실: 감시 종료' }, t);
          break;
        case 'exc_late':
          n.setMode(seat!, 'active');
          setRegistered((r) => (r.includes(seat!) ? r : [...r, seat!]));
          addLog({ kind: 'exception', code: e.code, seatId: seat, text: config.baselineEnabled ? '지각 입실: 기준 수집 없이 감시 시작' : '지각 입실: 감시 시작' }, t);
          break;
        case 'exc_extend':
          addLog({ kind: 'exception', code: e.code, seatId: seat, minutes: e.minutes, text: `시간 연장 대상: 이 좌석 ${e.minutes}분 연장` }, t);
          break;
        case 'exc_camera':
          n.setMode(seat!, 'direct');
          addLog({ kind: 'exception', code: e.code, seatId: seat, text: '카메라·네트워크 장애: 감독관 직접 감독으로 전환' }, t);
          break;
        case 'exc_halt':
          setPaused(true);
          setClock((c) => pauseClock(c, t));
          n.setPaused(true);
          addLog({ kind: 'exception', code: e.code, text: '정전·화재 경보 등 중단: 전체 시간 정지' }, t);
          break;
        case 'exc_other':
          addLog({ kind: 'exception', code: e.code, seatId: seat, text: `기타: ${e.text}` }, t);
          break;
        default:
          break;
      }
    }
    return null;
  };

  const resume = () => {
    const t = performance.now();
    setPaused(false);
    setClock((c) => resumeClock(c, t));
    link().setPaused(false);
    addLog({ kind: 'exception', code: 'exc_resume', text: '시험 재개: 시간 다시 셈' }, t);
  };

  const end = () => {
    const t = performance.now();
    liveRef.current.forEach((r) => r.close());
    liveRef.current.clear();
    setClock((c) => resumeClock({ ...c, endedAt: t }, t));
    addLog({ kind: 'system', code: 'exam_end', text: '시험 종료' }, t);
    link().end();
    // 시험이 끝나면 방을 닫는다 → 연결 코드 만료, 카메라 기기도 종료
    const relay = relayRef.current;
    relayRef.current = null;
    if (relay) setTimeout(() => relay.closeRoom(), 300);
    setConnected(false);
    setScreen('summary');
  };

  const restart = () => {
    nodeRef.current?.dispose();
    nodeRef.current = null;
    linkRef.current = new MultiLink();
    camNoRef.current = 0;
    statusByCam.current = {};
    relayRef.current?.closeRoom();
    relayRef.current = null;
    approvedRef.current = false;
    setRemotes([]);
    setRoom(null);
    setRelayError(null);
    examStartRef.current = null;
    setConnected(false);
    setSeats([]);
    setZones([]);
    setRegistered([]);
    setLogs([]);
    setStatus(null);
    setPatrol(false);
    setPaused(false);
    setInfo(null);
    setScreen('exam');
  };

  // ---- 화면 ----
  if (screen === 'login' || !user) return <Login onLogin={(u) => { setUser(u); setScreen('exam'); }} onCameraMode={onCameraMode} />;
  if (screen === 'exam' || !info) {
    return <ExamForm user={user} onNext={(i) => { setInfo(i); prepT0.current = performance.now(); setScreen('camera'); }} />;
  }
  if (screen === 'camera') {
    return (
      <CameraConnect
        user={user} room={room} relayState={relayState} relayError={relayError} onRenew={() => relayRef.current?.renew()} onRetryRelay={startRelay}
        remotes={remotes} onRemove={removeRemote} node={nodeRef.current} localConnected={connected} modelInfo={modelInfo} error={camError} direction={direction}
        setDirection={setDirection} onConnect={(c, r) => void connect(c, r)} onNext={() => setScreen('approve')} />
    );
  }
  if (screen === 'approve') {
    return <Approve node={link().node} cameras={remotes} onCameraSetup={setCameraSetup} onAutoSeats={autoSeatsFor} openLive={openSetupLive} info={info} seats={seats} setSeats={setSeats} zones={zones} setZones={setZones} status={status} onApprove={approve} />;
  }
  // 다른 기기 카메라와 연결이 끊겼으면 기준 수집·시험 중 화면 위에 알린다
  const offCams = remotes.filter((r) => !r.on);
  const linkBanner = remotes.length && (relayError || offCams.length || relayState !== 'open') ? (
    <div className="linkbar">
      {relayError ?? (relayState !== 'open' ? '중계 서버에 다시 연결 중…' : `카메라 기기(${offCams.map((r) => `${r.camNo} ${r.name}`).join(', ')}) 연결 끊김 · 다시 연결되면 그 사이 신호를 받습니다`)}
      {relayError && <button onClick={startRelay}>새 연결 코드 만들기</button>}
      {relayError && room && <span> 새 코드 <strong>{room.code}</strong> 를 카메라 기기에 입력하세요</span>}
    </div>
  ) : null;

  if (screen === 'baseline') {
    const seen = Object.fromEntries(registered.map((id) => {
      const r = seenRef.current[id];
      return [id, r && r.total ? r.seen / r.total : 0];
    }));
    return <>{linkBanner}<Baseline info={info} seatIds={registered} elapsedSec={(now - (baselineStart ?? now)) / 1000} seen={seen} onStart={startExam} /></>;
  }
  if (screen === 'monitor') {
    return (<>
      {linkBanner}
      <Monitor
        node={link().node}
        cameras={remotes}
        openLive={openLive}
        cameraText={remotes.length ? `${remotes.length}대 · ${remotes.map((r) => `${r.camNo} ${r.name}${r.on ? '' : '(끊김)'}`).join(', ')}` : `1대 · 이 기기 · ${direction}`}
        info={info} seats={seats} registered={registered} zones={zones} logs={logs} clock={clock} now={now}
        nowAt={atOf(now)} status={status?.seats ?? []} patrol={patrol} paused={paused}
        onReview={review} onException={applyExceptions}
        onReturnAck={(seatId) => addLog({ kind: 'seat', code: 'return_ack', seatId, text: '복귀 확인' })}
        onPatrol={() => {
          const on = !patrol;
          setPatrol(on);
          link().setPatrol(on);
          addLog({ kind: 'system', code: on ? 'patrol_on' : 'patrol_off', text: on ? '순회 중 켜짐 (가림 경보 늦춤)' : '순회 중 꺼짐' });
        }}
        onResume={resume}
        onLiveView={(open, seatId) => addLog({
          kind: 'live_view', code: 'live_view', seatId: seatId ?? undefined,
          text: open ? `실시간 영상 열람 시작${seatId ? '' : ' (전체)'} · 저장 안 함` : '실시간 영상 닫음',
        })}
        onEnd={end}
      />
    </>);
  }
  return <Summary info={info} logs={logs} elapsed={elapsedMs(clock, now)} onRestart={restart} />;
}
