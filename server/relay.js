// 단계 7 중계 서버: 카메라 기기와 감독관 화면을 "방"으로 이어 메시지만 전달한다.
// - 방은 감독관 화면이 만든다. 연결 코드(6자리)는 방에 처음 들어올 때만 쓰고, 정해진 시간이 지나면 만료된다.
// - 서버는 메시지를 저장하지도, 내용을 로그로 남기지도 않는다. 오가는 것은 의심 신호·좌석 상태·명령뿐이고 영상은 없다.
// - 연결이 잠깐 끊겨도(휴대폰 화면 꺼짐, 와이파이 전환) 방 id + 토큰으로 다시 붙을 수 있다.

import { randomBytes, randomInt } from 'node:crypto';
import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';

/**
 * @typedef {{
 *   port?: number,
 *   allowedOrigins?: string[],
 *   codeTtlMs?: number,
 *   hostGraceMs?: number,
 *   maxRoomMs?: number,
 *   maxJoinFails?: number,
 *   pingMs?: number,
 * }} RelayOptions
 */

const DEFAULTS = {
  port: 8787,
  /** 이 목록 + localhost·사설망 주소(개발용)에서 연 페이지만 받는다 */
  allowedOrigins: ['https://ddonggeul794.github.io'],
  /** 연결 코드 유효 시간 (새 카메라가 들어올 수 있는 시간) */
  codeTtlMs: 10 * 60_000,
  /** 감독관 화면이 끊긴 뒤 방을 남겨 두는 시간 (감독관 휴대폰 화면이 시험 내내 꺼져 있어도 방이 남도록 길게) */
  hostGraceMs: 3 * 60 * 60_000,
  /** 방 최대 수명 (시험 한 번) */
  maxRoomMs: 6 * 60 * 60_000,
  /** 한 연결에서 틀린 코드를 이만큼 넣으면 끊는다 */
  maxJoinFails: 10,
  pingMs: 25_000,
};

const PRIVATE_HOST = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)$/;

/** @param {string | undefined} origin @param {string[]} allowed */
export function originAllowed(origin, allowed) {
  if (!origin) return false;
  if (allowed.includes('*') || allowed.includes(origin)) return true;
  try {
    return PRIVATE_HOST.test(new URL(origin).hostname);
  } catch {
    return false;
  }
}

const token = () => randomBytes(16).toString('hex');

/**
 * @param {RelayOptions} [opts]
 * @returns {Promise<{ port: number, close: () => Promise<void>, stats: () => { rooms: number, clients: number } }>}
 */
export function startRelay(opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  /** @type {Map<string, Room>} 방 id → 방 */
  const rooms = new Map();
  /** @type {Map<string, string>} 연결 코드 → 방 id */
  const codes = new Map();

  /**
   * @typedef {{ ws: import('ws').WebSocket | null, token: string, name: string }} Peer
   * @typedef {{ id: string, code: string, codeExpires: number, created: number, hostToken: string,
   *   host: import('ws').WebSocket | null, hostGoneAt: number | null, cameras: Map<string, Peer>, nextCam: number }} Room
   */

  const send = (ws, msg) => {
    if (ws && ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
  };

  const newCode = () => {
    for (;;) {
      const c = String(randomInt(0, 1_000_000)).padStart(6, '0');
      if (!codes.has(c)) return c;
    }
  };

  const issueCode = (room) => {
    codes.delete(room.code);
    room.code = newCode();
    room.codeExpires = Date.now() + o.codeTtlMs;
    codes.set(room.code, room.id);
  };

  const roomInfo = (room) => ({
    t: 'room', roomId: room.id, code: room.code, expiresAt: room.codeExpires, hostToken: room.hostToken,
    cameras: [...room.cameras].map(([cameraId, p]) => ({ cameraId, name: p.name, on: !!p.ws })),
  });

  const closeRoom = (room, reason) => {
    codes.delete(room.code);
    rooms.delete(room.id);
    for (const p of room.cameras.values()) {
      send(p.ws, { t: 'closed', reason });
      p.ws?.close(1000, 'closed');
    }
    if (room.host) {
      send(room.host, { t: 'closed', reason });
      room.host.close(1000, 'closed');
    }
  };

  const http = createServer((req, res) => {
    // Render 같은 호스팅의 상태 확인과 잠든 서버 깨우기용. 방·메시지 정보는 내보내지 않는다.
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'access-control-allow-origin': '*' });
    res.end('ok');
  });

  const wss = new WebSocketServer({
    server: http,
    maxPayload: 64 * 1024,
    verifyClient: (info) => originAllowed(info.origin, o.allowedOrigins),
  });
  // 포트 충돌 등 HTTP 서버 오류는 아래 listen 쪽에서 처리한다
  wss.on('error', () => undefined);

  wss.on('connection', (ws) => {
    /** @type {{ room: Room | null, role: 'host' | 'camera' | null, cameraId: string | null, fails: number, alive: boolean }} */
    const me = { room: null, role: null, cameraId: null, fails: 0, alive: true };
    ws.on('pong', () => { me.alive = true; });
    // @ts-ignore 연결별 상태 (ping 확인용)
    ws.me = me;

    const fail = (reason) => {
      send(ws, { t: 'error', reason });
      if (++me.fails >= o.maxJoinFails) ws.close(1008, 'too many failures');
    };

    const attachHost = (room) => {
      if (room.host && room.host !== ws) room.host.close(1000, 'replaced');
      room.host = ws;
      room.hostGoneAt = null;
      me.room = room;
      me.role = 'host';
      send(ws, roomInfo(room));
      for (const p of room.cameras.values()) send(p.ws, { t: 'host', on: true });
    };

    const attachCamera = (room, cameraId, peer) => {
      if (peer.ws && peer.ws !== ws) peer.ws.close(1000, 'replaced');
      peer.ws = ws;
      me.room = room;
      me.role = 'camera';
      me.cameraId = cameraId;
      send(ws, { t: 'joined', roomId: room.id, cameraId, token: peer.token, host: !!room.host });
      send(room.host, { t: 'peer', cameraId, name: peer.name, on: true });
    };

    ws.on('message', (raw, isBinary) => {
      if (isBinary) return;
      let m;
      try {
        m = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (!m || typeof m !== 'object') return;

      if (me.role === null) {
        if (m.t === 'host') {
          const room = { id: token(), code: '', codeExpires: 0, created: Date.now(), hostToken: token(), host: null, hostGoneAt: null, cameras: new Map(), nextCam: 1 };
          rooms.set(room.id, room);
          issueCode(room);
          attachHost(room);
        } else if (m.t === 'host_resume') {
          const room = rooms.get(String(m.roomId));
          if (!room || room.hostToken !== m.hostToken) return fail('no_room');
          attachHost(room);
        } else if (m.t === 'join') {
          const roomId = codes.get(String(m.code ?? '').trim());
          const room = roomId ? rooms.get(roomId) : undefined;
          if (!room) return fail('bad_code');
          if (Date.now() > room.codeExpires) return fail('code_expired');
          const cameraId = `cam-${room.nextCam++}`;
          const peer = { ws: null, token: token(), name: String(m.name ?? '').slice(0, 40) || cameraId };
          room.cameras.set(cameraId, peer);
          attachCamera(room, cameraId, peer);
        } else if (m.t === 'rejoin') {
          const room = rooms.get(String(m.roomId));
          const peer = room?.cameras.get(String(m.cameraId));
          if (!room || !peer || peer.token !== m.token) return fail('no_room');
          attachCamera(room, String(m.cameraId), peer);
        }
        return;
      }

      const room = me.room;
      if (!room || !rooms.has(room.id)) return;
      if (me.role === 'host') {
        if (m.t === 'send') {
          if (m.to) send(room.cameras.get(String(m.to))?.ws ?? null, { t: 'msg', from: 'host', data: m.data });
          else for (const p of room.cameras.values()) send(p.ws, { t: 'msg', from: 'host', data: m.data });
        } else if (m.t === 'renew') {
          issueCode(room);
          send(ws, roomInfo(room));
        } else if (m.t === 'kick') {
          const p = room.cameras.get(String(m.cameraId));
          if (p) {
            room.cameras.delete(String(m.cameraId));
            send(p.ws, { t: 'closed', reason: 'kicked' });
            p.ws?.close(1000, 'kicked');
          }
        } else if (m.t === 'close') {
          closeRoom(room, 'ended');
        }
      } else if (m.t === 'send') {
        send(room.host, { t: 'msg', from: me.cameraId, data: m.data });
      }
    });

    ws.on('close', () => {
      const room = me.room;
      if (!room || !rooms.has(room.id)) return;
      if (me.role === 'host' && room.host === ws) {
        room.host = null;
        room.hostGoneAt = Date.now();
        for (const p of room.cameras.values()) send(p.ws, { t: 'host', on: false });
      } else if (me.role === 'camera' && me.cameraId) {
        const p = room.cameras.get(me.cameraId);
        if (p && p.ws === ws) {
          p.ws = null;
          send(room.host, { t: 'peer', cameraId: me.cameraId, name: p.name, on: false });
        }
      }
    });
  });

  // 끊긴 연결 정리, 오래된 방 정리
  const timer = setInterval(() => {
    for (const ws of wss.clients) {
      // @ts-ignore
      const me = ws.me;
      if (me && !me.alive) {
        ws.terminate();
        continue;
      }
      if (me) me.alive = false;
      ws.ping();
    }
    const now = Date.now();
    for (const room of [...rooms.values()]) {
      if (now - room.created > o.maxRoomMs) closeRoom(room, 'too_old');
      else if (room.hostGoneAt !== null && now - room.hostGoneAt > o.hostGraceMs) closeRoom(room, 'host_gone');
    }
  }, o.pingMs);

  return new Promise((resolve, reject) => {
    http.once('error', (err) => {
      clearInterval(timer);
      reject(err);
    });
    http.listen(o.port, () => {
      const addr = http.address();
      resolve({
        port: typeof addr === 'object' && addr ? addr.port : o.port,
        stats: () => ({ rooms: rooms.size, clients: wss.clients.size }),
        close: () => new Promise((done) => {
          clearInterval(timer);
          for (const ws of wss.clients) ws.terminate();
          wss.close(() => http.close(() => done()));
        }),
      });
    });
  });
}
