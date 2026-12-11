import { describe, expect, it } from 'vitest';
import { FpsCounter } from './fps';

describe('FpsCounter', () => {
  it('33ms 간격이면 약 30fps', () => {
    const c = new FpsCounter();
    for (let i = 0; i < 40; i++) c.tick(i * 33.33);
    expect(c.fps()).toBeCloseTo(30, 0);
  });

  it('창 밖의 오래된 프레임은 버린다', () => {
    const c = new FpsCounter(1000);
    for (let i = 0; i < 10; i++) c.tick(i * 10); // 처음엔 빠르게
    for (let i = 1; i <= 20; i++) c.tick(5000 + i * 100); // 나중엔 10fps
    expect(c.fps()).toBeCloseTo(10, 0);
  });

  it('프레임이 부족하면 0', () => {
    const c = new FpsCounter();
    expect(c.fps()).toBe(0);
    c.tick(0);
    expect(c.fps()).toBe(0);
  });
});
