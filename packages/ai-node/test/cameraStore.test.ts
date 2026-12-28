import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { forgetCamera, loadCamera, saveCamera } from '../src/client/canvas/cameraStore.ts';

describe('cameraStore (viewport remembered per graph, S8-3 feedback 2026-12-28)', () => {
  test('save → load returns a copy; unknown graphs have no camera; forget clears it', () => {
    assert.equal(loadCamera('g_none'), undefined);
    const cam = { pan: { x: 12.5, y: -40 }, zoom: 0.8 };
    saveCamera('g_cam', cam);
    const back = loadCamera('g_cam');
    assert.deepEqual(back, cam);
    assert.notEqual(back, cam, 'a copy: later mutation of one does not leak into the other');
    assert.notEqual(back?.pan, cam.pan);
    forgetCamera('g_cam');
    assert.equal(loadCamera('g_cam'), undefined);
  });

  test('a host without localStorage (or one that throws) only loses the cross-reload memory', () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, get(): never { throw new Error('SecurityError'); } });
    try {
      saveCamera('g_nostorage', { pan: { x: 1, y: 2 }, zoom: 1 });
      assert.deepEqual(loadCamera('g_nostorage'), { pan: { x: 1, y: 2 }, zoom: 1 }, 'the in-memory copy still serves');
    } finally {
      if (original === undefined) delete (globalThis as { localStorage?: unknown }).localStorage;
      else Object.defineProperty(globalThis, 'localStorage', original);
    }
  });

  test('unreadable storage content is ignored rather than crashing the view', () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    const fake = { getItem: (): string => '{not json', setItem: (): void => undefined };
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: fake });
    try {
      assert.equal(loadCamera('g_corrupt'), undefined);
      saveCamera('g_corrupt', { pan: { x: 0, y: 0 }, zoom: 1 });
      assert.deepEqual(loadCamera('g_corrupt'), { pan: { x: 0, y: 0 }, zoom: 1 });
    } finally {
      if (original === undefined) delete (globalThis as { localStorage?: unknown }).localStorage;
      else Object.defineProperty(globalThis, 'localStorage', original);
    }
  });
});
