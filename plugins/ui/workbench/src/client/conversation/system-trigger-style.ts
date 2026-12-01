export const systemTriggerStyles = `
[data-wb-system-trigger] {
  min-inline-size: 0;
  inline-size: fit-content;
  max-inline-size: 100%;
  font: 13px / 21px var(--wb-conversation-font, system-ui, sans-serif);
  color: var(--dsw-alias-label-secondary);
}
[data-wb-system-trigger].wb-system-trigger-row,
[data-wb-system-trigger] > .wb-system-trigger-row {
  display: flex;
  align-items: baseline;
  gap: 7px;
  min-block-size: 24px;
}
.wb-system-trigger-row > svg {
  align-self: center;
  flex: none;
}
.wb-system-trigger-row > span,
[data-wb-subagent-open] > span {
  min-inline-size: 0;
  overflow-wrap: anywhere;
}
.wb-system-trigger-time {
  flex: none;
  opacity: .83;
  white-space: nowrap;
  font-size: 12px;
}
[data-wb-subagent-open] {
  display: inline-flex;
  align-items: baseline;
  gap: 2px;
  padding: 0;
  max-inline-size: 100%;
  min-inline-size: 0;
  border: 0;
  border-radius: 4px;
  background: none;
  color: inherit;
  font: inherit;
  text-align: start;
  overflow-wrap: anywhere;
  cursor: pointer;
}
[data-wb-subagent-open] > svg {
  align-self: center;
  flex: none;
}
[data-wb-subagent-open]:hover,
[data-wb-subagent-result] > summary:hover {
  color: var(--dsw-alias-label-primary);
}
[data-wb-subagent-result] {
  margin-inline-start: 22px;
}
[data-wb-subagent-result] > summary {
  inline-size: fit-content;
  max-inline-size: 100%;
  border-radius: 4px;
  cursor: pointer;
}
[data-wb-subagent-open]:focus-visible,
[data-wb-subagent-result] > summary:focus-visible {
  outline: 2px solid var(--dsw-alias-label-primary);
  outline-offset: 2px;
}
[data-wb-subagent-result] > p {
  margin: 4px 0 8px;
  color: var(--dsw-alias-label-primary);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
`;
