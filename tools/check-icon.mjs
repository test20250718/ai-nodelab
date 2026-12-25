import { readFileSync } from 'node:fs';
const s = readFileSync(process.argv[2], 'utf8');
const header = /^<svg[^>]*width="36"[^>]*height="36"[^>]*viewBox="0 0 36 36"/.test(s);
const clean = !/<style|<script|<text|<image|foreignObject|\son[a-z]+="/.test(s);
const local = !/(href|xlink:href)="(https?:|data:|file:)/.test(s);
console.log(`icon: 36x36 header=${header} no style/script/text/image/handlers=${clean} no external refs=${local} bytes=${Buffer.byteLength(s)} (limit 262144)`);
process.exit(header && clean && local ? 0 : 1);
