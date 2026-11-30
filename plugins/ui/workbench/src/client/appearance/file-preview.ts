export const filePreviewStyles = `
[data-wb-local-preview-trigger] {
  display: flex; gap: 4px; align-items: center; justify-content: center; min-inline-size: 28px; block-size: 28px;
  padding: 0 5px; border: 0; border-radius: 8px; background: transparent; font: inherit; font-size: 12px; white-space: nowrap;
  color: var(--dsw-alias-label-secondary); cursor: pointer;
}
[data-wb-local-preview-trigger]:hover, [data-wb-local-preview] button:hover {
  background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary);
}
:is([data-wb-local-preview-trigger], [data-wb-local-preview] button):focus-visible {
  outline: 2px solid currentColor; outline-offset: 2px;
}
[data-wb-local-preview] {
  box-sizing: border-box; width: min(520px, calc(100vw - 30px)); max-block-size: min(75vh, 500px);
  margin: auto; padding: 16px; border-radius: 16px;
  border: 1px solid var(--dsw-alias-border-l2); color: var(--dsw-alias-label-primary, CanvasText);
  background: var(--dsw-specific-sidebar-fill, Canvas); font: inherit;
}
[data-wb-local-preview]::backdrop { background: color-mix(in srgb, black 40%, transparent); }
.wb-file-preview-head { display: flex; justify-content: space-between; align-items: center; gap: 12px; }
.wb-file-preview-head h2 { margin: 0; font-size: 15px; line-height: 22px; font-weight: 600; }
[data-wb-local-preview] p { color: var(--dsw-alias-label-secondary); margin: 6px 0 12px; font-size: 13px; }
[data-wb-local-preview] button {
  color: inherit; font: inherit; cursor: pointer; background: transparent;
  border: 1px solid var(--dsw-alias-border-l2); border-radius: 7px;
}
.wb-file-preview-head button { inline-size: 28px; block-size: 28px; padding: 0; }
.wb-file-preview-choose { padding: 5px 10px; }
.wb-file-preview-list { display: flex; gap: 8px; overflow: auto; padding: 4px; margin: 8px -4px 0; list-style: none; }
[data-wb-file-preview-card] {
  display: grid; grid-template-rows: 90px 32px; position: relative;
  flex: 0 0 122px; min-inline-size: 0; border-radius: 11px; overflow: hidden;
  background: var(--dsw-alias-interactive-bg-hover);
  box-shadow: inset 0 0 0 1px var(--dsw-alias-border-l2);
}
[data-wb-file-preview-text] {
  margin: 0; padding: 6px 7px; overflow: hidden; white-space: pre-wrap; overflow-wrap: anywhere;
  color: #252932; background: #fff; font: 5.5px/1.35 ui-monospace, monospace;
}
[data-wb-file-preview-image] { inline-size: 100%; block-size: 100%; object-fit: contain; }
[data-wb-file-preview-fallback] { display: grid; place-items: center; color: var(--dsw-alias-label-secondary); }
[data-wb-file-preview-fallback] svg { inline-size: 30px; block-size: 30px; }
.wb-file-preview-name { display: flex; gap: 5px; align-items: center; min-inline-size: 0; padding: 0 7px; font-size: 12px; }
.wb-file-preview-name svg { flex: none; color: var(--dsw-alias-label-secondary); }
.wb-file-preview-name span { white-space: nowrap; text-overflow: ellipsis; overflow: hidden; }
[data-wb-local-preview] button[data-wb-file-preview-remove] {
  position: absolute; inset: 5px 5px auto auto; inline-size: 23px; block-size: 23px; padding: 0;
  color: var(--dsw-alias-label-primary, CanvasText); background: var(--dsw-specific-sidebar-fill, Canvas);
}
`;
