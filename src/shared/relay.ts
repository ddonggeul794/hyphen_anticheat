// 중계 서버 연결 (단계 7). 감독관 화면은 방을 만들고(host), 카메라 기기는 연결 코드로 들어온다(join).
// 연결이 끊기면 방 id + 토큰으로 자동으로 다시 붙는다. 영상은 보내지 않는다: 오가는 것은 신호·좌석 상태·명령뿐이다.

export type RelayState = 'connecting' | 'open' | 'closed';

export type RoomInfo = {
  roomId: string;
  code: string;
  /** 연결 코드 만료 시각 (Date.now 기준 ms) */
  expiresAt: number;
  cameras: { cameraId: string; name: string; on: boolean }[];
};

export type RelayEvent =
  | { t: 'room'; room: RoomInfo }
  | { t: 'joined'; cameraId: string; host: boolean }
  | { t: 'peer'; cameraId: string; name: string; on: boolean }
  | { t: 'host'; on: boolean }
  | { t: 'msg'; from: string; data: unknown }
  | { t: 'error'; reason: string }
  | { t: 'closed'; reason: string }
  | { t: 'state'; state: RelayState };

export const RELAY_ERROR_TEXT: Record<string, string> = {
  bad_code: '연결 코드가 맞지 않습니다.',
  code_expired: '연결 코드가 만료되었습니다. 감독관 화면에서 [새 코드]를 누르세요.',
  no_room: '시험 방이 없어졌습니다. 감독관 화면에서 새 코드를 받아 다시 연결하세요.',
  ended: '감독관이 시험을 끝냈습니다.',
  kicked: '감독관 화면이 이 카메라 연결을 끊었습니다.',
  host_gone: '감독관 화면이 오래 연결되지 않아 방이 닫혔습니다.',
  too_old: '시험 방 유효 시간이 지났습니다.',
  unreachable: '중계 서버에 연결할 수 없습니다.',
};

const DEFAULT_REMOTE = 'wss://hyphen-anticheat-relay.onrender.com';
const STORE_KEY = 'relayUrl';

/** 중계 서버 주소: 화면에서 바꾼 값 → 빌드 설정(VITE_RELAY_URL) → 개발 서버의 /relay → 기본 배포 주소 */
export function relayUrl(): string {
  const saved = typeof localStorage !== 'undefined' ? localStorage.getItem(STORE_KEY) : null;
  if (saved) return saved;
  const env = import.meta.env.VITE_RELAY_URL as string | undefined;
  if (env) return env;
  if (import.meta.env.DEV) return `wss://${location.host}/relay`;
  return DEFAULT_REMOTE;
}

/** 빈 값이면 기본값으로 되돌린다 */
export function setRelayUrl(url: string): void {
  if (url.trim()) localStorage.setItem(STORE_KEY, url.trim());
  else localStorage.removeItem(STORE_KEY);
}

/** 잠든 무료 호스팅 서버를 미리 깨운다 (HTTP 요청 한 번) */
export function wakeRelay(url = relayUrl()): Promise<boolean> {
  const http = url.replace(/^ws/, 'http');
  return fetch(http, { mode: 'cors', cache: 'no-store' }).then((r) => r.ok, () => false);
}

type Resume =
  | { role: 'host'; roomId: string; hostToken: string }
  | { role: 'camera'; roomId: string; cameraId: string; token: string };

export class RelayClient {
  private ws: WebSocket | null = null;
  private resume: Resume | null = null;
  private pending: object | null = null;
  private retry = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  state: RelayState = 'closed';

  constructor(private onEvent: (e: RelayEvent) => void, private url = relayUrl()) {}

  /** 감독관 화면: 새 방을 만든다 (연결 코드를 받음) */
  host(): void {
    this.start({ t: 'host' });
  }

  /** 카메라 기기: 연결 코드로 방에 들어간다 */
  join(code: string, name: string): void {
    this.resume = null;
    this.start({ t: 'join', code, name });
  }

  /** 카메라 → 감독관, 또는 감독관 → 카메라(to 없으면 모두) */
  send(data: unknown, to?: string): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN || !this.resume) return false;
    this.ws.send(JSON.stringify({ t: 'send', to, data }));
    return true;
  }

  /** 감독관 화면: 새 연결 코드 */
  renew(): void {
    this.raw({ t: 'renew' });
  }

  kick(cameraId: string): void {
    this.raw({ t: 'kick', cameraId });
  }

  /** 감독관 화면: 시험 종료 → 방을 닫는다 (코드 만료) */
  closeRoom(): void {
    this.raw({ t: 'close' });
    this.stop();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.ws?.close();
    this.ws = null;
    this.setState('closed');
  }

  private raw(m: object): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m));
  }

  private setState(s: RelayState): void {
    if (this.state === s) return;
    this.state = s;
    this.onEvent({ t: 'state', state: s });
  }

  private start(first: object): void {
    this.stopped = false;
    this.pending = first;
    this.retry = 0;
    this.connect();
  }

  private connect(): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.ws?.close();
    this.setState('connecting');
    let ws: WebSocket;
    try {
      ws = new WebSocket(this.url);
    } catch {
      this.onEvent({ t: 'error', reason: 'unreachable' });
      this.setState('closed');
      return;
    }
    this.ws = ws;
    let opened = false;
    ws.onopen = () => {
      opened = true;
      const r = this.resume;
      const hello = r
        ? r.role === 'host'
          ? { t: 'host_resume', roomId: r.roomId, hostToken: r.hostToken }
          : { t: 'rejoin', roomId: r.roomId, cameraId: r.cameraId, token: r.token }
        : this.pending;
      if (hello) ws.send(JSON.stringify(hello));
    };
    ws.onmessage = (e) => {
      let m: Record<string, unknown>;
      try {
        m = JSON.parse(String(e.data));
      } catch {
        return;
      }
      switch (m.t) {
        case 'room':
          this.resume = { role: 'host', roomId: String(m.roomId), hostToken: String(m.hostToken) };
          this.retry = 0;
          this.setState('open');
          this.onEvent({ t: 'room', room: { roomId: String(m.roomId), code: String(m.code), expiresAt: Number(m.expiresAt), cameras: (m.cameras as RoomInfo['cameras']) ?? [] } });
          break;
        case 'joined':
          this.resume = { role: 'camera', roomId: String(m.roomId), cameraId: String(m.cameraId), token: String(m.token) };
          this.retry = 0;
          this.setState('open');
          this.onEvent({ t: 'joined', cameraId: String(m.cameraId), host: !!m.host });
          break;
        case 'peer':
          this.onEvent({ t: 'peer', cameraId: String(m.cameraId), name: String(m.name), on: !!m.on });
          break;
        case 'host':
          this.onEvent({ t: 'host', on: !!m.on });
          break;
        case 'msg':
          this.onEvent({ t: 'msg', from: String(m.from), data: m.data });
          break;
        case 'error':
          // 다시 붙기 실패(방 없어짐)면 더 시도하지 않는다
          if (m.reason === 'no_room') this.resume = null;
          this.onEvent({ t: 'error', reason: String(m.reason) });
          if (!this.resume) this.stop();
          break;
        case 'closed':
          this.resume = null;
          this.onEvent({ t: 'closed', reason: String(m.reason) });
          this.stop();
          break;
        default:
          break;
      }
    };
    ws.onclose = () => {
      if (this.ws !== ws || this.stopped) return;
      this.ws = null;
      this.setState('connecting');
      if (!opened && this.retry === 0) this.onEvent({ t: 'error', reason: 'unreachable' });
      // 방에 들어간 적이 없으면(처음 연결 실패) 몇 번만, 들어간 뒤에는 계속 다시 시도한다
      if (!this.resume && this.retry >= 3) {
        this.setState('closed');
        return;
      }
      const wait = Math.min(10_000, 1000 * 2 ** this.retry++);
      this.timer = setTimeout(() => this.connect(), wait);
    };
  }
}
