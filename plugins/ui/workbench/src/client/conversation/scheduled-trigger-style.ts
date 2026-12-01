export const scheduledTriggerStyles = `
[data-wb-scheduled-trigger] {
  display: flex;
  justify-content: flex-end;
  min-inline-size: 0;
}
.wb-scheduled-trigger-stack {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 6px;
  min-inline-size: 0;
  max-inline-size: min(calc(var(--dsh-chat-content-width, 748px) * .702), 88%);
}
.wb-scheduled-trigger-attribution {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 4px 6px;
  max-inline-size: 100%;
  color: var(--dsw-alias-label-secondary);
  font: 13px/18px var(--wb-conversation-font, system-ui, sans-serif);
}
.wb-scheduled-trigger-attribution > svg { flex: none; }
.wb-scheduled-trigger-attribution > time {
  color: var(--dsw-alias-label-tertiary);
  white-space: nowrap;
}
.wb-scheduled-trigger-body {
  min-inline-size: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.wb-scheduled-trigger-body[data-collapsed] {
  max-block-size: 2lh;
  overflow: hidden;
}
.wb-scheduled-trigger-body > [data-wb-scheduled-prompt] + [data-wb-scheduled-prompt] {
  box-shadow: inset 0 1px 0 color-mix(in srgb, currentColor 18%, transparent);
}
.wb-scheduled-trigger-body:not([data-collapsed]) > [data-wb-scheduled-prompt] + [data-wb-scheduled-prompt] {
  padding-block-start: .55em;
  margin-block-start: .55em;
}
[data-wb-scheduled-expand] {
  display: flex;
  align-items: center;
  gap: 5px;
  min-block-size: 24px;
  margin-block-start: 4px;
  padding: 0 3px;
  border: 0;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: .92em;
  cursor: pointer;
}
[data-wb-scheduled-expand]:hover { background: var(--dsw-alias-interactive-bg-hover); }
[data-wb-scheduled-expand]:focus-visible { outline: 2px solid currentColor; outline-offset: 1px; }
[data-wb-scheduled-expand][aria-expanded="true"] > svg { transform: rotate(180deg); }
`;
