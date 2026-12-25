/**
 * useConfirm — a promise-based confirmation dialog: `confirm(options)` opens the self-written
 * `Modal` and resolves true (confirm) / false (cancel, Escape, mask press). One dialog at a time.
 */
import * as React from 'react';

import { Modal } from '../ui/index.ts';

export interface ConfirmOptions {
  title: string;
  body?: React.ReactNode;
  confirmLabel: string;
  cancelLabel: string;
  danger?: boolean;
}

interface Pending extends ConfirmOptions {
  resolve(answer: boolean): void;
}

export interface ConfirmApi {
  confirm(options: ConfirmOptions): Promise<boolean>;
  /** Render this wherever the dialog should appear (inside the view, never on `document.body`). */
  dialog: React.ReactElement | null;
}

export function useConfirm(): ConfirmApi {
  const [pending, setPending] = React.useState<Pending | null>(null);
  const pendingRef = React.useRef<Pending | null>(null);
  pendingRef.current = pending;

  const confirm = React.useCallback((options: ConfirmOptions): Promise<boolean> => {
    return new Promise<boolean>((resolve) => {
      const next: Pending = { ...options, resolve };
      pendingRef.current = next;
      setPending(next);
    });
  }, []);
  const close = React.useCallback((answer: boolean): void => {
    const current = pendingRef.current;
    pendingRef.current = null;
    setPending(null);
    current?.resolve(answer);
  }, []);

  const dialog = pending === null ? null : (
    <Modal
      title={pending.title}
      body={pending.body}
      confirmLabel={pending.confirmLabel}
      cancelLabel={pending.cancelLabel}
      danger={pending.danger}
      onConfirm={() => close(true)}
      onCancel={() => close(false)}
    />
  );
  return { confirm, dialog };
}
