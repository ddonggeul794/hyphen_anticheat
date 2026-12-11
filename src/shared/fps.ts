// 최근 windowMs 동안 처리한 프레임 수로 초당 처리 프레임 수(FPS)를 계산한다.
export class FpsCounter {
  private times: number[] = [];
  constructor(private windowMs = 1000) {}

  /** 프레임 하나를 처리한 시각(ms)을 기록한다. */
  tick(now: number): void {
    this.times.push(now);
    const from = now - this.windowMs;
    while (this.times.length > 0 && this.times[0]! < from) this.times.shift();
  }

  /** 기록된 구간 기준 FPS. 프레임이 2개 미만이면 0. */
  fps(): number {
    const n = this.times.length;
    if (n < 2) return 0;
    const span = this.times[n - 1]! - this.times[0]!;
    return span > 0 ? ((n - 1) * 1000) / span : 0;
  }
}
