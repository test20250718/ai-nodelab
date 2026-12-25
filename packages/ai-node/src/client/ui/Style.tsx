/**
 * Style — renders one stylesheet as a React element so the rules leave the document with the
 * component that rendered them (docs/03 F8; no global `<style>` writes from `apply`).
 */
import * as React from 'react';

export function Style({ css }: { css: string }): React.ReactElement {
  return <style data-ai-node-style="">{css}</style>;
}
