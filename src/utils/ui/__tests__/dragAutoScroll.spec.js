import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDragAutoScroller } from '../scroll.js';

function fakeContainer({ top = 0, bottom = 600, scrollTop = 300 } = {}) {
  let value = scrollTop;
  return {
    get scrollTop() {
      return value;
    },
    set scrollTop(next) {
      value = Math.max(0, Math.min(next, 1000));
    },
    getBoundingClientRect: () => ({
      top,
      bottom,
      height: bottom - top,
      left: 0,
      right: 800,
    }),
  };
}

describe('createDragAutoScroller', () => {
  let frames;

  beforeEach(() => {
    frames = new Map();
    let id = 0;
    vi.stubGlobal('requestAnimationFrame', (cb) => {
      const key = ++id;
      frames.set(key, cb);
      return key;
    });
    vi.stubGlobal('cancelAnimationFrame', (key) => frames.delete(key));
    vi.spyOn(window, 'matchMedia').mockImplementation(() => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function flush(count = 1) {
    for (let i = 0; i < count; i++) {
      const [key, cb] = frames.entries().next().value || [];
      if (!cb) break;
      frames.delete(key);
      cb(performance.now());
    }
  }

  it('scrolls the drag scroll container, not the window, while the pointer is held at an edge', () => {
    const container = fakeContainer();
    const scroller = createDragAutoScroller(container, { zone: 40, speed: 10 });

    scroller.update(20); // 20px from the top of the container
    flush(3);

    expect(container.scrollTop).toBe(270);
    expect(frames.size).toBe(1); // still running while pointer stays at the edge
  });

  it('scrolls down near the bottom edge and stops when the pointer leaves the zone', () => {
    const container = fakeContainer();
    const scroller = createDragAutoScroller(container, { zone: 40, speed: 10 });

    scroller.update(590);
    flush(2);
    expect(container.scrollTop).toBe(320);

    scroller.update(300);
    flush(3);
    expect(container.scrollTop).toBe(320);
    expect(frames.size).toBe(0);
  });

  it('stops on stop() and does not scroll afterwards', () => {
    const container = fakeContainer();
    const scroller = createDragAutoScroller(container, { zone: 40, speed: 10 });

    scroller.update(20);
    flush(1);
    scroller.stop();
    flush(5);

    expect(container.scrollTop).toBe(290);
    expect(frames.size).toBe(0);
  });

  it('does not run a continuous scroll loop under reduced motion', () => {
    window.matchMedia.mockImplementation(() => ({ matches: true }));
    const container = fakeContainer();
    const scroller = createDragAutoScroller(container, { zone: 40, speed: 10 });

    scroller.update(20);
    flush(5);

    expect(container.scrollTop).toBe(290);
    expect(frames.size).toBe(0);
  });

  it("yields to a manual scroll instead of fighting the pointer", () => {
    const container = fakeContainer();
    const scroller = createDragAutoScroller(container, { zone: 40, speed: 10 });

    scroller.update(20);
    flush(1);
    container.scrollTop = 100; // user wheel while dragging
    flush(3);

    expect(container.scrollTop).toBe(100);
    expect(frames.size).toBe(0);
  });

  it('stops at a scroll boundary instead of scheduling endless frames', () => {
    const container = fakeContainer({ scrollTop: 0 });
    const scroller = createDragAutoScroller(container, { zone: 40, speed: 10 });

    scroller.update(20);
    flush(4);

    expect(container.scrollTop).toBe(0);
    expect(frames.size).toBe(0);
  });
});
