import { useInstall } from '../install';

/** 홈 화면에 아이콘으로 설치하는 안내. 이미 앱으로 열었으면 보이지 않는다 */
export function InstallCard() {
  const ins = useInstall();
  if (ins.installed) return null;
  return (
    <div className="panel stack" style={{ marginTop: 12 }}>
      <strong>앱으로 설치</strong>
      {ins.canPrompt ? (
        <>
          <p className="muted" style={{ margin: 0 }}>홈 화면에 아이콘이 생기고, 주소창 없이 앱처럼 열립니다.</p>
          <button onClick={() => void ins.prompt()}>홈 화면에 설치</button>
        </>
      ) : ins.ios ? (
        <p className="muted" style={{ margin: 0 }}>사파리 아래쪽 [공유] 버튼 → [홈 화면에 추가]를 누르면 아이콘이 생기고 앱처럼 열립니다.</p>
      ) : (
        <p className="muted" style={{ margin: 0 }}>브라우저 메뉴(⋮)의 [앱 설치] 또는 [홈 화면에 추가]로 아이콘을 만들 수 있습니다. 크롬·엣지·삼성 인터넷에서 됩니다.</p>
      )}
    </div>
  );
}
