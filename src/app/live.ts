// 다른 기기 카메라의 실시간 영상 (SPEC 5.2 "실시간 영상"). 감독관이 [실시간 영상]을 누를 때만 연결하고 닫으면 끊는다.
// 카메라 기기와 감독관 화면이 WebRTC로 직접 연결한다: 영상은 두 기기 사이에서만 암호화되어 오가고, 중계 서버에는 연결 정보(SDP)만 간다.
// 관절 표시용 좌표도 같은 직접 연결(데이터 채널)로만 보낸다 (열람 중일 때만, 중계 서버 거치지 않음).
// 어느 쪽에서도 영상을 녹화하거나 저장하지 않는다. 직접 연결이 안 되는 망(일부 LTE 등)에서는 영상 중계(TURN)를 쓰지 않으므로 실패로 알린다.

import { config } from '../engine/config';
import type { PoseFrame } from '../engine/types';

/** 데이터 채널로 보내는 관절 좌표 한 프레임: 사람마다 [관절 번호, x, y, 보임] 목록, 분석 중인 사람 순번 */
export type PoseMsg = { p: [number, number, number, number][][]; tr: number[] };

const r3 = (v: number) => Math.round(v * 1000) / 1000;
export function encodePoses(f: PoseFrame, tracked: number[]): PoseMsg {
  return { p: f.poses.map((ps) => Object.entries(ps.landmarks).map(([i, q]) => [Number(i), r3(q.x), r3(q.y), r3(q.visibility)])), tr: tracked };
}
export function decodePoses(m: PoseMsg): { frame: PoseFrame; tracked: number[] } {
  return {
    frame: { t: 0, poses: m.p.map((ps) => ({ landmarks: Object.fromEntries(ps.map(([i, x, y, v]) => [i, { x, y, z: 0, visibility: v }])) })) },
    tracked: m.tr,
  };
}

/** 관절 좌표를 내주는 쪽 (카메라 기기의 CameraNode) */
export type PoseSource = { onFrame: (fn: (f: PoseFrame, seatFrames: { poseIndex: number }[]) => void) => () => void };

type Ice = { iceServers: RTCIceServer[]; maxKbps: number; connectTimeoutSec: number };

/** ICE 후보를 다 모을 때까지(또는 ms) 기다린다. 후보를 하나씩 주고받지 않고 SDP에 다 담아 한 번에 보낸다 */
function gathered(pc: RTCPeerConnection, ms = 3000): Promise<void> {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      pc.removeEventListener('icegatheringstatechange', check);
      clearTimeout(timer);
      resolve();
    };
    const check = () => pc.iceGatheringState === 'complete' && done();
    pc.addEventListener('icegatheringstatechange', check);
    const timer = setTimeout(done, ms);
  });
}

/** 카메라 기기 쪽: 감독관 화면이 열면 카메라 영상 트랙을 보낸다 */
export class LiveSender {
  private pcs = new Map<string, RTCPeerConnection>();
  private offs = new Map<string, () => void>();
  constructor(
    private send: (r: { type: 'rtc'; sid: string; sdp: string } | { type: 'live_error'; sid: string; reason: string }) => void,
    private onChange: (watching: number) => void,
    private ice: Ice = config.live,
  ) {}

  get watching(): number { return this.pcs.size; }

  async start(sid: string, stream: MediaStream | null, poses?: PoseSource | null): Promise<void> {
    this.stop(sid);
    const track = stream?.getVideoTracks()[0];
    if (!track) return this.send({ type: 'live_error', sid, reason: '카메라가 열려 있지 않습니다.' });
    try {
      const pc = new RTCPeerConnection({ iceServers: this.ice.iceServers });
      this.pcs.set(sid, pc);
      this.onChange(this.pcs.size);
      const sender = pc.addTrack(track, stream!);
      // 관절 표시용 좌표: 늦은 것은 버린다 (순서·재전송 없음)
      if (poses) {
        const dc = pc.createDataChannel('pose', { ordered: false, maxRetransmits: 0 });
        this.offs.set(sid, poses.onFrame((f, sfs) => {
          if (dc.readyState === 'open') dc.send(JSON.stringify(encodePoses(f, sfs.filter((s) => s.poseIndex >= 0).map((s) => s.poseIndex))));
        }));
      }
      pc.addEventListener('connectionstatechange', () => {
        if (pc.connectionState === 'failed' || pc.connectionState === 'closed') this.stop(sid);
      });
      await pc.setLocalDescription(await pc.createOffer());
      // 분석에 쓰는 카메라를 그대로 나눠 보내므로 화질만 낮춘다 (분석 해상도·속도는 그대로)
      const params = sender.getParameters();
      params.encodings = [{ ...(params.encodings?.[0] ?? {}), maxBitrate: this.ice.maxKbps * 1000 }];
      await sender.setParameters(params).catch(() => undefined);
      await gathered(pc);
      if (this.pcs.get(sid) === pc) this.send({ type: 'rtc', sid, sdp: pc.localDescription!.sdp });
    } catch (e) {
      this.stop(sid);
      this.send({ type: 'live_error', sid, reason: `영상 연결을 만들지 못했습니다: ${String(e)}` });
    }
  }

  async answer(sid: string, sdp: string): Promise<void> {
    const pc = this.pcs.get(sid);
    if (!pc) return;
    try {
      await pc.setRemoteDescription({ type: 'answer', sdp });
    } catch (e) {
      this.stop(sid);
      this.send({ type: 'live_error', sid, reason: `영상 연결 실패: ${String(e)}` });
    }
  }

  stop(sid: string): void {
    const pc = this.pcs.get(sid);
    if (!pc) return;
    this.pcs.delete(sid);
    this.offs.get(sid)?.();
    this.offs.delete(sid);
    pc.close();
    this.onChange(this.pcs.size);
  }

  stopAll(): void {
    for (const sid of [...this.pcs.keys()]) this.stop(sid);
  }
}

export type LiveState = {
  phase: 'connecting' | 'live' | 'error';
  stream: MediaStream | null;
  error: string | null;
  /** 마지막으로 받은 관절 좌표 (관절 표시용) */
  getPoses?: () => { frame: PoseFrame; tracked: number[]; at: number } | null;
};

let sidN = 0;

/** 감독관 화면 쪽: 다른 기기 카메라 하나의 영상을 연다 */
export class LiveReceiver {
  readonly sid = `${Date.now().toString(36)}-${++sidN}`;
  private pc: RTCPeerConnection | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  /** 카메라 기기에서 온 마지막 관절 좌표 (관절 표시용, 저장 안 함) */
  poses: { frame: PoseFrame; tracked: number[]; at: number } | null = null;
  state: LiveState = { phase: 'connecting', stream: null, error: null, getPoses: () => this.poses };

  constructor(
    private command: (c: { cmd: 'live'; sid: string; on: boolean } | { cmd: 'rtc'; sid: string; sdp: string }) => boolean,
    private onState: (s: LiveState) => void,
    private ice: Ice = config.live,
  ) {}

  private set(s: Partial<LiveState>): void {
    if (this.closed) return;
    this.state = { ...this.state, ...s };
    this.onState(this.state);
  }

  private fail(reason: string): void {
    this.pc?.close();
    this.pc = null;
    this.set({ phase: 'error', stream: null, error: reason });
  }

  open(): void {
    if (!this.command({ cmd: 'live', sid: this.sid, on: true })) return this.fail('카메라 기기와 연결이 끊겨 있습니다.');
    this.timer = setTimeout(() => {
      if (this.state.phase === 'connecting') {
        this.fail('직접 연결이 되지 않았습니다. 두 기기를 같은 와이파이(또는 한 기기의 핫스팟)에 연결해 보세요.');
        this.command({ cmd: 'live', sid: this.sid, on: false });
      }
    }, this.ice.connectTimeoutSec * 1000);
  }

  /** 카메라 기기의 연결 제안(offer)을 받으면 부른다 */
  async onOffer(sdp: string): Promise<void> {
    if (this.closed) return;
    try {
      const pc = new RTCPeerConnection({ iceServers: this.ice.iceServers });
      this.pc = pc;
      pc.addEventListener('datachannel', (e) => {
        e.channel.onmessage = (m) => {
          try { this.poses = { ...decodePoses(JSON.parse(String(m.data)) as PoseMsg), at: performance.now() }; } catch { /* 깨진 메시지는 버림 */ }
        };
      });
      pc.addEventListener('track', (e) => this.set({ phase: 'live', stream: e.streams[0] ?? new MediaStream([e.track]), error: null }));
      pc.addEventListener('connectionstatechange', () => {
        if (pc.connectionState === 'failed') this.fail('영상 연결이 끊겼습니다.');
      });
      await pc.setRemoteDescription({ type: 'offer', sdp });
      await pc.setLocalDescription(await pc.createAnswer());
      await gathered(pc);
      if (!this.closed) this.command({ cmd: 'rtc', sid: this.sid, sdp: pc.localDescription!.sdp });
    } catch (e) {
      this.fail(`영상 연결 실패: ${String(e)}`);
    }
  }

  onError(reason: string): void {
    this.fail(reason);
  }

  close(): void {
    if (this.timer) clearTimeout(this.timer);
    this.command({ cmd: 'live', sid: this.sid, on: false });
    this.closed = true;
    this.pc?.close();
    this.pc = null;
  }
}
