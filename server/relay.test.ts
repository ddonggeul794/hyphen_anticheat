import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
// @ts-ignore 서버는 순수 JS
import { originAllowed, startRelay } from './relay.js';

type Msg = Record<string, any>;
type Relay = { port: number; close: () => Promise<void>; stats: () => { rooms: number; clients: number } };

const ORIGIN = 'https://ddonggeul794.github.io';

/** 받은 메시지를 쌓아 두고 조건에 맞는 것을 기다리는 테스트용 클라이언트 */
async function client(port: number, origin = ORIGIN) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`, { origin });
  const inbox: Msg[] = [];
  const waiters: { pred: (m: Msg) => boolean; done: (m: Msg) => void }[] = [];
  ws.on('message', (raw) => {
    const m = JSON.parse(raw.toString());
    const w = waiters.findIndex((x) => x.pred(m));
    if (w >= 0) waiters.splice(w, 1)[0]!.done(m);
    else inbox.push(m);
  });
  await new Promise<void>((res, rej) => { ws.once('open', () => res()); ws.once('error', rej); });
  return {
    ws,
    send: (m: Msg) => ws.send(JSON.stringify(m)),
    next: (pred: (m: Msg) => boolean = () => true) => new Promise<Msg>((done, fail) => {
      const i = inbox.findIndex(pred);
      if (i >= 0) return done(inbox.splice(i, 1)[0]!);
      waiters.push({ pred, done });
      setTimeout(() => fail(new Error('timeout')), 2000);
    }),
  };
}

let relay: Relay | null = null;
afterEach(async () => { await relay?.close(); relay = null; });

describe('중계 서버', () => {
  it('코드로 들어온 카메라와 감독관 사이에 메시지를 주고받는다', async () => {
    relay = await startRelay({ port: 0 });
    const host = await client(relay.port);
    host.send({ t: 'host' });
    const room = await host.next((m) => m.t === 'room');
    expect(room.code).toMatch(/^\d{6}$/);

    const cam = await client(relay.port);
    cam.send({ t: 'join', code: room.code, name: '정면' });
    const joined = await cam.next((m) => m.t === 'joined');
    expect(joined.cameraId).toBe('cam-1');
    expect(await host.next((m) => m.t === 'peer')).toMatchObject({ cameraId: 'cam-1', name: '정면', on: true });

    cam.send({ t: 'send', data: { type: 'status', n: 1 } });
    expect(await host.next((m) => m.t === 'msg')).toEqual({ t: 'msg', from: 'cam-1', data: { type: 'status', n: 1 } });
    host.send({ t: 'send', to: 'cam-1', data: { cmd: 'startExam' } });
    expect(await cam.next((m) => m.t === 'msg')).toEqual({ t: 'msg', from: 'host', data: { cmd: 'startExam' } });
  });

  it('틀린 코드·만료된 코드는 들어올 수 없다', async () => {
    relay = await startRelay({ port: 0, codeTtlMs: 50 });
    const host = await client(relay.port);
    host.send({ t: 'host' });
    const room = await host.next((m) => m.t === 'room');
    const cam = await client(relay.port);
    cam.send({ t: 'join', code: room.code === '000000' ? '000001' : '000000' });
    expect(await cam.next()).toEqual({ t: 'error', reason: 'bad_code' });
    await new Promise((r) => setTimeout(r, 80));
    cam.send({ t: 'join', code: room.code });
    expect(await cam.next()).toEqual({ t: 'error', reason: 'code_expired' });
    // 새 코드를 받으면 다시 들어올 수 있다
    host.send({ t: 'renew' });
    const room2 = await host.next((m) => m.t === 'room');
    expect(room2.roomId).toBe(room.roomId);
    cam.send({ t: 'join', code: room2.code });
    expect((await cam.next()).t).toBe('joined');
  });

  it('끊긴 카메라는 토큰으로 다시 붙고, 감독관이 끝내면 방이 닫힌다', async () => {
    relay = await startRelay({ port: 0 });
    const host = await client(relay.port);
    host.send({ t: 'host' });
    const room = await host.next((m) => m.t === 'room');
    const cam = await client(relay.port);
    cam.send({ t: 'join', code: room.code });
    const j = await cam.next((m) => m.t === 'joined');
    cam.ws.close();
    expect(await host.next((m) => m.t === 'peer' && !m.on)).toMatchObject({ cameraId: 'cam-1' });

    const cam2 = await client(relay.port);
    cam2.send({ t: 'rejoin', roomId: j.roomId, cameraId: j.cameraId, token: 'wrong' });
    expect(await cam2.next()).toEqual({ t: 'error', reason: 'no_room' });
    cam2.send({ t: 'rejoin', roomId: j.roomId, cameraId: j.cameraId, token: j.token });
    expect((await cam2.next()).t).toBe('joined');
    expect(await host.next((m) => m.t === 'peer' && m.on)).toMatchObject({ cameraId: 'cam-1' });

    host.send({ t: 'close' });
    expect(await cam2.next((m) => m.t === 'closed')).toMatchObject({ reason: 'ended' });
    await new Promise((r) => setTimeout(r, 30));
    expect(relay.stats().rooms).toBe(0);
  });

  it('허용하지 않은 주소에서 연 페이지는 연결을 거부한다', async () => {
    expect(originAllowed('https://ddonggeul794.github.io', ['https://ddonggeul794.github.io'])).toBe(true);
    expect(originAllowed('https://192.168.0.12:5173', [])).toBe(true);
    expect(originAllowed('https://localhost:5173', [])).toBe(true);
    expect(originAllowed('https://evil.example.com', ['https://ddonggeul794.github.io'])).toBe(false);
    expect(originAllowed(undefined, [])).toBe(false);
    relay = await startRelay({ port: 0 });
    await expect(client(relay.port, 'https://evil.example.com')).rejects.toThrow();
  });
});
