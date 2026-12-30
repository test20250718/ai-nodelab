/**
 * TextInput / Textarea / Select — the panel's text controls. Controlled; styled by `AN_CSS`
 * (rendered once by the hosting panel). `TextInput` is also the number field: the draft string is
 * committed on blur / Enter so typing does not re-render the graph per keystroke.
 */
import * as React from 'react';

import { parseNonNegativeInt, parsePositiveInt } from '../panels/formLogic.ts';

export interface TextInputProps {
  value: string;
  onChange(value: string): void;
  placeholder?: string;
  ariaLabel?: string;
  disabled?: boolean;
  mono?: boolean;
  className?: string;
  /** Native tooltip. */
  title?: string;
  /** Exposes the element so a parent can focus / select it. */
  inputRef?: React.RefObject<HTMLInputElement>;
  /** Ref to the wrapper span (so a parent can position a badge inside it). */
  wrapperRef?: React.RefObject<HTMLSpanElement>;
  /** Extra decoration rendered inside the wrapper, after the input. */
  trailing?: React.ReactNode;
}

export function TextInput({ value, onChange, placeholder, ariaLabel, disabled, mono = false, className, title, inputRef, wrapperRef, trailing }: TextInputProps): React.ReactElement {
  const input = (
    <input
      ref={inputRef}
      type="text"
      className={className === undefined ? 'an-input' : `an-input ${className}`}
      style={mono ? { fontFamily: 'var(--ds-font-family-code, monospace)' } : undefined}
      value={value}
      placeholder={placeholder}
      aria-label={ariaLabel}
      title={title}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
    />
  );
  if (trailing === undefined) return input;
  return (
    <span ref={wrapperRef} className="an-name-field">
      {input}
      {trailing}
    </span>
  );
}

export interface NumberInputProps {
  /** Committed value. */
  value: number;
  /** Called with the parsed positive integer when the field is left or Enter is pressed. */
  onCommit(value: number): void;
  ariaLabel: string;
  disabled?: boolean;
  /** `0` also accepts zero (S11-4); the default keeps the positive-integer rule. */
  min?: number;
}

/** A positive-integer field: edits live locally until blur / Enter; a draft that is not digits only keeps the current value. */
export function NumberInput({ value, onCommit, ariaLabel, disabled, min }: NumberInputProps): React.ReactElement {
  const [draft, setDraft] = React.useState(String(value));
  // A different committed value (another node, undo) resets the draft; typing keeps it.
  const [lastCommitted, setLastCommitted] = React.useState(value);
  if (lastCommitted !== value) {
    setLastCommitted(value);
    setDraft(String(value));
  }
  const commit = (): void => {
    const next = (min === 0 ? parseNonNegativeInt : parsePositiveInt)(draft, value);
    setDraft(String(next));
    if (next !== value) onCommit(next);
  };
  return (
    <input
      type="text"
      inputMode="numeric"
      pattern="[0-9]*"
      className="an-input"
      value={draft}
      aria-label={ariaLabel}
      disabled={disabled}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          commit();
        }
      }}
    />
  );
}

export interface TextareaProps {
  value: string;
  onChange(value: string): void;
  rows?: number;
  placeholder?: string;
  ariaLabel: string;
  /** Stable DOM id (so a `<label htmlFor>` can point at it). */
  id?: string;
  disabled?: boolean;
  /** Monospace (code / JSON). */
  mono?: boolean;
  /** Extra class for size variants (e.g. `an-core-task`). */
  className?: string;
  /** Exposes the element so a parent can insert text at the caret. */
  textareaRef?: React.RefObject<HTMLTextAreaElement>;
  /** The enclosing Modal focuses this field on open (its `data-autofocus` hook). */
  autoFocusTarget?: boolean;
}

export function Textarea({ value, onChange, rows = 4, placeholder, ariaLabel, id, disabled, mono = false, className, textareaRef, autoFocusTarget = false }: TextareaProps): React.ReactElement {
  const classes = ['an-textarea', mono ? 'an-textarea--mono' : '', className ?? ''].filter(Boolean).join(' ');
  return (
    <textarea
      ref={textareaRef}
      id={id}
      className={classes}
      rows={rows}
      value={value}
      placeholder={placeholder}
      aria-label={ariaLabel}
      disabled={disabled}
      data-autofocus={autoFocusTarget ? '' : undefined}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

export interface SelectProps {
  value: string;
  onChange(value: string): void;
  options: readonly { id: string; label: string }[];
  ariaLabel: string;
  disabled?: boolean;
}

/** Native select, token-styled; the first option is whatever the caller put first (usually "inherit"). */
export function Select({ value, onChange, options, ariaLabel, disabled }: SelectProps): React.ReactElement {
  const known = options.some((option) => option.id === value);
  return (
    <select
      className="an-select"
      value={known ? value : '__unknown__'}
      aria-label={ariaLabel}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
    >
      {known ? null : <option value="__unknown__" disabled>{value}</option>}
      {options.map((option) => (
        <option key={option.id} value={option.id}>{option.label}</option>
      ))}
    </select>
  );
}
