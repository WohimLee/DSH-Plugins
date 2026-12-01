export const compactChangesStyles = `
[data-wb-compact-changes] {
  --wb-diff-mono: ui-monospace, "SFMono-Regular", "SF Mono", Menlo, Consolas, "Liberation Mono", monospace;
  display: flex; flex-direction: column; block-size: 100%; min-block-size: 0; min-inline-size: 0;
  color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-base); font-size: 12px; line-height: 20px;
}
[data-wb-compact-changes] * { box-sizing: border-box; }
[data-wb-compact-changes] button, [data-wb-compact-changes] input, [data-wb-compact-changes] select {
  font: inherit; color: inherit; border: 1px solid var(--dsw-alias-border-l3); border-radius: 5px;
  background: transparent; min-block-size: 24px;
}
[data-wb-compact-changes] button { padding: 2px 7px; cursor: pointer; }
[data-wb-compact-changes] button:hover, [data-wb-compact-changes] button[aria-pressed="true"] {
  background: var(--dsw-alias-interactive-bg-hover);
}
[data-wb-compact-changes] :is(button, input, select):focus-visible, [data-wb-compact-changes] .wb-compact-diff:focus-visible {
  outline: 2px solid var(--dsw-alias-state-info-primary); outline-offset: -2px;
}
[data-wb-compact-changes] button:disabled { cursor: default; opacity: .5; }
[data-wb-compact-changes] .wb-compact-top { position: relative; z-index: 3; flex: none; padding: 4px 8px; border-block-end: 1px solid var(--dsw-alias-border-l3); }
[data-wb-compact-changes] .wb-compact-repo, [data-wb-compact-changes] .wb-compact-base,
[data-wb-compact-changes] .wb-compact-tools, [data-wb-compact-changes] .wb-compact-filter {
  display: flex; align-items: center; gap: 6px; min-inline-size: 0;
}
[data-wb-compact-changes] .wb-compact-repo > strong { flex: 1; min-inline-size: 0; font-size: 13px; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
[data-wb-compact-changes] .wb-compact-base { color: var(--dsw-alias-label-secondary); margin-block-start: 2px; }
[data-wb-compact-changes] .wb-compact-base > code { min-inline-size: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: 12px / 20px var(--wb-diff-mono); }
[data-wb-compact-changes] .wb-compact-counts { flex: none; white-space: nowrap; font: 12px / 20px var(--wb-diff-mono); }
[data-wb-compact-changes] .wb-compact-counts b { font-weight: normal; color: var(--dsw-alias-state-success-primary); }
[data-wb-compact-changes] .wb-compact-counts em { font-style: normal; color: var(--dsw-alias-state-error-primary); }
[data-wb-compact-changes] .wb-compact-tools { flex-wrap: wrap; margin-block-start: 7px; }
[data-wb-compact-changes] .wb-compact-tools > span { display: inline-flex; gap: 2px; }
[data-wb-compact-changes] .wb-compact-filter { flex-wrap: wrap; margin-block-start: 6px; }
[data-wb-compact-changes] .wb-compact-filter input { flex: 1 1 100px; inline-size: 0; padding: 2px 6px; }
[data-wb-compact-changes] .wb-compact-filter select { flex: 1 1 120px; min-inline-size: 0; max-inline-size: 100%; padding: 2px; }
[data-wb-compact-changes] .wb-compact-note { margin: 5px 0 0; color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 16px; }
[data-wb-compact-changes] .wb-compact-scroll { flex: 1; min-block-size: 0; overflow: auto; overscroll-behavior: contain; }
[data-wb-compact-changes] .wb-compact-state { padding: 12px; margin: 0; color: var(--dsw-alias-label-secondary); }
[data-wb-compact-changes] .wb-compact-file { margin: 0; border-block-end: 1px solid var(--dsw-alias-border-l3); }
[data-wb-compact-changes] .wb-compact-file > header {
  display: flex; align-items: center; gap: 7px; min-block-size: 38px; padding: 4px 8px;
  background: var(--dsw-alias-card-fill); border-block-end: 1px solid var(--dsw-alias-border-l3);
}
[data-wb-compact-changes] .wb-compact-file-toggle { flex: 1; text-align: start; min-inline-size: 0; border: none; padding: 0; overflow-wrap: anywhere; }
[data-wb-compact-changes] .wb-compact-sr { position: absolute; inline-size: 1px; block-size: 1px; overflow: hidden; clip-path: inset(50%); }
[data-wb-compact-changes] .wb-compact-file-native { display: inline-flex; align-items: center; padding: 2px; border: none; }
[data-wb-compact-changes] .wb-compact-status { margin-inline-end: 7px; font-size: 11px; color: var(--dsw-alias-label-secondary); }
[data-wb-compact-changes] .wb-compact-gap { padding: 3px 10px; color: var(--dsw-alias-label-tertiary); background: var(--dsw-alias-card-fill); border-block: 1px solid var(--dsw-alias-border-l3); }
[data-wb-compact-changes] .wb-compact-file-toggle small { display: block; color: var(--dsw-alias-label-secondary); }
[data-wb-compact-changes] .wb-compact-viewed { flex: none; display: inline-flex; align-items: center; gap: 3px; cursor: pointer; }
[data-wb-compact-changes] .wb-compact-viewed input { margin: 0; min-block-size: 0; accent-color: var(--dsw-alias-state-success-primary); }
[data-wb-compact-changes] .wb-compact-file-actions { display: none; }
[data-wb-compact-changes] .wb-compact-file-actions button { border: none; color: var(--dsw-alias-label-secondary); }
[data-wb-compact-changes] .wb-compact-diff { overflow-x: auto; overscroll-behavior-inline: contain; }
[data-wb-compact-changes] .wb-compact-diff table { border-collapse: collapse; border-spacing: 0; inline-size: 100%; font: 12px / 20px var(--wb-diff-mono); }
[data-wb-compact-changes] .wb-compact-diff td { padding: 0; vertical-align: top; height: 20px; }
[data-wb-compact-changes] .wb-compact-diff .wb-compact-number {
  font-size: 10px; min-inline-size: 3ch; padding-inline: 5px; color: var(--dsw-alias-label-tertiary); text-align: end; user-select: none; white-space: nowrap;
  border-inline-end: 1px solid var(--dsw-alias-border-l3);
}
[data-wb-compact-changes] .wb-compact-diff .wb-compact-sign { inline-size: 2ch; min-inline-size: 2ch; text-align: center; user-select: none; }
[data-wb-compact-changes] .wb-compact-code { padding-inline-end: 8px !important; white-space: pre; tab-size: 4; }
[data-wb-compact-changes] .wb-compact-code > code { font: inherit; }
[data-wb-compact-changes] [data-wrap="false"][data-split="true"] table { min-inline-size: 720px; }
[data-wb-compact-changes] [data-wrap="true"] table { table-layout: fixed; }
[data-wb-compact-changes] [data-wrap="true"] .wb-compact-code { white-space: pre-wrap; overflow-wrap: anywhere; }
[data-wb-compact-changes] [data-wrap="true"] .wb-compact-number { inline-size: 5ch; }
[data-wb-compact-changes] [data-split="true"] td:nth-child(4) { border-inline-start: 1px solid var(--dsw-alias-border-l3); }
[data-wb-compact-changes] [data-line="added"] { background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 8%, transparent); }
[data-wb-compact-changes] [data-line="deleted"] { background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 8%, transparent); }
[data-wb-compact-changes] [data-line="added"] .wb-compact-sign { color: var(--dsw-alias-state-success-primary); }
[data-wb-compact-changes] [data-line="deleted"] .wb-compact-sign { color: var(--dsw-alias-state-error-primary); }
[data-wb-compact-changes] .wb-compact-hunk { padding: 2px 8px; color: var(--dsw-alias-label-secondary); background: var(--dsw-alias-interactive-bg-hover); font: 11px / 20px var(--wb-diff-mono); }
[data-wb-compact-changes] .wb-compact-omitted { padding: 8px; color: var(--dsw-alias-label-secondary); }
[data-wb-compact-changes] .wb-compact-toolbar { display: flex; align-items: center; gap: 6px; min-block-size: 32px; }
[data-wb-compact-changes] .wb-compact-pill { display: inline-flex; align-items: center; gap: 6px; padding: 2px 7px; border: 1px solid var(--dsw-alias-border-l3); border-radius: 16px; flex: none; }
[data-wb-compact-changes] .wb-compact-identity { min-inline-size: 0; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--dsw-alias-label-secondary); }
[data-wb-compact-changes] .wb-compact-icon-group { display: flex; align-items: center; flex: none; border: 1px solid var(--dsw-alias-border-l3); border-radius: 7px; }
[data-wb-compact-changes] .wb-compact-icon-group > button, [data-wb-compact-changes] .wb-compact-more > summary { display: flex; align-items: center; justify-content: center; inline-size: 27px; block-size: 26px; padding: 0; border: none; }
[data-wb-compact-changes] summary { cursor: pointer; list-style: none; }
[data-wb-compact-changes] summary::-webkit-details-marker { display: none; }
[data-wb-compact-changes] .wb-compact-popover { position: absolute; z-index: 5; inset-block-start: 100%; inset-inline-start: 6px; inline-size: min(330px, calc(100% - 12px)); max-block-size: 65vh; overflow: auto; display: flex; flex-direction: column; gap: 7px; padding: 10px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; background: var(--dsw-alias-bg-base); box-shadow: 0 5px 20px #0003; }
[data-wb-compact-changes] .wb-compact-more .wb-compact-popover { inset-inline-start: auto; inset-inline-end: 6px; }
[data-wb-compact-changes] .wb-compact-popover :is(select, input) { inline-size: 100%; min-inline-size: 0; }
[data-wb-compact-changes] .wb-compact-popover p { margin: 0; color: var(--dsw-alias-label-secondary); }
[data-wb-compact-changes] .wb-compact-popover strong { overflow-wrap: anywhere; font-weight: 500; }
[data-wb-compact-changes] .wb-compact-search { inline-size: 100%; margin-block-start: 4px; padding: 2px 6px; }
[data-wb-compact-changes] .wb-compact-filebar { display: flex; align-items: center; gap: 4px; padding: 3px 8px; border-block-end: 1px solid var(--dsw-alias-border-l3); }
[data-wb-compact-changes] .wb-compact-filebar select { flex: 1; min-inline-size: 0; inline-size: 0; border: none; }
[data-wb-compact-changes] .wb-compact-filebar button { inline-size: 23px; border: none; padding: 0; }
[data-wb-compact-changes] .wb-compact-filebar > span { color: var(--dsw-alias-label-secondary); }
[data-wb-compact-changes] tr[data-line="added"] td:first-child { box-shadow: inset 2px 0 var(--dsw-alias-state-success-primary); }
[data-wb-compact-changes] tr[data-line="deleted"] td:first-child { box-shadow: inset 2px 0 var(--dsw-alias-state-error-primary); }
`;
