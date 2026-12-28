import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { clampOffset, resizeAnchored } from '../src/client/ui/dialogGeometry.ts';

describe('dialog geometry (draggable / resizable dialog, S8-3 feedback 2026-12-29)', () => {
  const viewport = { w: 1200, h: 800 };
  // A 920-wide box centred in the viewport.
  const centred = { left: 140, top: 60, width: 920, height: 680 };

  test('clampOffset keeps at least 80px of the box inside the left/right edges and the header inside the top/bottom', () => {
    assert.deepEqual(clampOffset(0, 0, centred, viewport), { dx: 0, dy: 0 });
    // Shove it far right: the box's left edge may come no closer than 80px to the right border.
    assert.equal(clampOffset(5000, 0, centred, viewport).dx, 1200 - 80 - 140);
    // Far left: 80px of the box must stay visible.
    assert.equal(clampOffset(-5000, 0, centred, viewport).dx, 80 - 920 - 140);
    // Far up: the header may touch the top edge but not leave it.
    assert.equal(clampOffset(0, -5000, centred, viewport).dy, -60);
    // Far down: the header stays at least 80px above the bottom.
    assert.equal(clampOffset(0, 5000, centred, viewport).dy, 800 - 80 - 60);
  });

  test('clampOffset on a box wider than the viewport still keeps 80px of it inside the edge it is dragged to', () => {
    const wide = { left: -300, top: 10, width: 1800, height: 400 };
    assert.equal(clampOffset(2000, 0, wide, viewport).dx, 1200 - 80 + 300, 'dragged right: 80px stay visible at the right edge');
    assert.equal(clampOffset(-2000, 0, wide, viewport).dx, 80 - 1800 + 300, 'dragged left: 80px stay visible at the left edge');
  });

  test('resizeAnchored grows from the bottom-right: the size is clamped and the translate absorbs half the change', () => {
    const start = { dx: 0, dy: 0, w: 600, h: 400 };
    const grown = resizeAnchored(start, { x: 200, y: 100 }, { w: 360, h: 220 }, { w: 1184, h: 784 });
    assert.deepEqual(grown, { dx: 100, dy: 50, w: 800, h: 500 }, 'top-left stays put for a centred box');
    // Clamped to the minimum / maximum.
    assert.deepEqual(resizeAnchored(start, { x: -5000, y: -5000 }, { w: 360, h: 220 }, { w: 1184, h: 784 }), { dx: -120, dy: -90, w: 360, h: 220 });
    assert.deepEqual(resizeAnchored(start, { x: 5000, y: 5000 }, { w: 360, h: 220 }, { w: 1184, h: 784 }), { dx: 292, dy: 192, w: 1184, h: 784 });
    // A smaller maximum than the minimum never produces an inverted size.
    assert.equal(resizeAnchored(start, { x: 500, y: 500 }, { w: 360, h: 220 }, { w: 100, h: 100 }).w, 360);
  });
});
