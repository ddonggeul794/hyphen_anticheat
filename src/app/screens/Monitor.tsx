import { useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { config } from '../../engine/config';
import type { SeatArea, Rect } from '../../engine/seats';
import type { CameraNode, SeatStatus } from '../CameraNode';
import { camNoOfSeat } from '../cameras';
import { CameraView } from '../components/CameraView';
import { RemoteLiveView } from '../components/RemoteLiveView';
import type { LiveState } from '../live';
import { Trajectory } from '../components/Trajectory';
import {
  formatClock, remainingMs, RESULT_TEXT, seatTone, seatViewsAt,
  type ExamClock, type ExamInfo, type LogCode, type LogEntry, type ReviewResult,
} from '../model';
import { seatLabel, type RemoteCamera } from './Setup';

// 시험 중 모니터링 (SPEC 5.2): 상단 정보·버튼, 가운데 좌석 지도, 오른쪽 이벤트 로그(신호 팝업이 덮음), 아래 타임라인.

const GROUP_TEXT = { head: '머리', leftArm: '왼팔', rightArm: '오른팔' } as const;

export type ExceptionInput = { code: LogCode; seatId?: string; minutes?: number; text?: string };

export function Monitor(p: {
  /** 같은 기기 카메라일 때만 있음 */
  node: CameraNode | null;
  /** 다른 기기 카메라들 (실시간 영상은 감독관이 열 때만 직접 연결) */
  cameras: RemoteCamera[];
  openLive: (cameraId: string, onState: (s: LiveState) => void) => () => void;
  /** 카메라 설명 (예: "2대 · 1 정면, 2 창가") */
  cameraText: string;
  info: ExamInfo;
  seats: SeatArea[];
  /** 등록(승인)된 좌석. 나머지는 빈 좌석으로 표시하고 감시하지 않는다 */
  registered: string[];
  zones: Rect[];
  logs: LogEntry[];
  clock: ExamClock;
  now: number;
  /** 지금 시각 (시험 시작 기준 ms) */
  nowAt: number;
  status: SeatStatus[];
  patrol: boolean;
  paused: boolean;
  onReview: (log: LogEntry, result: ReviewResult, memo: string) => void;
  onException: (list: ExceptionInput[]) => Promise<string | null>;
  onReturnAck: (seatId: string) => void;
  onPatrol: () => void;
  onResume: () => void;
  onLiveView: (open: boolean, seatId: string | null) => void;
  onEnd: () => void;
}) {
  const [viewAt, setViewAt] = useState<number | null>(null); // 타임라인으로 고른 지난 시점 (null = 지금)
  const [selSeat, setSelSeat] = useState<string | null>(null);
  const [live, setLive] = useState<{ seatId: string | null } | null>(null);
  const [showJoints, setShowJoints] = useState(true);
  const [excOpen, setExcOpen] = useState(false);
  const [confirmEnd, setConfirmEnd] = useState(false);

  const seatIds = p.seats.map((s) => s.id);
  // 지금 보기에서는 방금 생긴 로그까지 모두 반영한다 (nowAt은 0.5초마다 갱신돼 늦을 수 있음)
  const t = viewAt ?? Infinity;
  const views = useMemo(() => seatViewsAt(seatIds, p.logs, t), [seatIds.join(), p.logs, t]);
  const shownLogs = useMemo(() => p.logs.filter((l) => l.at <= t).sort((a, b) => b.at - a.at), [p.logs, t]);
  const queue = useMemo(
    () => p.logs.filter((l) => l.kind === 'signal' && l.status === 'pending').sort((a, b) => a.at - b.at),
    [p.logs],
  );
  const current = queue[0] ?? null;
  const liveFlagged = live?.seatId ? [live.seatId] : p.seats.filter((s) => views[s.id]?.pending.length).map((s) => s.id);
  const occluded = new Set(p.status.filter((s) => s.hiddenSince !== null && s.mode === 'active').map((s) => s.seatId));

  // 새 팝업이 뜨면 휴대폰은 진동 (소리 없음)
  const lastPopup = useRef<string | null>(null);
  useEffect(() => {
    if (current && current.id !== lastPopup.current && window.matchMedia('(max-width: 820px)').matches) navigator.vibrate?.(300);
    lastPopup.current = current?.id ?? null;
  }, [current]);

  const remain = remainingMs(p.clock, p.now);
  const camCols = [...new Set(p.seats.map((s) => camNoOfSeat(s.id)))].sort((a, b) => a - b);
  const hasCamera = !!p.node || p.cameras.length > 0;
  const openLive = (seatId: string | null) => {
    if (!hasCamera) return;
    setLive({ seatId });
    p.onLiveView(true, seatId);
  };

  return (
    <div className="monitor">
      <div className="mon-top">
        <div>
          <strong>{p.info.subject}</strong> · {p.info.room} · 응시 {p.info.examinees}명
          <div className="muted">감시 좌석 {p.registered.length} · 카메라 {p.cameraText}</div>
        </div>
        <div className="clock" title="남은 시간">{p.paused ? '정지' : formatClock(Math.max(0, remain))}</div>
        {p.paused && <button className="primary" onClick={p.onResume}>시험 재개</button>}
        <div className="spacer" />
        <button className={p.patrol ? 'on' : ''} onClick={p.onPatrol} title="켜면 짧은 가림 경보를 늦게 띄운다. 반복 동작 감지는 그대로">
          순회 중 {p.patrol ? '켜짐' : '꺼짐'}
        </button>
        <button disabled={!hasCamera} onClick={() => openLive(null)}>실시간 영상</button>
        <button onClick={() => setExcOpen(true)}>예외 상황</button>
        {confirmEnd
          ? <><button className="danger" onClick={p.onEnd}>정말 종료</button><button onClick={() => setConfirmEnd(false)}>취소</button></>
          : <button className="danger" onClick={() => setConfirmEnd(true)}>시험 종료</button>}
      </div>

      <div className="mon-map">
        {viewAt !== null && (
          <div style={{ position: 'absolute', top: 8, left: 8, right: 8, zIndex: 2, background: '#fff8e1', border: '1px solid #f0d78c', borderRadius: 8, padding: '6px 10px' }} className="row">
            지난 시점 {formatClock(viewAt)} 보기 중 (지난 영상은 볼 수 없음)
            <button onClick={() => setViewAt(null)}>지금으로</button>
          </div>
        )}
        {camCols.length > 1 && camCols.map((n, i) => (
          <div key={n} className="muted" style={{ position: 'absolute', top: 4, left: `${8 + (i / camCols.length) * 84}%`, fontSize: 12 }}>
            카메라 {n}{p.cameras.find((c) => c.camNo === n) ? ` · ${p.cameras.find((c) => c.camNo === n)!.name}` : ''}
          </div>
        ))}
        {p.seats.map((s) => {
          const v = views[s.id]!;
          const tone = p.registered.includes(s.id)
            ? seatTone(v, viewAt === null && occluded.has(s.id))
            : { tone: 'dashed' as const, label: '빈 좌석 (감시 안 함)' };
          const blink = current?.seatId === s.id && viewAt === null;
          // 카메라가 여러 대면 지도를 카메라 수만큼 세로로 나눠, 카메라마다 자기 칸에 좌석을 놓는다
          const col = camCols.indexOf(camNoOfSeat(s.id));
          const cx = (Math.max(0, col) + s.rect.x + s.rect.w / 2) / camCols.length;
          const cy = s.rect.y + s.rect.h / 2;
          return (
            <div
              key={s.id}
              className={`seat ${tone.tone} ${selSeat === s.id ? 'sel' : ''} ${blink ? 'blink' : ''}`}
              style={{ left: `${8 + cx * 84}%`, top: `${14 + cy * 74}%` }}
              onClick={() => setSelSeat(selSeat === s.id ? null : s.id)}
            >
              <div className="name">{seatLabel(s.id)}</div>
              <div>{tone.label}</div>
              {v.late && <div className="muted">{config.baselineEnabled ? '지각 · 기준 없음' : '지각 입실'}</div>}
              {v.extendMin > 0 && <div className="muted">+{v.extendMin}분</div>}
            </div>
          );
        })}
        {selSeat && views[selSeat] && (
          <div style={{ position: 'absolute', bottom: 8, left: 8, right: 8, background: '#fff', border: '1px solid var(--line)', borderRadius: 8, padding: 8 }} className="row">
            <strong>{seatLabel(selSeat)}</strong>
            <span className="muted">{seatTone(views[selSeat]!, occluded.has(selSeat)).label}
              {views[selSeat]!.extendMin > 0 && ` · 이 좌석 남은 시간 ${formatClock(Math.max(0, remainingMs(p.clock, p.now, views[selSeat]!.extendMin)))}`}</span>
            <button disabled={!hasCamera} onClick={() => openLive(selSeat)}>이 좌석 실시간 영상</button>
            {views[selSeat]!.awaitingReturnAck && viewAt === null && <button className="primary" onClick={() => p.onReturnAck(selSeat)}>복귀 확인</button>}
            <button onClick={() => setSelSeat(null)}>닫기</button>
          </div>
        )}
        {p.seats.some((s) => views[s.id]!.awaitingReturnAck) && viewAt === null && !selSeat && (
          <div style={{ position: 'absolute', bottom: 8, left: 8 }} className="row">
            {p.seats.filter((s) => views[s.id]!.awaitingReturnAck).map((s) => (
              <button key={s.id} className="primary" onClick={() => p.onReturnAck(s.id)}>{seatLabel(s.id)} 복귀 확인</button>
            ))}
          </div>
        )}
      </div>

      <div className="mon-side">
        <div style={{ padding: '8px 12px', borderBottom: '1px solid var(--line)' }} className="row">
          <strong>이벤트 로그</strong><span className="muted">최신순 · {shownLogs.length}건</span>
        </div>
        <div className="log">
          {shownLogs.map((l) => (
            <div key={l.id} className={`log-item ${l.code === 'signal_repeat' ? 'signal' : l.code === 'signal_lost' ? 'lost' : ''}`}>
              <span className="when">{formatClock(l.at)}</span>
              {l.seatId && <strong>{seatLabel(l.seatId)} </strong>}
              {l.text}
              {l.kind === 'signal' && (() => {
                // 지난 시점 보기에서는 그 시점까지의 확인 여부로 표시
                const rv = p.logs.find((x) => x.kind === 'review' && x.signalId === l.signalId && x.at <= t);
                return <span className="muted"> · {rv?.result ? `확인: ${RESULT_TEXT[rv.result]}` : '확인 전'}</span>;
              })()}
              {l.memo && l.kind !== 'signal' && <div className="muted">메모: {l.memo}</div>}
            </div>
          ))}
        </div>
        {current && <SignalPopup key={current.id} log={current} left={queue.length - 1} onReview={p.onReview} canLive={hasCamera} onLive={() => openLive(current.seatId ?? null)} />}
      </div>

      <div className="mon-bottom">
        <Timeline logs={p.logs} nowAt={p.nowAt} viewAt={viewAt} onView={setViewAt} />
      </div>

      {live && hasCamera && (
        <div className="modal-bg">
          <div className="modal" style={{ width: 'min(1200px, 96vw)' }}>
            <div className="row" style={{ marginBottom: 8 }}>
              <strong>실시간 영상</strong>
              <span className="muted">{live.seatId ? `${seatLabel(live.seatId)} 위치 주황 테두리 · ` : ''}저장하지 않음, 열람 기록만 남김</span>
              <span className="spacer" style={{ flex: 1 }} />
              <label className="muted"><input type="checkbox" checked={showJoints} onChange={(e) => setShowJoints(e.target.checked)} /> 관절 표시</label>
              <button onClick={() => { setLive(null); p.onLiveView(false, live.seatId); }}>닫기</button>
            </div>
            <div className="livegrid">
              {p.node && (
                <div className="livetile">
                  <div className="row" style={{ marginBottom: 4 }}><strong>이 기기 카메라</strong><span className="muted">{p.cameraText}</span></div>
                  <CameraView
                    node={p.node} seats={p.seats} zones={p.zones} mirror={false} showPoses={showJoints}
                    registered={p.registered} flagged={liveFlagged} hidden={[...occluded]}
                  />
                </div>
              )}
              {p.cameras.map((c) => (
                <RemoteLiveView
                  key={c.cameraId} cam={c} open={p.openLive} registered={p.registered} showPoses={showJoints}
                  flagged={liveFlagged.filter((id) => camNoOfSeat(id) === c.camNo)}
                  hidden={[...occluded].filter((id) => camNoOfSeat(id) === c.camNo)}
                />
              ))}
            </div>
            {p.cameras.length > 0 && <p className="muted" style={{ margin: '8px 0 0' }}>다른 기기 영상은 이 창이 열린 동안만 두 기기가 직접 연결해 보여줍니다 (중계 서버를 거치지 않음). 연결이 안 되면 두 기기를 같은 와이파이에 연결하세요.</p>}
          </div>
        </div>
      )}

      {excOpen && <ExceptionDialog seats={p.seats} paused={p.paused} onClose={() => setExcOpen(false)} onApply={p.onException} />}
    </div>
  );
}

function SignalPopup({ log, left, onReview, onLive, canLive }: {
  canLive: boolean;
  log: LogEntry;
  left: number;
  onReview: (log: LogEntry, r: ReviewResult, memo: string) => void;
  onLive: () => void;
}) {
  const [memo, setMemo] = useState('');
  const sig = log.signal;
  const isLost = sig?.type === 'camera_lost';
  return (
    <div className={`popup ${isLost ? 'lost' : ''}`} role="dialog" aria-label="이상 신호">
      <div className="row">
        <strong style={{ fontSize: 18 }}>{isLost ? '카메라 가림 · 확인 필요' : '반복 동작 의심 신호 · 확인 필요'}</strong>
        {left > 0 && <span className="planned">남은 신호 {left}건</span>}
      </div>
      <dl>
        <dt>좌석</dt><dd style={{ margin: 0, fontWeight: 700 }}>{log.seatId ? seatLabel(log.seatId) : '-'}</dd>
        <dt>신호 종류</dt><dd style={{ margin: 0 }}>{isLost ? '모든 방향에서 오래 가려짐' : '한 학생에게만 되풀이되는 움직임'}</dd>
        {!isLost && <><dt>동작 묶음</dt><dd style={{ margin: 0 }}>{sig?.group ? GROUP_TEXT[sig.group] : '-'}</dd></>}
        {!isLost && <><dt>반복 횟수</dt><dd style={{ margin: 0 }}>{sig?.count ?? '-'}회</dd></>}
        <dt>처음 감지</dt><dd style={{ margin: 0 }}>시험 시작 후 {formatClock(sig?.firstAt ?? log.at)}</dd>
      </dl>
      {!isLost && sig?.group && sig.centroid && (
        <div>
          <div className="muted">반복 동작 궤적 ({sig.group === 'head' ? '코' : '손목'} 위치, 좌표만 · 시작에서 색이 바뀌며 진행)</div>
          <Trajectory group={sig.group} centroid={sig.centroid} />
        </div>
      )}
      <button disabled={!canLive} onClick={onLive}>이 좌석 실시간 영상</button>
      <textarea placeholder="메모 (선택)" value={memo} onChange={(e) => setMemo(e.target.value)} rows={2} />
      <div className="results">
        <button onClick={() => onReview(log, 'ok', memo)}>이상 없음</button>
        <button onClick={() => onReview(log, 'watch', memo)} style={{ borderColor: 'var(--signal)', color: 'var(--signal)' }}>주의</button>
        <button onClick={() => onReview(log, 'action', memo)} style={{ borderColor: 'var(--lost)', color: 'var(--lost)' }}>조치</button>
      </div>
      <p className="muted" style={{ margin: 0 }}>결과를 고르기 전에는 닫히지 않습니다. 앱은 표시만 하며 판정은 감독관이 합니다.</p>
    </div>
  );
}

function Timeline({ logs, nowAt, viewAt, onView }: { logs: LogEntry[]; nowAt: number; viewAt: number | null; onView: (t: number | null) => void }) {
  const span = Math.max(nowAt, 1000);
  const pos = (t: number) => `${Math.min(100, Math.max(0, (t / span) * 100))}%`;
  const pick = (e: PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const t = ((e.clientX - r.left) / r.width) * span;
    onView(t >= nowAt - span * 0.01 ? null : Math.max(0, t));
  };
  const color = (l: LogEntry) =>
    l.code === 'signal_repeat' ? 'var(--signal)' : l.code === 'signal_lost' ? 'var(--lost)' : l.kind === 'exception' ? '#6b7280' : l.kind === 'review' ? 'var(--accent)' : null;
  return (
    <div>
      <div className="row" style={{ marginBottom: 6 }}>
        <strong>타임라인</strong>
        <span className="muted">시험 시작 ~ 지금 · 주황 = 의심 신호, 빨강 = 카메라 가림, 회색 = 예외, 파랑 = 확인 · 막대를 끌어 지난 시점의 좌석 상태와 로그를 봅니다</span>
        {viewAt !== null && <button onClick={() => onView(null)}>지금으로</button>}
      </div>
      <div
        className="timeline"
        onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); pick(e); }}
        onPointerMove={(e) => { if (e.buttons) pick(e); }}
      >
        {logs.filter((l) => l.at >= 0 && color(l)).map((l) => (
          <div key={l.id} className="mark" style={{ left: pos(l.at), background: color(l)! }} title={`${formatClock(l.at)} ${l.text}`} />
        ))}
        <div className="cursor" style={{ left: pos(viewAt ?? nowAt) }}><div className="handle" /></div>
      </div>
      <div className="row muted" style={{ justifyContent: 'space-between' }}><span>00:00</span><span>{formatClock(nowAt)}</span></div>
    </div>
  );
}

const EXCEPTIONS: { code: LogCode; label: string; seat: boolean; minutes?: boolean; note: string }[] = [
  { code: 'exc_delay', label: '시험지 배부 지연', seat: false, note: config.baselineEnabled ? '시험 시작 시각을 지금으로 다시 맞추고, 그 전까지를 기준 수집으로 본다' : '시험 시작 시각을 지금으로 다시 맞추고, 그 전 동작은 세지 않는다' },
  { code: 'exc_correction', label: '시험지 오류·정정 공지', seat: false, minutes: true, note: '전체 시험 시간 연장' },
  { code: 'exc_toilet', label: '응시자 화장실 이동', seat: true, note: '좌석 "자리 비움" 대기, 경보 없음, 돌아오면 자동 연결 + [복귀 확인]' },
  { code: 'exc_sick', label: '몸이 안 좋음·조기 퇴실', seat: true, note: '해당 좌석 감시 종료' },
  { code: 'exc_late', label: '지각 입실', seat: true, note: config.baselineEnabled ? '지금 앉은 사람을 등록하고 기준 수집 없이 감시 시작' : '지금 앉은 사람을 등록하고 감시 시작' },
  { code: 'exc_extend', label: '시간 연장 대상 응시자', seat: true, minutes: true, note: '해당 좌석만 종료 시각 연장 (표시)' },
  { code: 'exc_camera', label: '카메라·네트워크 장애', seat: true, note: '해당 좌석을 감독관 직접 감독으로 전환' },
  { code: 'exc_halt', label: '정전·화재 경보 등 중단', seat: false, note: '전체 시간 정지, 재개하면 다시 셈' },
  { code: 'exc_other', label: '기타', seat: false, note: '직접 입력 (좌석은 선택)' },
];

function ExceptionDialog({ seats, paused, onClose, onApply }: {
  seats: SeatArea[];
  paused: boolean;
  onClose: () => void;
  onApply: (list: ExceptionInput[]) => Promise<string | null>;
}) {
  const [busy, setBusy] = useState(false);
  const [checked, setChecked] = useState<Set<LogCode>>(new Set());
  const [seatId, setSeatId] = useState('');
  const [minutes, setMinutes] = useState(10);
  const [text, setText] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const needSeat = EXCEPTIONS.some((e) => e.seat && checked.has(e.code));
  const apply = async () => {
    if (needSeat && !seatId) return setErr('좌석을 고르세요.');
    if (checked.has('exc_other') && !text.trim()) return setErr('기타 내용을 입력하세요.');
    const list = EXCEPTIONS.filter((e) => checked.has(e.code)).map((e) => ({
      code: e.code,
      seatId: e.seat || (e.code === 'exc_other' && seatId) ? seatId || undefined : undefined,
      minutes: e.minutes ? minutes : undefined,
      text: e.code === 'exc_other' ? text.trim() : undefined,
    }));
    setBusy(true);
    const r = await onApply(list);
    setBusy(false);
    if (r) setErr(r);
    else onClose();
  };
  return (
    <div className="modal-bg">
      <div className="modal stack">
        <h2>예외 상황</h2>
        {EXCEPTIONS.map((e) => (
          <label key={e.code} style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: 8, alignItems: 'start' }}>
            <input type="checkbox" checked={checked.has(e.code)} disabled={e.code === 'exc_halt' && paused}
              onChange={(ev) => {
                const n = new Set(checked);
                if (ev.target.checked) n.add(e.code);
                else n.delete(e.code);
                setChecked(n);
              }} />
            <span><strong>{e.label}</strong> <span className="muted">— {e.note}{e.code === 'exc_halt' && paused ? ' (지금 정지 중, 상단 [시험 재개])' : ''}</span></span>
          </label>
        ))}
        {checked.has('exc_other') && <input value={text} onChange={(e) => setText(e.target.value)} placeholder="기타 내용" />}
        <div className="row">
          <label className="field">좌석
            <select value={seatId} onChange={(e) => setSeatId(e.target.value)}>
              <option value="">선택</option>
              {seats.map((s) => <option key={s.id} value={s.id}>{seatLabel(s.id)}</option>)}
            </select>
          </label>
          {EXCEPTIONS.some((e) => e.minutes && checked.has(e.code)) && (
            <label className="field">연장(분)<input type="number" min={1} value={minutes} onChange={(e) => setMinutes(Number(e.target.value))} style={{ width: 90 }} /></label>
          )}
        </div>
        {err && <p className="bad">{err}</p>}
        <div className="row">
          <button className="primary" disabled={checked.size === 0 || busy} onClick={() => void apply()}>{busy ? '적용 중…' : '적용'}</button>
          <button onClick={onClose}>취소</button>
        </div>
      </div>
    </div>
  );
}
