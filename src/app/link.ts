// 감독관 화면이 카메라를 다루는 방법 (단계 7). 같은 기기 카메라(LocalLink)든 연결 코드로 붙은 다른 기기(RemoteLink)든
// 화면은 같은 명령을 보내고 같은 이벤트(NodeEvent)를 받는다. 이벤트의 시각은 이 기기의 performance.now 기준으로 바꿔 준다.

import type { Rect, SeatArea } from '../engine/seats';
import type { SeatMode } from '../engine/session';
import type { RelayClient } from '../shared/relay';
import { prefixEvent, toGlobalId, toLocalId } from './cameras';
import type { CameraNode, NodeEvent } from './CameraNode';
import type { CameraCommand, CameraReport } from './protocol';

export interface CameraLink {
  readonly kind: 'local' | 'remote' | 'multi';
  readonly cameraId: string;
  /** 좌석 id 앞에 붙는 카메라 번호 글자 (카메라 1은 '') */
  readonly prefix: string;
  /** 같은 기기 카메라일 때만 있음 (실시간 영상, 좌석 그리기) */
  readonly node: CameraNode | null;
  setSetup(seats: SeatArea[], zones: Rect[]): void;
  /** 승인: 지금 좌석에 앉은 사람을 등록. 등록된 좌석 id */
  register(): Promise<string[]>;
  /** 지각 입실 등록 */
  registerSeat(seatId: string): Promise<boolean>;
  /** 좌석 자동 찾기 (좌석 id에 카메라 번호가 붙어 있음) */
  autoSeats(): Promise<SeatArea[]>;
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
  readonly prefix = '';
  constructor(readonly node: CameraNode) {}
  get cameraId() { return this.node.cameraId; }
  setSetup(seats: SeatArea[], zones: Rect[]) { this.node.setSetup({ seats, zones, anchors: {} }); }
  register() { return Promise.resolve(this.node.register()); }
  registerSeat(seatId: string) { return Promise.resolve(this.node.registerSeat(seatId)); }
  autoSeats() { return Promise.resolve(this.node.autoSeats()); }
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
  private waiting = new Map<number, (r: { ok: boolean; ids?: string[]; seats?: SeatArea[] }) => void>();
  readonly sync = new ClockSync();

  /** relay: 지금 쓰는 중계 연결 (방을 새로 만들면 바뀐다). prefix: 이 카메라 좌석 id 앞에 붙일 글자 (cameras.ts) */
  constructor(readonly cameraId: string, private relay: () => RelayClient | null, private onEvent: (e: NodeEvent) => void, readonly prefix = '') {}

  private g = (id: string) => toGlobalId(this.prefix, id);
  private l = (id: string) => toLocalId(this.prefix, id);

  /** 중계 서버에서 이 카메라의 메시지를 받으면 부른다 */
  receive(r: CameraReport): void {
    this.sync.observe(r.now, performance.now());
    if (r.type === 'reply') {
      this.waiting.get(r.reqId)?.(r);
      this.waiting.delete(r.reqId);
      return;
    }
    if (r.type === 'setup' || r.type === 'rtc' || r.type === 'live_error') return;
    const { now: _now, ...ev } = r;
    this.onEvent(prefixEvent(localizeEvent(ev as NodeEvent, this.sync), this.prefix));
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

  /** 모아 두지 않고 지금만 보내는 명령 (실시간 영상 연결처럼 늦게 가면 의미 없는 것). 보냈으면 true */
  sendNow(c: CameraCommand): boolean {
    return this.online && !!this.relay()?.send(c, this.cameraId);
  }

  /** 답을 기다리는 명령. 연결이 끊겨 있으면 다시 연결될 때까지 기다리지 않고 timeoutMs 뒤 실패로 본다 */
  private ask(make: (reqId: number) => CameraCommand, timeoutMs = 8000): Promise<{ ok: boolean; ids?: string[]; seats?: SeatArea[] }> {
    const reqId = ++this.reqId;
    return new Promise((resolve) => {
      this.waiting.set(reqId, resolve);
      this.send(make(reqId));
      setTimeout(() => {
        if (this.waiting.delete(reqId)) resolve({ ok: false });
      }, timeoutMs);
    });
  }

  /** 감독관 화면에서 고친 차례 번호 (카메라 기기가 이 번호까지 반영했다고 알려 오면 그 보고를 믿는다) */
  setupRev = 0;
  /** 감독관 화면에서 그린 좌석·통로를 카메라 기기로 보낸다 (승인 전) */
  setSetup(seats: SeatArea[], zones: Rect[]) {
    this.send({ cmd: 'setup', rev: ++this.setupRev, seats: seats.map((s) => ({ ...s, id: this.l(s.id) })), zones });
  }
  async register() {
    const r = await this.ask((reqId) => ({ cmd: 'register', reqId }));
    return r.ok ? (r.ids ?? []).map(this.g) : [];
  }
  async registerSeat(seatId: string) {
    return (await this.ask((reqId) => ({ cmd: 'registerSeat', reqId, seatId: this.l(seatId) }))).ok;
  }
  async autoSeats() {
    const r = await this.ask((reqId) => ({ cmd: 'autoSeats', reqId }));
    return r.ok ? (r.seats ?? []).map((s) => ({ ...s, id: this.g(s.id) })) : [];
  }
  startBaseline() { this.send({ cmd: 'startBaseline' }); }
  startExam() { this.send({ cmd: 'startExam' }); }
  setMode(seatId: string, mode: SeatMode) { this.send({ cmd: 'setMode', seatId: this.l(seatId), mode }); }
  setPaused(on: boolean) { this.send({ cmd: 'setPaused', on }); }
  setPatrol(on: boolean) { this.send({ cmd: 'setPatrol', on }); }
  setChecking(seatId: string, on: boolean) { this.send({ cmd: 'setChecking', seatId: this.l(seatId), on }); }
  end() { this.send({ cmd: 'end' }); }
}

/**
 * 카메라 여러 대를 하나처럼 다룬다. 좌석 명령은 그 좌석을 보는 카메라에만, 나머지는 모든 카메라에 보낸다.
 * 카메라마다 좌석이 따로라서(한 좌석을 두 방향에서 보는 것은 예정) 신호도 카메라별로 따로 나온다.
 */
export class MultiLink implements CameraLink {
  readonly kind = 'multi';
  readonly cameraId = 'multi';
  readonly prefix = '';
  private links: CameraLink[] = [];

  add(link: CameraLink): void { this.links.push(link); }
  remove(cameraId: string): void { this.links = this.links.filter((l) => l.cameraId !== cameraId); }
  get(cameraId: string): CameraLink | undefined { return this.links.find((l) => l.cameraId === cameraId); }
  list(): CameraLink[] { return [...this.links]; }
  get size(): number { return this.links.length; }
  get node(): CameraNode | null { return this.links.find((l) => l.node)?.node ?? null; }

  /** 좌석 id → 그 좌석을 보는 카메라 (앞 글자가 가장 긴 것) */
  owner(seatId: string): CameraLink | undefined {
    return [...this.links].sort((a, b) => b.prefix.length - a.prefix.length).find((l) => seatId.startsWith(l.prefix));
  }

  setSetup(seats: SeatArea[], zones: Rect[]) {
    // 같은 기기 카메라만 감독관 화면에서 좌석을 그린다 (다른 기기는 그 기기에서)
    for (const l of this.links) if (l.kind === 'local') l.setSetup(seats, zones);
  }
  async register() {
    return (await Promise.all(this.links.map((l) => l.register()))).flat();
  }
  async registerSeat(seatId: string) {
    return (await this.owner(seatId)?.registerSeat(seatId)) ?? false;
  }
  async autoSeats() {
    return (await Promise.all(this.links.map((l) => l.autoSeats()))).flat();
  }
  startBaseline() { this.links.forEach((l) => l.startBaseline()); }
  startExam() { this.links.forEach((l) => l.startExam()); }
  setMode(seatId: string, mode: SeatMode) { this.owner(seatId)?.setMode(seatId, mode); }
  setPaused(on: boolean) { this.links.forEach((l) => l.setPaused(on)); }
  setPatrol(on: boolean) { this.links.forEach((l) => l.setPatrol(on)); }
  setChecking(seatId: string, on: boolean) { this.owner(seatId)?.setChecking(seatId, on); }
  end() { this.links.forEach((l) => l.end()); }
}
