import { useEffect, useState } from 'react';
import { config } from '../engine/config';

// 단계 0 점검용: HTTPS(보안 컨텍스트), 카메라 API 사용 가능 여부, 모델·wasm 파일 제공 여부를 보여준다.
// 카메라를 실제로 열지는 않는다.

type Status = 'checking' | 'ok' | 'fail';

const base = import.meta.env.BASE_URL;
const assets = [
  `models/${config.model.pose}`,
  `models/${config.model.wasmDir}/vision_wasm_internal.js`,
  `models/${config.model.wasmDir}/vision_wasm_internal.wasm`,
];

async function exists(path: string): Promise<boolean> {
  try {
    const res = await fetch(base + path, { method: 'HEAD' });
    return res.ok;
  } catch {
    return false;
  }
}

export function EnvCheck() {
  const [assetStatus, setAssetStatus] = useState<Record<string, Status>>(
    Object.fromEntries(assets.map((a) => [a, 'checking'])),
  );

  useEffect(() => {
    for (const a of assets) {
      void exists(a).then((ok) => setAssetStatus((s) => ({ ...s, [a]: ok ? 'ok' : 'fail' })));
    }
  }, []);

  const secure = window.isSecureContext;
  const camera = typeof navigator.mediaDevices?.getUserMedia === 'function';
  const mark = (s: Status | boolean) => (s === true || s === 'ok' ? '✅' : s === 'checking' ? '…' : '❌');

  return (
    <ul style={{ lineHeight: 1.8, paddingLeft: '1.2em' }}>
      <li>
        {mark(secure)} HTTPS 보안 연결 {secure ? '' : '(휴대폰에서 카메라를 쓰려면 https:// 주소로 접속해야 합니다)'}
      </li>
      <li>{mark(camera)} 카메라 API 사용 가능</li>
      {assets.map((a) => (
        <li key={a}>
          {mark(assetStatus[a] ?? 'checking')} <code>{a}</code>
        </li>
      ))}
    </ul>
  );
}
