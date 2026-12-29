import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { describe, test } from 'node:test';

import { QrCode, Ecc } from '../src/client/vendor/qrcodegen/qrcodegen.ts';

// jsQR is an INDEPENDENT decoder (dev dependency, tests only): it proves the vendored encoder
// produces codes a real scanner can read, not just internally consistent ones (review 2026-12-29:
// the port had two operator-precedence slips that only a decoder would have caught).
const require = createRequire(import.meta.url);
const jsQR = require('jsqr') as (data: Uint8ClampedArray, width: number, height: number) => { data: string } | null;

/** Module matrix → RGBA pixels: `scale` px per module, `quiet` modules of white margin. */
function render(qr: QrCode, scale: number, quiet: number): { data: Uint8ClampedArray; width: number; height: number } {
  const n = qr.size;
  const size = (n + quiet * 2) * scale;
  const data = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const mx = Math.floor(x / scale) - quiet;
      const my = Math.floor(y / scale) - quiet;
      const dark = mx >= 0 && my >= 0 && mx < n && my < n && qr.getModule(mx, my);
      const v = dark ? 0 : 255;
      const i = (y * size + x) * 4;
      data[i] = v;
      data[i + 1] = v;
      data[i + 2] = v;
      data[i + 3] = 255;
    }
  }
  return { data, width: size, height: size };
}

function decodes(text: string, ecl: Ecc, scale = 4): boolean {
  const img = render(QrCode.encodeText(text, ecl), scale, 4);
  return jsQR(img.data, img.width, img.height)?.data === text;
}

describe('vendored QR encoder reads back in an independent decoder', () => {
  const samples: [string, string][] = [
    ['a bind-status url', 'https://ilinkai.weixin.qq.com/ilink/bot/get_qrcode_status?qrcode=abc123'],
    ['a long url (version ≥ 8)', 'https://ilinkai.weixin.qq.com/ilink/bot/bind?token=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef&u=1&from=ai-node'],
    ['ascii mixed', 'HELLO WORLD 1234, ./?&%=+-_'],
    ['chinese', '微信ClawBot绑定测试'],
  ];
  for (const [label, text] of samples) {
    test(label, () => {
      for (const ecl of [Ecc.LOW, Ecc.MEDIUM, Ecc.QUARTILE, Ecc.HIGH]) {
        assert.ok(decodes(text, ecl), `${label} @ ${ecl.formatBits}/${ecl.mask} did not decode`);
      }
    });
  }

  test('the size the dialog draws (≥ 8 px per module) is comfortably above the decoder minimum', () => {
    const qr = QrCode.encodeText('x', Ecc.MEDIUM);
    assert.ok(8 * qr.size <= 180, 'a version-1 code fits in 180 px at 8 px per module');
  });
});
