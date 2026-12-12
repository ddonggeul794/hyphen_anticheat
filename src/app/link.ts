// 감독관 화면이 카메라를 다루는 방법 (단계 7). 같은 기기 카메라(LocalLink)든 연결 코드로 붙은 다른 기기(RemoteLink)든
// 화면은 같은 명령을 보내고 같은 이벤트(NodeEvent)를 받는다. 이벤트의 시각은 이 기기의 performance.now 기준으로 바꿔 준다.

import type { Rect, SeatArea } from '../engine/seats';
import type { SeatMode } from '../engine/session';
import type { RelayClient } from '../shared/relay';
import type { CameraNode, NodeEvent } from './CameraNode';
import type { CameraCommand, CameraReport } from './protocol';

export interface CameraLink {
  readonly kind: 'local' | 'remote';
  readonly cameraId: string;
  /** 같은 기기 카메라일 때만 있음 (실시간 영상, 좌석 그리기) */
  readonly node: CameraNode | null;
  setSetup(seats: SeatArea[], zones: Rect[]): void;
  /** 승인: 지금 좌석에 앉은 사람을 등록. 등록된 좌석 id */
  register(): Promise<string[]>;
  /** 지각 입실 등록 */
  registerSeat(seatId: string): Promise<boolean>;
  startBaseline(): void;
  startExam(): void;
  setMode(seatId: string, mode: SeatMode): void;
  setPaused(on: boolean): void;
  setPatrol(on: boolean): void;
  setChecking(seatId: string, on: boolean): void;
  end(): void;
}

export class LocalLink implements CameraLink {
  readonly kind = 'local';
  constructor(readonly node: CameraNode) {}
  get cameraId() { return this.node.cameraId; }
  setSetup(seats: SeatArea[], zones: Rect[]) { this.node.setSetup({ seats, zones, anchors: {} }); }
  register() { return Promise.resolve(this.node.register()); }
  registerSeat(seatId: string) { return Promise.resolve(this.node.registerSeat(seatId)); }
  startBaseline() { this.node.startBaseline(performance.now()); }
  startExam() { this.node.startExam(performance.now()); }
  setMode(seatId: string, mode: SeatMode) { this.node.setMode(seatId, mode); }
  setPaused(on: boolean) { this.node.setPaused(on); }
  setPatrol(on: boolean) { this.node.setPatrol(on); }
  setChecking(seatId: string, on: boolean) { this.node.setChecking(seatId, on); }
  end() { this.node.close(); }
}

/** 카메라 기기 시각 → 이 기기 시각. 받은 시각 - 보낸 시각 중 가장 작은 값(전송 지연이 가장 짧았던 것)을 차이로 쓴다 */
export class ClockSync {
  private offset: number | null = null;
  observe(remoteNow: number, localNow: number): void {
    const d = localNow - remoteNow;
    if (this.offset === null || d < this.offset) this.offset = d;
  }
  toLocal(remoteT: number): number {
    return remoteT + (this.offset ?? 0);
  }
}

/** 카메라 기기에서 온 이벤트의 시각을 이 기기 시각으로 바꾼다 */
export function localizeEvent(e: NodeEvent, sync: ClockSync): NodeEvent {
  if (e.type === 'presence') return { ...e, event: { ...e.event, t: sync.toLocal(e.event.t) } };
  if (e.type === 'status') {
    return { ...e, t: sync.toLocal(e.t), seats: e.seats.map((s) => ({ ...s, hiddenSince: s.hiddenSince === null ? null : sync.toLocal(s.hiddenSince) })) };
  }
  return e;
}

export class RemoteLink implements CameraLink {
  readonly kind = 'remote';
  readonly node = null;
  private reqId = 0;
  private waiting = new Map<number, (r: { ok: boolean; ids?: string[] }) => void>();
  readonly sync = new ClockSync();

  /** relay: 지금 쓰는 중계 연결 (방을 새로 만들면 바뀐다) */
  constructor(readonly cameraId: string, private relay: () => RelayClient | null, private onEvent: (e: NodeEvent) => void) {}

  /** 중계 서버에서 이 카메라의 메시지를 받으면 부른다 */
  receive(r: CameraReport): void {
    this.sync.observe(r.now, performance.now());
    if (r.type === 'reply') {
      this.waiting.get(r.reqId)?.(r);
      this.waiting.delete(r.reqId);
      return;
    }
    if (r.type === 'setup') return;
    const { now: _now, ...ev } = r;
    this.onEvent(localizeEvent(ev as NodeEvent, this.sync));
  }

  private online = false;
  private queue: CameraCommand[] = [];

  /** 카메라 기기가 중계 서버에 붙어 있는지. 끊긴 동안의 명령은 모아 두었다가 다시 붙으면 차례로 보낸다 */
  setOnline(on: boolean): void {
    this.online = on;
    if (!on) return;
    const q = this.queue;
    this.queue = [];
    for (const c of q) this.send(c);
  }

  private send(c: CameraCommand): void {
    if (!this.online || !this.relay()?.send(c, this.cameraId)) this.queue.push(c);
  }

  /** 답을 기다리는 명령. 연결이 끊겨 있으면 다시 연결될 때까지 기다리지 않고 timeoutMs 뒤 실패로 본다 */
  private ask(make: (reqId: number) => CameraCommand, timeoutMs = 8000): Promise<{ ok: boolean; ids?: string[] }> {
    const reqId = ++this.reqId;
    return new Promise((resolve) => {
      this.waiting.set(reqId, resolve);
      this.send(make(reqId));
      setTimeout(() => {
        if (this.waiting.delete(reqId)) resolve({ ok: false });
      }, timeoutMs);
    });
  }

  setSetup() {
    // 좌석 영역은 카메라 기기 화면에서 그린다 (영상이 기기 밖으로 나가지 않으므로)
  }
  async register() {
    const r = await this.ask((reqId) => ({ cmd: 'register', reqId }));
    return r.ok ? (r.ids ?? []) : [];
  }
  async registerSeat(seatId: string) {
    return (await this.ask((reqId) => ({ cmd: 'registerSeat', reqId, seatId }))).ok;
  }
  startBaseline() { this.send({ cmd: 'startBaseline' }); }
  startExam() { this.send({ cmd: 'startExam' }); }
  setMode(seatId: string, mode: SeatMode) { this.send({ cmd: 'setMode', seatId, mode }); }
  setPaused(on: boolean) { this.send({ cmd: 'setPaused', on }); }
  setPatrol(on: boolean) { this.send({ cmd: 'setPatrol', on }); }
  setChecking(seatId: string, on: boolean) { this.send({ cmd: 'setChecking', seatId, on }); }
  end() { this.send({ cmd: 'end' }); }
}
