import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { Ecc, Mode, QrCode, QrSegment } from '../src/client/vendor/qrcodegen/qrcodegen.ts';

/** Count dark modules; also proves `getModule` is total over the grid. */
function darkModules(qr: QrCode): number {
  let n = 0;
  for (let y = 0; y < qr.getModuleCount(); y += 1) for (let x = 0; x < qr.getModuleCount(); x += 1) if (qr.getModule(x, y)) n += 1;
  return n;
}

/** The 15 format-information bits (bit 0 = LSB) from their first copy around the top-left finder. */
function formatInfo(qr: QrCode): number {
  const at = (x: number, y: number): number => (qr.getModule(x, y) ? 1 : 0);
  let bits = 0;
  for (let i = 0; i <= 5; i++) bits |= at(8, i) << i;
  bits |= at(8, 7) << 6;
  bits |= at(8, 8) << 7;
  bits |= at(7, 8) << 8;
  for (let i = 9; i < 15; i++) bits |= at(14 - i, 8) << i;
  return bits;
}

describe('vendored qrcodegen (Nayuki, MIT): the matrix the WeChat bind dialog draws', () => {
  test('an alphanumeric payload is a version-1 symbol (21×21) with the three finder patterns and a dark module', () => {
    const qr = QrCode.encodeText('HELLO WORLD', Ecc.MEDIUM);
    assert.equal(qr.version, 1);
    assert.equal(qr.getModuleCount(), 21);
    assert.equal(qr.size, 21);
    assert.ok(qr.mask >= 0 && qr.mask <= 7);
    assert.ok(qr.errorCorrectionLevel.ordinal >= Ecc.MEDIUM.ordinal, 'never lower than requested (boosted when it fits)');
    assert.equal(QrCode.encodeText('HELLO WORLD', Ecc.HIGH).errorCorrectionLevel.ordinal, Ecc.HIGH.ordinal);
    // Finder patterns: 7×7 at three corners, centred at (3,3), (size-4,3), (3,size-4), with a light separator.
    for (const [cx, cy] of [[3, 3], [17, 3], [3, 17]] as const) {
      assert.equal(qr.getModule(cx, cy), true, `centre (${cx},${cy}) is dark`);
      assert.equal(qr.getModule(cx - 3, cy - 3), true);
      assert.equal(qr.getModule(cx + 3, cy + 3), true);
      assert.equal(qr.getModule(cx - 2, cy - 2), false, 'the light ring (Chebyshev distance 2)');
      assert.equal(qr.getModule(cx - 1, cy), true, 'the inner dark 3×3');
    }
    assert.equal(qr.getModule(7, 0), false, 'separator row above the top-left finder');
    assert.equal(qr.getModule(0, 7), false);
    // Timing patterns along row / column 6 alternate, dark on even coordinates.
    for (let i = 8; i < 13; i += 1) {
      assert.equal(qr.getModule(i, 6), i % 2 === 0);
      assert.equal(qr.getModule(6, i), i % 2 === 0);
    }
    assert.equal(qr.getModule(8, 21 - 8), true, 'the always-dark module at (8, size-8)');
    // The same input always yields the same symbol (deterministic automatic mask).
    assert.deepEqual(
      Array.from({ length: 21 }, (_, y) => Array.from({ length: 21 }, (_, x) => qr.getModule(x, y))),
      Array.from({ length: 21 }, (_, y) => Array.from({ length: 21 }, (_, x) => QrCode.encodeText('HELLO WORLD', Ecc.MEDIUM).getModule(x, y))),
    );
  });

  test('out-of-bounds reads are light; a longer payload picks a larger version; ECC is boosted only when free', () => {
    const small = QrCode.encodeText('HELLO', Ecc.LOW);
    assert.equal(small.getModule(-1, 0), false);
    assert.equal(small.getModule(0, -1), false);
    assert.equal(small.getModule(21, 21), false);
    const url = QrCode.encodeText('https://ilinkai.weixin.qq.com/ilink/bot/bind?ticket=0123456789abcdef0123456789abcdef&x=1', Ecc.MEDIUM);
    assert.ok(url.version > 1, `a URL needs a bigger symbol (got version ${url.version})`);
    assert.equal(url.getModuleCount(), url.version * 4 + 17);
    assert.equal(url.getModuleCount() % 4, 1, 'sizes are 4n+1');
    assert.ok(darkModules(url) > url.getModuleCount() * url.getModuleCount() * 0.35, 'roughly half the modules are dark');
    assert.ok(QrCode.encodeText('HELLO WORLD', Ecc.LOW).errorCorrectionLevel.ordinal >= Ecc.LOW.ordinal);
  });

  test('too much data raises RangeError; the segment helpers and binary mode work', () => {
    assert.throws(() => QrCode.encodeText('x'.repeat(4000), Ecc.LOW), RangeError);
    assert.throws(() => QrCode.encodeText('x'.repeat(4000), Ecc.LOW), /Data too long/);
    assert.throws(() => QrCode.encodeSegments([], Ecc.LOW, 0, 41), RangeError);
    assert.equal(QrSegment.isNumeric('123'), true);
    assert.equal(QrSegment.isAlphanumeric('AB CD'), true);
    assert.equal(QrSegment.isAlphanumeric('ab'), false);
    const bytes = QrCode.encodeBinary([0, 1, 2, 255], Ecc.HIGH);
    assert.equal(bytes.getModuleCount(), 21);
    assert.equal(QrSegment.makeNumeric('123').mode, Mode.NUMERIC);
    assert.equal(QrSegment.makeEci(26).numChars, 0);
    assert.deepEqual(QrSegment.makeSegments(''), []);
  });

  test('the format information matches the QR standard BCH table (ECC level × mask 0), so the layout port is faithful', () => {
    // ISO/IEC 18004 format strings for mask pattern 0: L / M / Q / H.
    const expected: Array<[Ecc, number]> = [
      [Ecc.LOW, 0b111011111000100],
      [Ecc.MEDIUM, 0b101010000010010],
      [Ecc.QUARTILE, 0b011010101011111],
      [Ecc.HIGH, 0b001011010001001],
    ];
    for (const [ecl, bits] of expected) {
      const qr = QrCode.encodeSegments(QrSegment.makeSegments('HELLO WORLD'), ecl, 1, 40, 0, false);
      assert.equal(qr.mask, 0);
      assert.equal(qr.errorCorrectionLevel.ordinal, ecl.ordinal, 'boostEcl=false keeps the requested level');
      assert.equal(formatInfo(qr), bits, `${ecl.ordinal}/mask 0`);
    }
    // The second copy (mirror image) carries the same 15 bits.
    const qr = QrCode.encodeSegments(QrSegment.makeSegments('HELLO WORLD'), Ecc.MEDIUM, 1, 40, 0, false);
    const n = qr.getModuleCount();
    let second = 0;
    for (let i = 0; i < 8; i++) second |= (qr.getModule(n - 1 - i, 8) ? 1 : 0) << i;
    for (let i = 8; i < 15; i++) second |= (qr.getModule(8, n - 15 + i) ? 1 : 0) << i;
    assert.equal(second, 0b101010000010010);
    assert.equal(formatInfo(QrCode.encodeSegments(QrSegment.makeSegments('HELLO WORLD'), Ecc.MEDIUM, 1, 40, 7, false)), 0b100101010100000, 'M / mask 7 (ISO table)');
  });
});
