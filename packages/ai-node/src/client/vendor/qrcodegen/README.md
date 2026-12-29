# qrcodegen (vendored)

QR Code matrix generator used by the WeChat bind dialog (S9-1, `src/client/panels/WechatDialog.tsx`).
The Client must not import host packages and the built `client.js` has no runtime dependencies, so
the generator is vendored and inlined by esbuild.

- **Upstream**: Project Nayuki, QR Code generator library — <https://github.com/nayuki/QR-Code-generator>
  (`typescript-javascript/qrcodegen.ts`, master, fetched 2026-12-29). Home page:
  <https://www.nayuki.io/page/qr-code-generator-library>.
- **License**: MIT (`LICENSE` here; the header of `qrcodegen.ts` keeps the original notice).
- **Why vendored, not `pnpm add`**: the card's package name `nayuki-qrcode-generator` does not exist on
  npm (only third-party republishes exist); the official upstream is a single source file.
- **Local modifications** (listed in the file header): namespace → top-level exports, constructor
  parameter properties → explicit fields (both are syntax Node's type stripping rejects, AGENTS.md
  rule 10), non-null assertions for `noUncheckedIndexedAccess`, added `getModuleCount()`.
  No algorithmic change; `test/wechat-qrcode.test.ts` pins the structural invariants.

To update: fetch the upstream file, re-apply the same mechanical changes, keep the license header.
