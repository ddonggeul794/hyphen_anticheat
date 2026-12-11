// 카메라 선택과 해상도. 영상은 <video>로 보여주기만 하고 저장하지 않는다.

export type CameraChoice = string; // 'facing:user' | 'facing:environment' | 'device:<deviceId>'

export const RESOLUTIONS = [
  { label: '640 × 480', width: 640, height: 480 },
  { label: '1280 × 720', width: 1280, height: 720 },
  { label: '1920 × 1080', width: 1920, height: 1080 },
] as const;

export function videoConstraints(choice: CameraChoice, width: number, height: number): MediaTrackConstraints {
  const size = { width: { ideal: width }, height: { ideal: height } };
  if (choice.startsWith('device:')) return { ...size, deviceId: { exact: choice.slice('device:'.length) } };
  return { ...size, facingMode: choice === 'facing:environment' ? 'environment' : 'user' };
}

export async function openCamera(choice: CameraChoice, width: number, height: number): Promise<MediaStream> {
  return navigator.mediaDevices.getUserMedia({ audio: false, video: videoConstraints(choice, width, height) });
}

export function stopStream(stream: MediaStream | null): void {
  stream?.getTracks().forEach((t) => t.stop());
}

/** 카메라 목록. 권한을 받은 뒤에 불러야 이름이 보인다. */
export async function listCameras(): Promise<MediaDeviceInfo[]> {
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices.filter((d) => d.kind === 'videoinput');
}
