/**
 * WechatDialog — the settings dialog of the WeChat ClawBot channel (S9-1, design: card 「设置弹窗」).
 *
 * A bare, wide `Modal` (`persistKey="wechat"`) with two faces:
 * - **unbound**: the bind QR (SVG drawn from `qrcode_img_content` by the vendored Nayuki generator,
 *   ≥ 180 px) + the three steps + the login status line + 「重新生成」; when the phone asks for
 *   digits (`need_verifycode`) a PIN field appears and the digits ride on the next poll.
 *   The dialog only ever makes ONE status poll at a time (`wechatLoginPoll`, Host caps it at 8 s);
 *   `wait` / `scaned` re-poll after a short pause, `expired` / `verify_code_blocked` swap in the
 *   refreshed QR the Host returns (or stop when `attemptsLeft` is 0), `confirmed` switches to the
 *   bound face. Nothing here reaches the network except through the Host Remote.
 * - **bound**: status row (polling / paused until / stopped / error code), last inbound time,
 *   pending notifications, 「发送测试消息」, and the destructive 「解绑」 behind the view's `useConfirm`.
 *
 * All visible text goes through `t` (`wechat.*`, zh + en); colours are `--dsw-alias-*` tokens only.
 */
import * as React from 'react';

import type { Translate } from '../locale.ts';
import { isWechatStatus, wechatApi, type RpcCall, type WechatLoginQr, type WechatStatus } from '../run/remote.ts';
import { AN_CSS, Button, Modal, Style, TextInput } from '../ui/index.ts';
import type { ConfirmApi } from '../view/useConfirm.tsx';
import { Ecc, QrCode as QrMatrix } from '../vendor/qrcodegen/qrcodegen.ts';

export interface WechatDialogProps {
  rpc?: RpcCall;
  /** The view's `useConfirm`: the destructive 「解绑」 confirmation renders as a sibling of this dialog. */
  confirm: ConfirmApi['confirm'];
  onClose(): void;
  /** Binding state changed (bound / unbound): the view refreshes its toolbar dot. */
  onStatusChange?(): void;
  t: Translate;
}

/** Statuses after which the dialog keeps polling on its own. */
const CONTINUING = new Set(['wait', 'scaned', 'scaned_but_redirect']);
const POLL_DELAY_MS = 1_500;
/** The QR box: ≥ 180 px per the card. */
export const QR_SIZE = 200;

interface LoginState {
  status: string;
  attemptsLeft: number | null;
  needVerifyCode: boolean;
  /** The previous digits were rejected (status came back as need_verifycode again). */
  verifyFailed: boolean;
}

interface Notice {
  text: string;
  tone: 'error' | 'ok';
}

export type WechatDialogPhase =
  | { kind: 'loading' }
  | { kind: 'unbound'; qr: WechatLoginQr | null; login: LoginState | null; submittedCode: string | null; busy: boolean; error: string | null }
  | { kind: 'bound'; status: WechatStatus; busy: boolean; notice: Notice | null }
  | { kind: 'error'; message: string };

/** Error codes the Host reports (`lastError`, `sendTest.error`, Remote failure codes) → locale text. */
const ERROR_KEYS = new Set(['-14', '-2', 'NOT_BOUND', 'NO_CONTEXT', 'NETWORK', 'HTTP', 'TIMEOUT', 'BAD_REPLY', 'ILINK', 'UNAVAILABLE', 'ALREADY_BOUND', 'BAD_REQUEST', 'TRANSPORT', 'WECHAT']);

export function describeWechatError(code: string | undefined, t: Translate, message?: string): string {
  if (code !== undefined && ERROR_KEYS.has(code)) return t(`wechat.error.${code}`);
  if (code !== undefined && message !== undefined && message !== '' && code !== 'UNKNOWN') return t('wechat.error.generic', { code: `${code}: ${message}` });
  return t('wechat.error.generic', { code: code ?? 'UNKNOWN' });
}

function loginText(login: LoginState, t: Translate): string {
  if (login.needVerifyCode) return t(login.verifyFailed ? 'wechat.status.verifyRetry' : 'wechat.status.needVerifyCode');
  switch (login.status) {
    case 'wait': return t('wechat.status.wait');
    case 'scaned':
    case 'scaned_but_redirect': return t('wechat.status.scaned');
    case 'expired':
    case 'verify_code_blocked': return t(login.attemptsLeft === 0 ? 'wechat.status.expiredFinal' : 'wechat.status.expired');
    case 'binded_redirect': return t('wechat.status.bindedRedirect');
    default: return t('wechat.status.unknown', { status: login.status });
  }
}

/** Which QR (and digits) the polling effect should poll right now; null = no polling. */
export function pollTarget(phase: WechatDialogPhase): { qrcode: string; verifyCode?: string } | null {
  if (phase.kind !== 'unbound' || phase.qr === null || phase.busy) return null;
  const login = phase.login;
  if (login === null) return { qrcode: phase.qr.qrcode };
  if (login.needVerifyCode) return phase.submittedCode !== null && phase.submittedCode !== '' ? { qrcode: phase.qr.qrcode, verifyCode: phase.submittedCode } : null;
  return CONTINUING.has(login.status) ? { qrcode: phase.qr.qrcode } : null;
}

/** The bind QR as an SVG matrix (dark modules `currentColor` on the token background); never touches the network. */
export function QrSvg({ content, size, label }: { content: string; size: number; label: string }): React.ReactElement {
  const qr = React.useMemo<{ count: number; dark: (x: number, y: number) => boolean } | null>(() => {
    try {
      const matrix = QrMatrix.encodeText(content, Ecc.MEDIUM);
      return { count: matrix.getModuleCount(), dark: (x, y) => matrix.getModule(x, y) };
    } catch {
      return null;
    }
  }, [content]);
  if (qr === null) {
    return <div className="an-wechat-qr-placeholder" data-ai-node-wechat-qr="broken">{label}</div>;
  }
  const cells: React.ReactElement[] = [];
  for (let y = 0; y < qr.count; y += 1) {
    for (let x = 0; x < qr.count; x += 1) {
      if (qr.dark(x, y)) cells.push(<rect key={`${x},${y}`} x={x} y={y} width={1} height={1} />);
    }
  }
  return (
    <svg className="an-wechat-qr" data-ai-node-wechat-qr={qr.count} width={size} height={size} viewBox={`0 0 ${qr.count} ${qr.count}`} shapeRendering="crispEdges" role="img" aria-label={label} fill="currentColor">
      {cells}
    </svg>
  );
}

export function WechatDialog({ rpc, confirm, onClose, onStatusChange, t }: WechatDialogProps): React.ReactElement {
  const titleId = React.useId();
  const [phase, setPhase] = React.useState<WechatDialogPhase>({ kind: 'loading' });
  const [code, setCode] = React.useState('');
  const alive = React.useRef(true);
  const phaseRef = React.useRef(phase);
  phaseRef.current = phase;
  const changed = onStatusChange;
  const tRef = React.useRef(t);
  tRef.current = t;

  /** Fetch a fresh bind QR (a new Host-side login session: the refresh counter starts over). */
  const startLoginRef = React.useRef<() => Promise<void>>(async () => undefined);
  const refresh = React.useCallback(async (): Promise<void> => {
    if (rpc === undefined) {
      setPhase({ kind: 'error', message: tRef.current('wechat.loadFailed', { reason: 'rpc' }) });
      return;
    }
    const result = await wechatApi.status(rpc);
    if (!alive.current) return;
    if (result.ok && isWechatStatus(result.value)) {
      if (result.value.bound) {
        setPhase({ kind: 'bound', status: result.value, busy: false, notice: null });
        return;
      }
      await startLoginRef.current();
      return;
    }
    setPhase({ kind: 'error', message: tRef.current('wechat.loadFailed', { reason: result.ok ? '?' : describeWechatError(result.code, tRef.current, result.message) }) });
  }, [rpc]);

  const startLogin = React.useCallback(async (): Promise<void> => {
    if (rpc === undefined) {
      setPhase({ kind: 'error', message: tRef.current('wechat.startFailed', { reason: 'rpc' }) });
      return;
    }
    setPhase((p) => (p.kind === 'unbound' ? { ...p, busy: true, error: null } : { kind: 'unbound', qr: null, login: null, submittedCode: null, busy: true, error: null }));
    const result = await wechatApi.loginStart(rpc);
    if (!alive.current) return;
    if (result.ok) {
      setPhase({ kind: 'unbound', qr: result.value, login: null, submittedCode: null, busy: false, error: null });
      return;
    }
    if (result.code === 'ALREADY_BOUND') {
      void refresh();
      return;
    }
    setPhase((p) => (p.kind === 'unbound' ? { ...p, busy: false, error: tRef.current('wechat.startFailed', { reason: describeWechatError(result.code, tRef.current, result.message) }) } : p));
  }, [rpc, refresh]);
  startLoginRef.current = startLogin;

  React.useEffect((): (() => void) => {
    alive.current = true;
    void refresh();
    return () => {
      alive.current = false;
    };
  }, [refresh]);

  // One status long poll at a time (see pollTarget). The effect re-runs when the QR or the digits change.
  const target = pollTarget(phase);
  const targetQr = target?.qrcode;
  const targetCode = target?.verifyCode;
  React.useEffect((): (() => void) | undefined => {
    if (rpc === undefined || targetQr === undefined) return undefined;
    let cancelled = false;
    let timer: number | undefined;
    const tick = async (): Promise<void> => {
      const result = await wechatApi.loginPoll(rpc, { qrcode: targetQr, ...(targetCode === undefined ? {} : { verifyCode: targetCode }) });
      if (cancelled) return;
      if (!result.ok) {
        setPhase((p) => (p.kind === 'unbound' ? { ...p, login: p.login === null ? null : { ...p.login, status: 'wait' }, error: tRef.current('wechat.loadFailed', { reason: describeWechatError(result.code, tRef.current, result.message) }) } : p));
        return;
      }
      const reply = result.value;
      const translate = tRef.current;
      if (reply.status === 'confirmed') {
        void refresh();
        return;
      }
      if (reply.status === 'expired' || reply.status === 'verify_code_blocked') {
        if (reply.qrcode !== undefined && reply.content !== undefined) {
          // The Host refreshed the QR (≤ 3 times): swap it in and keep polling with the new code.
          const qr: WechatLoginQr = { qrcode: reply.qrcode, content: reply.content, expiresAt: reply.expiresAt ?? 0 };
          setPhase((p) => (p.kind === 'unbound' ? { ...p, qr, login: { status: reply.status, attemptsLeft: reply.attemptsLeft ?? null, needVerifyCode: false, verifyFailed: false }, submittedCode: null, error: null } : p));
          return;
        }
        setPhase((p) => (p.kind === 'unbound' ? { ...p, login: { status: reply.status, attemptsLeft: reply.attemptsLeft ?? 0, needVerifyCode: false, verifyFailed: false }, submittedCode: null } : p));
        return;
      }
      if (reply.needVerifyCode === true) {
        setPhase((p) => (p.kind === 'unbound'
          ? { ...p, login: { status: reply.status, attemptsLeft: null, needVerifyCode: true, verifyFailed: p.login?.needVerifyCode === true && p.submittedCode !== null && p.submittedCode !== '' }, submittedCode: null, error: null }
          : p));
        return;
      }
      setPhase((p) => (p.kind === 'unbound' ? { ...p, login: { status: reply.status, attemptsLeft: null, needVerifyCode: false, verifyFailed: false }, submittedCode: null, error: null } : p));
      if (CONTINUING.has(reply.status)) timer = window.setTimeout(() => void tick(), POLL_DELAY_MS);
    };
    void tick();
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [rpc, targetQr, targetCode, refresh]);

  const submitCode = (): void => {
    const digits = code.trim();
    if (digits === '') return;
    setCode('');
    setPhase((p) => (p.kind === 'unbound' ? { ...p, submittedCode: digits } : p));
  };

  const sendTest = async (): Promise<void> => {
    if (rpc === undefined || phase.kind !== 'bound') return;
    setPhase({ ...phase, busy: true, notice: null });
    const result = await wechatApi.sendTest(rpc);
    if (!alive.current) return;
    const translate = tRef.current;
    setPhase((p) => (p.kind === 'bound'
      ? { ...p, busy: false, notice: result.ok && result.value.ok
        ? { text: translate('wechat.sendTest.ok'), tone: 'ok' }
        : { text: translate('wechat.sendTest.failed', { reason: describeWechatError(result.ok ? result.value.error : result.code, translate, result.ok ? undefined : result.message) }), tone: 'error' } }
      : p));
    changed?.();
  };

  const unbind = async (): Promise<void> => {
    if (rpc === undefined || phase.kind !== 'bound') return;
    const yes = await confirm({
      title: t('wechat.unbind.title'),
      body: t('wechat.unbind.body'),
      confirmLabel: t('wechat.unbind.confirm'),
      cancelLabel: t('confirm.cancel'),
      danger: true,
    });
    if (!yes) return;
    setPhase({ kind: 'loading' });
    await wechatApi.unbind(rpc);
    changed?.();
    if (alive.current) await refresh();
  };

  const header = (
    <div className="an-dialog-header an-wechat-header">
      <span className="an-wechat-title-icon" aria-hidden="true">
        <svg width="16" height="16" viewBox="0 0 16 16"><path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" /><circle cx="5.5" cy="7" r="0.9" fill="currentColor" /><circle cx="8" cy="7" r="0.9" fill="currentColor" /><circle cx="10.5" cy="7" r="0.9" fill="currentColor" /></svg>
      </span>
      <h2 id={titleId} className="an-wechat-title">{t('wechat.title')}</h2>
      <button type="button" className="an-modal-x" onClick={onClose} aria-label={t('wechat.close')} title={t('wechat.close')} data-ai-node-modal-close="">
        <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M2 2l10 10M12 2L2 12" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" fill="none" /></svg>
      </button>
    </div>
  );

  let body: React.ReactElement;
  if (phase.kind === 'loading' || phase.kind === 'error') {
    body = (
      <div className="an-dialog-body an-wechat-body">
        <p className="an-wechat-intro" role="status">{phase.kind === 'error' ? phase.message : t('wechat.status.loading')}</p>
      </div>
    );
  } else if (phase.kind === 'unbound') {
    const { qr, login, busy, error } = phase;
    body = (
      <div className="an-dialog-body an-wechat-body">
        <p className="an-wechat-intro">{t('wechat.intro')}</p>
        <div className="an-wechat-bind">
          <div className="an-wechat-qr-box" data-ai-node-wechat-qr-box={qr === null ? 'loading' : 'ready'}>
            {qr === null ? (
              <div className="an-wechat-qr-placeholder" data-ai-node-wechat-qr="loading">{error === null ? t('wechat.status.fetching') : '—'}</div>
            ) : (
              <QrSvg content={qr.content} size={QR_SIZE} label={t('wechat.title')} />
            )}
          </div>
          <div className="an-wechat-bind-side">
            <ol className="an-wechat-steps">
              <li>{t('wechat.step1')}</li>
              <li>{t('wechat.step2')}</li>
              <li>{t('wechat.step3')}</li>
            </ol>
            <div className="an-wechat-login-status" role="status" data-ai-node-wechat-login-status={login === null ? (qr === null ? 'fetching' : 'wait') : login.status}>
              {login === null ? (qr === null ? t('wechat.status.fetching') : t('wechat.status.wait')) : loginText(login, t)}
            </div>
            {login !== null && login.needVerifyCode ? (
              <form className="an-wechat-verify" data-ai-node-wechat-verify="" onSubmit={(event) => { event.preventDefault(); submitCode(); }}>
                <TextInput value={code} onChange={setCode} placeholder={t('wechat.verifyPlaceholder')} ariaLabel={t('wechat.status.needVerifyCode')} mono />
                <Button type="submit" data={{ 'data-ai-node-wechat-verify-submit': '' }}>{t('wechat.verifySubmit')}</Button>
              </form>
            ) : null}
            {error === null ? null : <div className="an-wechat-error" role="alert">{error}</div>}
          </div>
        </div>
      </div>
    );
  } else {
    const { status, busy, notice } = phase;
    const tone = status.polling ? 'polling' : status.pausedUntil !== undefined ? 'paused' : 'stopped';
    const line = status.polling
      ? t('wechat.bound.polling')
      : status.pausedUntil !== undefined
        ? t('wechat.bound.paused', { time: new Date(status.pausedUntil).toLocaleString() })
        : t('wechat.bound.stopped');
    body = (
      <div className="an-dialog-body an-wechat-body">
        <div className="an-wechat-status" role="status" data-ai-node-wechat-bound-status={tone}>
          <span className={`an-wechat-dot an-wechat-dot--${tone}`} aria-hidden="true" />
          <span>{line}</span>
        </div>
        {status.lastError === undefined ? null : <div className="an-wechat-error" role="alert" data-ai-node-wechat-last-error={status.lastError}>{describeWechatError(status.lastError, t)}</div>}
        <dl className="an-wechat-facts">
          <dt>{t('wechat.bound.lastInboundLabel')}</dt>
          <dd data-ai-node-wechat-last-inbound={status.lastInboundAt ?? 'never'}>{status.lastInboundAt === undefined ? t('wechat.bound.never') : t('wechat.bound.lastInbound', { time: new Date(status.lastInboundAt).toLocaleString() })}</dd>
          <dt>{t('wechat.bound.pendingLabel')}</dt>
          <dd data-ai-node-wechat-pending={status.pendingCount}>{t('wechat.bound.pending', { count: status.pendingCount })}</dd>
        </dl>
        {status.activated ? null : <p className="an-wechat-hint">{t('wechat.bound.notActivated')}</p>}
        {notice === null ? null : <div className={`an-wechat-notice an-wechat-notice--${notice.tone}`} role="status" data-ai-node-wechat-notice={notice.tone}>{notice.text}</div>}
      </div>
    );
  }

  const footer = phase.kind === 'bound' ? (
    <div className="an-dialog-footer an-wechat-footer">
      <span className="an-wechat-footer-spacer" />
      <Button data={{ 'data-ai-node-wechat-send-test': '' }} busy={phase.busy} onClick={() => void sendTest()}>{phase.busy ? t('wechat.sendTest.busy') : t('wechat.sendTest')}</Button>
      <Button className="an-btn--danger" data={{ 'data-ai-node-wechat-unbind': '' }} disabled={phase.busy} onClick={() => void unbind()}>{t('wechat.unbind')}</Button>
    </div>
  ) : phase.kind === 'unbound' ? (
    <div className="an-dialog-footer an-wechat-footer">
      <Button className="an-btn--ghost" data={{ 'data-ai-node-wechat-regenerate': '' }} disabled={phase.busy} onClick={() => void startLogin()}>{t('wechat.regenerate')}</Button>
      <span className="an-wechat-footer-spacer" />
      <Button data={{ 'data-ai-node-wechat-close': '' }} onClick={onClose}>{t('wechat.close')}</Button>
    </div>
  ) : (
    <div className="an-dialog-footer an-wechat-footer">
      <span className="an-wechat-footer-spacer" />
      <Button data={{ 'data-ai-node-wechat-close': '' }} onClick={onClose}>{t('wechat.close')}</Button>
    </div>
  );

  return (
    <>
      <Style css={AN_CSS} />
      <Style css={WECHAT_CSS} />
      <Modal
        bare
        size="wide"
        persistKey="wechat"
        submitOnEnter={false}
        title={t('wechat.title')}
        confirmLabel={t('wechat.close')}
        cancelLabel={t('wechat.close')}
        onConfirm={onClose}
        onCancel={onClose}
        body={
          <div className="an-wechat-root" data-ai-node-wechat-dialog={phase.kind}>
            {header}
            {body}
            {footer}
          </div>
        }
      />
    </>
  );
}

const WECHAT_CSS = `
.an-wechat-root { display: flex; flex-direction: column; color: var(--dsw-alias-label-primary); font: var(--dsw-font-xs-13); }
.an-wechat-header { display: flex; align-items: center; gap: 8px; padding: 16px 22px 0; }
.an-wechat-title-icon { flex: none; display: inline-flex; width: 18px; height: 18px; color: var(--dsw-alias-brand-primary); }
.an-wechat-title { flex: 1 1 auto; min-width: 0; margin: 0; font: var(--dsw-font-base-strong-16); line-height: 24px; }
.an-wechat-body { padding: 12px 22px 16px; }
.an-wechat-footer { display: flex; align-items: center; gap: 8px; padding: 12px 22px 16px; border-top: 1px solid var(--dsw-alias-border-l1); }
.an-wechat-footer-spacer { flex: 1 1 auto; }
.an-wechat-intro { margin: 0 0 12px; color: var(--dsw-alias-label-secondary); line-height: 18px; }
.an-wechat-bind { display: flex; gap: 20px; align-items: flex-start; }
.an-wechat-qr-box { flex: none; box-sizing: border-box; width: 200px; height: 200px; padding: 8px; border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); }
.an-wechat-qr { display: block; width: 100%; height: 100%; }
.an-wechat-qr-placeholder { display: flex; align-items: center; justify-content: center; height: 100%; color: var(--dsw-alias-label-secondary); font: var(--dsw-font-xxs-12); }
.an-wechat-bind-side { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 10px; }
.an-wechat-steps { margin: 0; padding: 0 0 0 18px; color: var(--dsw-alias-label-primary); line-height: 20px; }
.an-wechat-login-status { color: var(--dsw-alias-label-primary); font: var(--dsw-font-xs-strong-13); }
.an-wechat-verify { display: flex; gap: 8px; }
.an-wechat-verify .an-input { flex: 1 1 auto; width: auto; }
.an-wechat-status { display: flex; align-items: center; gap: 8px; color: var(--dsw-alias-label-primary); font: var(--dsw-font-xs-strong-13); }
.an-wechat-dot { flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--dsw-alias-state-idle-primary); }
.an-wechat-dot--polling { background: var(--dsw-alias-state-success-primary); }
.an-wechat-dot--paused { background: var(--dsw-alias-state-warn-primary); }
.an-wechat-error { margin: 8px 0 0; color: var(--dsw-alias-state-error-primary); line-height: 18px; }
.an-wechat-facts { display: grid; grid-template-columns: auto 1fr; gap: 4px 12px; margin: 10px 0 0; }
.an-wechat-facts dt { color: var(--dsw-alias-label-secondary); }
.an-wechat-facts dd { margin: 0; color: var(--dsw-alias-label-primary); }
.an-wechat-hint { margin: 10px 0 0; padding: 8px 10px; border-radius: var(--dsw-radius-xs); background: var(--dsw-alias-state-warn-tertiary); color: var(--dsw-alias-label-primary); line-height: 18px; }
.an-wechat-notice { margin: 10px 0 0; line-height: 18px; }
.an-wechat-notice--ok { color: var(--dsw-alias-state-success-primary); }
.an-wechat-notice--error { color: var(--dsw-alias-state-error-primary); }
@media (max-width: 520px) { .an-wechat-bind { flex-direction: column; align-items: center; } }
`;
