export const compactChangesStyles = `
[data-wb-compact-changes] {
  --wb-diff-mono: ui-monospace, "SFMono-Regular", "SF Mono", Menlo, Consolas, "Liberation Mono", monospace;
  --wb-diff-surface: var(--dsw-alias-bg-base);
  --wb-diff-fill: color-mix(in srgb, var(--dsw-alias-label-primary) 6%, var(--wb-diff-surface));
  --wb-diff-context-fill: color-mix(in srgb, var(--dsw-alias-label-primary) 11%, var(--wb-diff-surface));
  --wb-syntax-keyword: var(--shiki-token-function, light-dark(#6741d9, #b197fc));
  --wb-syntax-string: light-dark(color-mix(in srgb, var(--shiki-token-string, #2f9e44) 75%, black), var(--shiki-token-string, #69db7c));
  --wb-syntax-comment: light-dark(color-mix(in srgb, var(--shiki-token-comment, #868e96) 75%, black), var(--shiki-token-comment, #adb5bd));
  --wb-syntax-title: var(--wb-diff-deleted);
  --wb-syntax-link: light-dark(color-mix(in srgb, var(--shiki-token-string-expression, #2b8a3e) 80%, black), var(--shiki-token-string-expression, #8ce99a));
  --wb-syntax-number: light-dark(color-mix(in srgb, var(--shiki-token-constant, #1c7ed6) 80%, black), var(--shiki-token-constant, #4dabf7));
  --wb-syntax-strong: light-dark(color-mix(in srgb, var(--shiki-token-parameter, #e8590c) 75%, black), var(--shiki-token-parameter, #ffa94d));
  --wb-diff-seam: color-mix(in srgb, var(--dsw-alias-border-l3) 55%, transparent);
  --wb-diff-added: light-dark(color-mix(in srgb, var(--dsw-alias-state-success-primary) 58%, black), var(--dsw-alias-state-success-primary));
  --wb-diff-deleted: light-dark(color-mix(in srgb, var(--dsw-alias-state-error-primary) 65%, black), var(--dsw-alias-state-error-primary));
  --wb-diff-added-fill: light-dark(color-mix(in srgb, var(--dsw-alias-state-success-primary) 10%, transparent), color-mix(in srgb, var(--dsw-alias-state-success-primary) 18%, transparent));
  --wb-diff-deleted-fill: light-dark(color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent), color-mix(in srgb, var(--dsw-alias-state-error-primary) 18%, transparent));
  container-type: inline-size; display: flex; flex-direction: column; block-size: 100%; min-block-size: 0; min-inline-size: 0;
  color: var(--dsw-alias-label-primary); background: var(--wb-diff-surface); font-size: 12px; line-height: 20px;
}
[data-wb-compact-changes] * { box-sizing: border-box; }
[data-wb-compact-changes] button, [data-wb-compact-changes] input, [data-wb-compact-changes] select {
  font: inherit; color: inherit; border: 1px solid var(--wb-diff-seam); border-radius: 7px;
  background: transparent; min-block-size: 26px;
}
[data-wb-compact-changes] button { padding: 2px 8px; cursor: pointer; }
[data-wb-compact-changes] button:hover, [data-wb-compact-changes] summary:hover { background: var(--dsw-alias-interactive-bg-hover); }
[data-wb-compact-changes] button[aria-pressed="true"], [data-wb-compact-changes] details[open] > summary {
  color: var(--dsw-alias-label-primary); background: color-mix(in srgb, var(--dsw-alias-label-primary) 13%, var(--wb-diff-surface));
}
[data-wb-compact-changes] :is(button, input, select, summary):focus-visible, [data-wb-compact-changes] .wb-compact-diff:focus-visible {
  outline: 2px solid var(--dsw-alias-state-info-primary, var(--dsw-alias-accent-primary, currentColor)); outline-offset: -2px;
}
[data-wb-compact-changes] button:disabled { cursor: default; opacity: .45; }
[data-wb-compact-changes] .wb-compact-top { position: relative; z-index: 3; flex: none; padding: 7px 8px; border-block-end: 1px solid var(--wb-diff-seam); }
[data-wb-compact-changes] .wb-compact-counts { flex: none; display: inline-flex; gap: 5px; white-space: nowrap; font: 12px / 20px var(--wb-diff-mono); }
[data-wb-compact-changes] .wb-compact-counts b { font-weight: 500; color: var(--wb-diff-added); }
[data-wb-compact-changes] .wb-compact-counts em { font-style: normal; font-weight: 500; color: var(--wb-diff-deleted); }
[data-wb-compact-changes] .wb-compact-note { margin: 5px 8px; color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 16px; }
[data-wb-compact-changes] .wb-compact-scroll { flex: 1; min-block-size: 0; overflow: auto; overscroll-behavior: contain; }
[data-wb-compact-changes] .wb-compact-state { padding: 12px; margin: 0; color: var(--dsw-alias-label-secondary); }
[data-wb-compact-changes] .wb-compact-file { margin: 0; border-block-end: 1px solid var(--wb-diff-seam); }
[data-wb-compact-changes] .wb-compact-file > header {
  display: flex; align-items: center; gap: 8px; min-block-size: 40px; padding: 6px 10px;
  background: var(--wb-diff-surface); border-block-end: 1px solid var(--wb-diff-seam);
}
[data-wb-compact-changes] .wb-compact-file-toggle { display: flex; align-items: center; gap: 7px; flex: 1; text-align: start; min-inline-size: 0; border: none; padding: 0; font-size: 13px; }
[data-wb-compact-changes] .wb-compact-path { min-inline-size: 0; overflow-wrap: anywhere; }
[data-wb-compact-changes] .wb-compact-directory { color: var(--dsw-alias-label-secondary); }
[data-wb-compact-changes] .wb-compact-file > header > .wb-compact-counts { font-size: 13px; }
[data-wb-compact-changes] .wb-compact-chevron { flex: none; color: var(--dsw-alias-label-secondary); }
[data-wb-compact-changes] .wb-compact-sr { position: absolute; inline-size: 1px; block-size: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
[data-wb-compact-changes] .wb-compact-file-native { display: inline-flex; align-items: center; justify-content: center; inline-size: 26px; padding: 0; border: none; color: var(--dsw-alias-label-secondary); }
[data-wb-compact-changes] .wb-compact-status { flex: none; font: 500 12px / 20px var(--wb-diff-mono); color: var(--wb-diff-added); }
[data-wb-compact-changes] .wb-compact-status[data-status="deleted"] { color: var(--wb-diff-deleted); }
[data-wb-compact-changes] .wb-compact-gap { min-block-size: 32px; padding: 6px 12px; color: var(--dsw-alias-label-secondary); background: var(--wb-diff-context-fill); font: inherit; font-size: 12px; line-height: 20px; }
[data-wb-compact-changes] .wb-compact-file-toggle small { display: block; color: var(--dsw-alias-label-secondary); font-size: 11px; }
[data-wb-compact-changes] .wb-compact-viewed { position: relative; flex: none; display: inline-flex; align-items: center; justify-content: center; inline-size: 26px; block-size: 26px; border-radius: 7px; color: var(--dsw-alias-label-secondary); cursor: pointer; }
[data-wb-compact-changes] .wb-compact-viewed input { position: absolute; inset: 0; inline-size: 100%; block-size: 100%; min-block-size: 0; margin: 0; opacity: 0; cursor: pointer; }
[data-wb-compact-changes] .wb-compact-viewed:hover { background: var(--dsw-alias-interactive-bg-hover); }
[data-wb-compact-changes] .wb-compact-viewed:has(input:checked) { color: var(--wb-diff-added); background: color-mix(in srgb, var(--wb-diff-added) 13%, transparent); }
[data-wb-compact-changes] .wb-compact-viewed:has(input:focus-visible) { outline: 2px solid var(--dsw-alias-state-info-primary, var(--dsw-alias-accent-primary, currentColor)); outline-offset: -2px; }
[data-wb-compact-changes] .wb-compact-diff { overflow-x: auto; overscroll-behavior-inline: contain; }
[data-wb-compact-changes] .wb-compact-diff table { border-collapse: collapse; border-spacing: 0; inline-size: 100%; font: 12px / 20px var(--wb-diff-mono); }
[data-wb-compact-changes] .wb-compact-diff td { padding: 0; vertical-align: top; height: 20px; }
[data-wb-compact-changes] .wb-compact-diff .wb-compact-number {
  font: inherit; inline-size: 44px; min-inline-size: 44px; max-inline-size: 44px; padding-inline: 8px; color: var(--dsw-alias-label-secondary); text-align: end; user-select: none; white-space: nowrap;
}
[data-wb-compact-changes] .wb-compact-diff .wb-compact-sign { display: none; }
[data-wb-compact-changes] .wb-compact-code { padding-inline: 12px 10px !important; white-space: pre; tab-size: 4; }
[data-wb-compact-changes] .wb-compact-code > code { font: inherit; }
[data-wb-compact-changes] code[data-language="markdown"] { --shiki-token-link: var(--wb-syntax-link); }
[data-wb-compact-changes] .wb-syntax-keyword { color: var(--wb-syntax-keyword); }
[data-wb-compact-changes] .wb-syntax-string { color: var(--wb-syntax-string); }
[data-wb-compact-changes] .wb-syntax-comment { color: var(--wb-syntax-comment); }
[data-wb-compact-changes] .wb-syntax-title { color: var(--wb-syntax-title); }
[data-wb-compact-changes] .wb-syntax-link { color: var(--wb-syntax-link); }
[data-wb-compact-changes] .wb-syntax-number { color: var(--wb-syntax-number); }
[data-wb-compact-changes] .wb-syntax-strong { color: var(--wb-syntax-strong); }
[data-wb-compact-changes] [data-wrap="false"][data-split="true"] table { min-inline-size: 720px; }
[data-wb-compact-changes] [data-wrap="true"] table { table-layout: fixed; }
[data-wb-compact-changes] [data-wrap="true"] .wb-compact-code { white-space: pre-wrap; overflow-wrap: anywhere; }
[data-wb-compact-changes] [data-wrap="true"] .wb-compact-number { inline-size: 44px; }
[data-wb-compact-changes] [data-split="true"] td:nth-child(4) { border-inline-start: 1px solid var(--wb-diff-seam); }
[data-wb-compact-changes] [data-line="added"] { background: var(--wb-diff-added-fill); }
[data-wb-compact-changes] [data-line="deleted"] { background: var(--wb-diff-deleted-fill); }
[data-wb-compact-changes] [data-line="added"] :is(.wb-compact-number, .wb-compact-sign),
[data-wb-compact-changes] :is(.wb-compact-number, .wb-compact-sign)[data-line="added"] { color: var(--wb-diff-added); }
[data-wb-compact-changes] [data-line="deleted"] :is(.wb-compact-number, .wb-compact-sign),
[data-wb-compact-changes] :is(.wb-compact-number, .wb-compact-sign)[data-line="deleted"] { color: var(--wb-diff-deleted); }
[data-wb-compact-changes] .wb-compact-hunk { padding: 0 8px; color: var(--dsw-alias-label-secondary); background: var(--wb-diff-fill); font: 11px / 20px var(--wb-diff-mono); }
[data-wb-compact-changes] .wb-compact-omitted { padding: 8px; color: var(--dsw-alias-label-secondary); }
[data-wb-compact-changes] .wb-compact-toolbar { display: flex; align-items: center; gap: 6px; min-block-size: 32px; font-size: 13px; line-height: 20px; }
[data-wb-compact-changes] .wb-compact-pill { display: inline-flex; align-items: center; gap: 6px; min-block-size: 32px; padding: 3px 9px; border-radius: 16px; background: var(--wb-diff-fill); flex: none; }
[data-wb-compact-changes] .wb-compact-comparison > summary { border-radius: 4px; }
[data-wb-compact-changes] .wb-compact-identity { min-inline-size: 0; max-inline-size: min(52%, 420px); flex: 0 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--dsw-alias-label-secondary); min-block-size: 32px; padding: 6px 9px; border-radius: 16px; background: var(--wb-diff-fill); }
[data-wb-compact-changes] .wb-compact-icon-group { display: flex; align-items: center; flex: none; margin-inline-start: auto; min-block-size: 32px; padding: 3px; border-radius: 16px; background: var(--wb-diff-fill); }
[data-wb-compact-changes] .wb-compact-icon-group > button, [data-wb-compact-changes] .wb-compact-more > summary { display: flex; align-items: center; justify-content: center; inline-size: 26px; block-size: 26px; padding: 0; border: none; border-radius: 50%; color: var(--dsw-alias-label-secondary); }
[data-wb-compact-changes] summary { cursor: pointer; list-style: none; }
[data-wb-compact-changes] summary::-webkit-details-marker { display: none; }
[data-wb-compact-changes] .wb-compact-popover { position: absolute; z-index: 5; inset-block-start: 100%; inset-inline-start: 6px; inline-size: min(330px, calc(100% - 12px)); max-block-size: 65vh; overflow: auto; display: flex; flex-direction: column; gap: 7px; padding: 10px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 10px; background: var(--wb-diff-surface); box-shadow: 0 5px 20px #0003; }
[data-wb-compact-changes] .wb-compact-more .wb-compact-popover { inset-inline-start: auto; inset-inline-end: 6px; }
[data-wb-compact-changes] .wb-compact-popover :is(select, input) { inline-size: 100%; min-inline-size: 0; padding: 3px 6px; }
[data-wb-compact-changes] .wb-compact-popover p { margin: 0; color: var(--dsw-alias-label-secondary); }
[data-wb-compact-changes] .wb-compact-popover strong { overflow-wrap: anywhere; font-weight: 500; }
[data-wb-compact-changes] .wb-compact-search { inline-size: 100%; margin-block-start: 6px; padding: 3px 8px; background: var(--wb-diff-fill); }
[data-wb-compact-changes] .wb-compact-filebar { display: flex; align-items: center; gap: 4px; padding: 3px 8px; border-block-end: 1px solid var(--wb-diff-seam); color: var(--dsw-alias-label-secondary); }
[data-wb-compact-changes] .wb-compact-filebar select { flex: 1; min-inline-size: 0; inline-size: 0; border: none; }
[data-wb-compact-changes] .wb-compact-filebar button { inline-size: 23px; border: none; padding: 0; }
[data-wb-compact-changes] .wb-compact-filebar > span { color: var(--dsw-alias-label-secondary); }
[data-wb-compact-changes] tr[data-line="added"] td:first-child, [data-wb-compact-changes] [data-split="true"] .wb-compact-number[data-line="added"] { box-shadow: inset 2px 0 var(--wb-diff-added); }
[data-wb-compact-changes] tr[data-line="deleted"] td:first-child, [data-wb-compact-changes] [data-split="true"] .wb-compact-number[data-line="deleted"] { box-shadow: inset 2px 0 var(--wb-diff-deleted); }
@container (max-width: 420px) {
  [data-wb-compact-changes] .wb-compact-toolbar { flex-wrap: wrap; }
  [data-wb-compact-changes] .wb-compact-identity { order: 3; max-inline-size: 100%; }
  [data-wb-compact-changes] .wb-compact-icon-group { margin-inline-start: auto; }
}
`;
