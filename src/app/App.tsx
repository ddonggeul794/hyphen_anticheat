import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Rect, SeatArea } from '../engine/seats';
import { RESOLUTIONS, type CameraChoice } from '../shared/camera';
import { CameraNode, type NodeEvent, type SeatStatus } from './CameraNode';
import {
  elapsedMs, logId, newClock, pauseClock, RESULT_TEXT, resumeClock,
  type ExamClock, type ExamInfo, type LogEntry, type ReviewResult, type User,
} from './model';
import { Monitor, type ExceptionInput } from './screens/Monitor';
import { Approve, Baseline, CameraConnect, ExamForm, Login, seatLabel } from './screens/Setup';
import { Summary } from './screens/Summary';
import './app.css';

// 앱 빌드 (감독관 화면). 흐름: 로그인 → 시험 정보 → 카메라 연결 → 인식 확인·승인 → 기준 수집 → 시험 중 → 종료 (SPEC 5.1).
// 단계 6은 카메라와 감독관 화면이 같은 기기다. 화면은 CameraNode가 보내는 이벤트만 받는다 (단계 7에서 중계 서버로 분리).
// 기준값은 src/engine/config.ts에서 읽는다 (개발 빌드에서 정한 값으로 고정).

type Screen = 'login' | 'exam' | 'camera' | 'approve' | 'baseline' | 'monitor' | 'summary';
type Status = { seats: SeatStatus[]; people: number; inSeats: number; fps: number };

const CAMERA_ID = 'cam-1';
const GROUP_TEXT = { head: '머리', leftArm: '왼팔', rightArm: '오른팔' } as const;

export function App() {
  const [screen, setScreen] = useState<Screen>('login');
  const [user, setUser] = useState<User | null>(null);
  const [info, setInfo] = useState<ExamInfo | null>(null);

  const nodeRef = useRef<CameraNode | null>(null);
  const [connected, setConnected] = useState(false);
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
  const onNodeEvent = (e: NodeEvent) => {
    if (e.type === 'status') {
      setStatus({ seats: e.seats, people: e.people, inSeats: e.inSeats, fps: e.fps });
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
      else addLog({ kind: 'seat', code: 'returned', seatId, text: '자리로 돌아옴 · 자동 연결, 복귀 확인 필요' }, t);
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
      addLog({ kind: 'signal', code: s.type === 'repeat' ? 'signal_repeat' : 'signal_lost', seatId: s.seatId, text, status: 'pending', signalId, signal: detail });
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

  // 확인하러 간 좌석(팝업이 떠 있는 좌석)은 가림 경보를 내지 않는다
  const popupSeat = useMemo(
    () => logs.filter((l) => l.kind === 'signal' && l.status === 'pending').sort((a, b) => a.at - b.at)[0]?.seatId ?? null,
    [logs],
  );
  useEffect(() => {
    const n = nodeRef.current;
    if (!n || !popupSeat) return;
    n.setChecking(popupSeat, true);
    return () => n.setChecking(popupSeat, false);
  }, [popupSeat]);

  useEffect(() => () => nodeRef.current?.dispose(), []);

  // ---- 화면별 동작 ----
  const connect = async (choice: CameraChoice, res: number) => {
    setCamError(null);
    const r = RESOLUTIONS[res] ?? RESOLUTIONS[0];
    try {
      setModelInfo(await node().open(choice, r.width, r.height, import.meta.env.BASE_URL));
      setConnected(true);
      addLog({ kind: 'camera', code: 'camera_on', text: `카메라 연결: 이 기기 (${direction}, ${node().size.w}×${node().size.h})` });
    } catch (err) {
      setConnected(false);
      setCamError(`카메라를 열 수 없습니다: ${String(err)}`);
    }
  };

  // 인식 확인 화면에서 좌석·통로를 바꾸면 분석기에 바로 반영 (미리보기)
  useEffect(() => {
    if (screen === 'approve') nodeRef.current?.setSetup({ seats, zones, anchors: {} });
  }, [screen, seats, zones]);

  const approve = (partial: string[]) => {
    const n = node();
    n.setSetup({ seats, zones, anchors: {} });
    const ids = n.register();
    if (!ids.length) return;
    setRegistered(ids);
    const empty = seats.filter((s) => !ids.includes(s.id)).map((s) => seatLabel(s.id));
    addLog({ kind: 'system', code: 'approve', text: `감독관 승인: 좌석 ${ids.length}개 등록${empty.length ? ` (사람 없음: ${empty.join(', ')})` : ''}` });
    for (const id of partial.filter((p) => ids.includes(p))) addLog({ kind: 'seat', code: 'partial', seatId: id, text: '부분 감시로 승인 (일부 관절 안 보임)' });
    const t = performance.now();
    seenRef.current = {};
    n.startBaseline(t);
    setBaselineStart(t);
    addLog({ kind: 'system', code: 'approve', text: `기준 수집 시작 (${info!.baselineSec}초)` }, t);
    setScreen('baseline');
  };

  const startExam = () => {
    const t = performance.now();
    const shift = t - prepT0.current;
    setLogs((prev) => prev.map((l) => ({ ...l, at: l.at - shift })));
    examStartRef.current = t;
    setClock({ ...newClock(info!.durationMin), startedAt: t });
    node().startExam(t);
    addLog({ kind: 'system', code: 'exam_start', text: '시험지 배부 완료, 시험 시작' }, t);
    setScreen('monitor');
  };

  const review = (log: LogEntry, result: ReviewResult, memo: string) => {
    setLogs((prev) => prev.map((l) => (l.id === log.id ? { ...l, status: 'reviewed', result, memo: memo || undefined } : l)));
    addLog({ kind: 'review', code: 'review', seatId: log.seatId, signalId: log.signalId, result, memo: memo || undefined, text: `신호 확인: ${RESULT_TEXT[result]}` });
  };

  const applyExceptions = (list: ExceptionInput[]): string | null => {
    const n = node();
    // 먼저 실패할 수 있는 것(지각 입실 등록)을 확인한다
    for (const e of list) {
      if (e.code === 'exc_late' && e.seatId && !n.registerSeat(e.seatId)) return `${seatLabel(e.seatId)}에 사람이 보이지 않아 등록하지 못했습니다.`;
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
          n.startExam(t);
          addLog({ kind: 'exception', code: e.code, text: '시험지 배부 지연: 시험 시작 시각을 지금으로 다시 맞춤 (그 전은 기준 수집)' }, t);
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
          addLog({ kind: 'exception', code: e.code, seatId: seat, text: '지각 입실: 기준 수집 없이 감시 시작' }, t);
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
    node().setPaused(false);
    addLog({ kind: 'exception', code: 'exc_resume', text: '시험 재개: 시간 다시 셈' }, t);
  };

  const end = () => {
    const t = performance.now();
    setClock((c) => resumeClock({ ...c, endedAt: t }, t));
    addLog({ kind: 'system', code: 'exam_end', text: '시험 종료' }, t);
    nodeRef.current?.close();
    setConnected(false);
    setScreen('summary');
  };

  const restart = () => {
    nodeRef.current?.dispose();
    nodeRef.current = null;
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
  if (screen === 'login' || !user) return <Login onLogin={(u) => { setUser(u); setScreen('exam'); }} />;
  if (screen === 'exam' || !info) {
    return <ExamForm user={user} onNext={(i) => { setInfo(i); prepT0.current = performance.now(); setScreen('camera'); }} />;
  }
  if (screen === 'camera') {
    return (
      <CameraConnect node={node()} connected={connected} modelInfo={modelInfo} error={camError} direction={direction}
        setDirection={setDirection} onConnect={(c, r) => void connect(c, r)} onNext={() => setScreen('approve')} />
    );
  }
  if (screen === 'approve') {
    return <Approve node={node()} info={info} seats={seats} setSeats={setSeats} zones={zones} setZones={setZones} status={status} onApprove={approve} />;
  }
  if (screen === 'baseline') {
    const seen = Object.fromEntries(registered.map((id) => {
      const r = seenRef.current[id];
      return [id, r && r.total ? r.seen / r.total : 0];
    }));
    return <Baseline info={info} seatIds={registered} elapsedSec={(now - (baselineStart ?? now)) / 1000} seen={seen} onStart={startExam} />;
  }
  if (screen === 'monitor') {
    return (
      <Monitor
        node={node()} info={info} seats={seats} registered={registered} zones={zones} logs={logs} clock={clock} now={now}
        nowAt={atOf(now)} status={status?.seats ?? []} patrol={patrol} paused={paused}
        onReview={review} onException={applyExceptions}
        onReturnAck={(seatId) => addLog({ kind: 'seat', code: 'return_ack', seatId, text: '복귀 확인' })}
        onPatrol={() => {
          const on = !patrol;
          setPatrol(on);
          node().setPatrol(on);
          addLog({ kind: 'system', code: on ? 'patrol_on' : 'patrol_off', text: on ? '순회 중 켜짐 (가림 경보 늦춤)' : '순회 중 꺼짐' });
        }}
        onResume={resume}
        onLiveView={(open, seatId) => addLog({
          kind: 'live_view', code: 'live_view', seatId: seatId ?? undefined,
          text: open ? `실시간 영상 열람 시작${seatId ? '' : ' (전체)'} · 저장 안 함` : '실시간 영상 닫음',
        })}
        onEnd={end}
      />
    );
  }
  return <Summary info={info} logs={logs} elapsed={elapsedMs(clock, now)} onRestart={restart} />;
}
