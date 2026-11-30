export const compactChangesStyles = `
[data-wb-compact-changes] {
  --wb-diff-mono: ui-monospace, "SFMono-Regular", "SF Mono", Menlo, Consolas, "Liberation Mono", monospace;
  display: flex; flex-direction: column; block-size: 100%; min-block-size: 0; min-inline-size: 0;
  color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-base); font-size: 12px; line-height: 20px;
}
[data-wb-compact-changes] * { box-sizing: border-box; }
[data-wb-compact-changes] button, [data-wb-compact-changes] input, [data-wb-compact-changes] select {
  font: inherit; color: inherit; border: 1px solid var(--dsw-alias-border-l3); border-radius: 5px;
  background: transparent; min-block-size: 26px;
}
[data-wb-compact-changes] button { padding: 2px 7px; cursor: pointer; }
[data-wb-compact-changes] button:hover, [data-wb-compact-changes] button[aria-pressed="true"] {
  background: var(--dsw-alias-interactive-bg-hover);
}
[data-wb-compact-changes] :is(button, input, select):focus-visible, [data-wb-compact-changes] .wb-compact-diff:focus-visible {
  outline: 2px solid var(--dsw-alias-state-info-primary); outline-offset: -2px;
}
[data-wb-compact-changes] button:disabled { cursor: default; opacity: .5; }
[data-wb-compact-changes] .wb-compact-top { flex: none; padding: 8px 10px; border-block-end: 1px solid var(--dsw-alias-border-l3); }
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
  display: flex; align-items: center; gap: 7px; min-block-size: 34px; padding: 4px 8px;
  background: var(--dsw-alias-card-fill); border-block-end: 1px solid var(--dsw-alias-border-l3);
}
[data-wb-compact-changes] .wb-compact-file-toggle { flex: 1; text-align: start; min-inline-size: 0; border: none; padding: 0; overflow-wrap: anywhere; }
[data-wb-compact-changes] .wb-compact-file-toggle small { display: block; color: var(--dsw-alias-label-secondary); }
[data-wb-compact-changes] .wb-compact-viewed { flex: none; display: inline-flex; align-items: center; gap: 3px; cursor: pointer; }
[data-wb-compact-changes] .wb-compact-viewed input { margin: 0; min-block-size: 0; accent-color: var(--dsw-alias-state-success-primary); }
[data-wb-compact-changes] .wb-compact-file-actions { padding: 3px 8px; text-align: end; }
[data-wb-compact-changes] .wb-compact-file-actions button { border: none; color: var(--dsw-alias-label-secondary); }
[data-wb-compact-changes] .wb-compact-diff { overflow-x: auto; overscroll-behavior-inline: contain; }
[data-wb-compact-changes] .wb-compact-diff table { border-collapse: collapse; border-spacing: 0; inline-size: 100%; font: 12px / 20px var(--wb-diff-mono); }
[data-wb-compact-changes] .wb-compact-diff td { padding: 0; vertical-align: top; height: 20px; }
[data-wb-compact-changes] .wb-compact-diff .wb-compact-number {
  min-inline-size: 4ch; padding-inline: 5px; color: var(--dsw-alias-label-tertiary); text-align: end; user-select: none; white-space: nowrap;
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
[data-wb-compact-changes] [data-line="added"] { background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 11%, transparent); }
[data-wb-compact-changes] [data-line="deleted"] { background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 11%, transparent); }
[data-wb-compact-changes] [data-line="added"] .wb-compact-sign { color: var(--dsw-alias-state-success-primary); }
[data-wb-compact-changes] [data-line="deleted"] .wb-compact-sign { color: var(--dsw-alias-state-error-primary); }
[data-wb-compact-changes] .wb-compact-hunk { padding: 2px 8px; color: var(--dsw-alias-label-secondary); background: var(--dsw-alias-interactive-bg-hover); font: 11px / 20px var(--wb-diff-mono); }
[data-wb-compact-changes] .wb-compact-omitted { padding: 8px; color: var(--dsw-alias-label-secondary); }
`;
