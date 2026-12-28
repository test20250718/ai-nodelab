/**
 * markdown.tsx — React mapping for the plugin's tiny markdown renderer (S8-3, design §5.4).
 * The parsing lives in markdown.ts (pure, testable under Node); this file only turns tokens into
 * elements. It never uses `innerHTML`: every character of the model's text is a React text child,
 * so raw HTML in the source is shown as text and there is nothing to sanitise.
 */
import * as React from 'react';

import { parseBlocks, parseInline, paragraphLines, type SoftBreaks } from './markdown.ts';
import { Style } from './Style.tsx';

function inline(tokens: ReturnType<typeof parseInline>, prefix: string, keyBase: string): React.ReactNode[] {
  return tokens.map((t, i) => {
    const key = `${keyBase}-${i}`;
    switch (t.kind) {
      case 'code': return <code key={key} className={`${prefix}-code`}>{t.text}</code>;
      case 'strong': return <strong key={key}>{t.text}</strong>;
      case 'em': return <em key={key}>{t.text}</em>;
      case 'link': return <a key={key} className={`${prefix}-link`} href={t.href} target="_blank" rel="noreferrer noopener">{t.href}</a>;
      default: return <React.Fragment key={key}>{t.text}</React.Fragment>;
    }
  });
}

export interface MarkdownProps {
  source: string;
  /** Class prefix (default `an-md`); pass `an-md an-md--question` via `className` for variants. */
  prefix?: string;
  className?: string;
  /** Newlines inside a paragraph: `space` (CommonMark, default) or `br` (chat style, every line break shows). */
  softBreaks?: SoftBreaks;
}

export function Markdown({ source, prefix = 'an-md', className, softBreaks = 'space' }: MarkdownProps): React.ReactElement {
  const blocks = parseBlocks(source ?? '');
  return (
    <>
      <Style css={MARKDOWN_CSS} />
      <div className={className === undefined ? prefix : `${prefix} ${className}`} data-ai-node-markdown="">
        {blocks.map((block, index) => {
          const keyBase = `${prefix}-${index}`;
          switch (block.kind) {
            case 'p': {
              // Soft breaks: a newline becomes a space unless the previous line ended with two spaces, or
              // the caller asked for chat-style breaks (`softBreaks="br"`).
              const nodes: React.ReactNode[] = [];
              paragraphLines(block.text, softBreaks).forEach((line, pi) => {
                if (pi > 0) nodes.push(line.br ? <br key={`${keyBase}-br-${pi}`} /> : ' ');
                nodes.push(...inline(parseInline(line.text), prefix, `${keyBase}-${pi}`));
              });
              return <p key={keyBase} className={`${prefix}-p`}>{nodes}</p>;
            }
            case 'h': {
              // Inside a dialog the question is the loudest text: source #/## render as h3, ### as h4, and so on.
              const level = Math.min(6, Math.max(3, block.level + 2));
              const Tag = `h${level}` as 'h3';
              return <Tag key={keyBase} className={`${prefix}-h ${prefix}-h${block.level}`}>{inline(parseInline(block.text), prefix, keyBase)}</Tag>;
            }
            case 'ul':
            case 'ol': {
              const Tag = block.kind === 'ul' ? 'ul' : 'ol';
              return (
                <Tag key={keyBase} className={`${prefix}-list`}>
                  {block.items.map((item, ii) => <li key={`${keyBase}-${ii}`} className={`${prefix}-li`}>{inline(parseInline(item), prefix, `${keyBase}-${ii}`)}</li>)}
                </Tag>
              );
            }
            case 'code':
              return (
                <pre key={keyBase} className={`${prefix}-pre`} data-ai-node-markdown-code={block.lang || undefined}>
                  <code className={`${prefix}-pre-code`}>{block.text}</code>
                </pre>
              );
            case 'hr':
              return <hr key={keyBase} className={`${prefix}-hr`} />;
            default:
              return null;
          }
        })}
      </div>
    </>
  );
}

export const MARKDOWN_CSS = `
.an-md { color: var(--dsw-alias-label-primary); font: var(--dsw-font-xs-13); line-height: 20px; }
.an-md > :first-child { margin-top: 0; }
.an-md > :last-child { margin-bottom: 0; }
.an-md-p { margin: 0 0 8px; white-space: normal; word-break: break-word; }
.an-md-h { margin: 12px 0 6px; font: var(--dsw-font-xs-strong-13); line-height: 20px; }
.an-md-h1, .an-md-h2 { font: var(--dsw-font-s-strong-14); }
.an-md-list { margin: 0 0 8px; padding-left: 20px; }
.an-md-li { margin: 2px 0; }
.an-md-code { padding: 0 4px; border-radius: var(--dsw-radius-xs); background: var(--dsw-alias-markdown-inline-code); font: var(--dsw-font-xxs-12); font-family: var(--ds-font-family-code, monospace); }
.an-md-pre { margin: 0 0 8px; padding: 8px 10px; border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-markdown-code-block); overflow: auto; }
.an-md-pre-code { font: var(--dsw-font-xxs-12); line-height: 18px; font-family: var(--ds-font-family-code, monospace); white-space: pre; }
.an-md-link { color: var(--dsw-alias-brand-primary); text-decoration: underline; word-break: break-all; }
.an-md-hr { margin: 10px 0; border: 0; border-top: 1px solid var(--dsw-alias-border-l1); }
/* The question box (design §5.4): 16/24 body, headings capped at 14px so the question itself stays the loudest. */
.an-md--question { font: var(--dsw-font-base-16); line-height: 24px; }
.an-md--question .an-md-p { margin: 0 0 10px; }
.an-md--question .an-md-h { font: var(--dsw-font-s-strong-14); margin: 14px 0 6px; }
.an-md--question .an-md-code { font: var(--dsw-font-xs-13); }
`;
