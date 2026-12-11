// node_modules의 @mediapipe/tasks-vision wasm을 public/models/wasm 으로 복사한다.
// 패키지 버전을 바꾸면 이 스크립트를 다시 돌리고 public/models/VERSION.json 을 갱신한다.
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkgDir = join(root, 'node_modules', '@mediapipe', 'tasks-vision');
const version = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8')).version;
const outDir = join(root, 'public', 'models', 'wasm');
mkdirSync(outDir, { recursive: true });
// 기본 FilesetResolver.forVisionTasks()가 쓰는 비모듈 버전만 복사한다.
for (const f of ['vision_wasm_internal.js', 'vision_wasm_internal.wasm']) {
  copyFileSync(join(pkgDir, 'wasm', f), join(outDir, f));
}
console.log(`@mediapipe/tasks-vision ${version} wasm 복사 완료 → public/models/wasm`);
