export const dispatchedChatStyles = `
[data-workbench-dispatched-chats] {
  list-style: none;
  margin: 0;
  padding: 0;
  min-inline-size: 0;
  overflow: clip;
  border: 1px solid var(--dsw-alias-border-primary, #8883);
  border-radius: 12px;
  background: var(--wb-summary-fill);
}
[data-workbench-dispatched-chats] > li + li {
  border-block-start: 1px solid var(--dsw-alias-border-primary, #8883);
}
.wb-dispatched-row {
  display: grid;
  grid-template-columns: 24px minmax(0, 1fr);
  align-items: center;
  gap: 12px;
  inline-size: 100%;
  min-block-size: 60px;
  padding: 10px 14px;
  appearance: none;
  border: none;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  line-height: 20px;
  text-align: start;
}
.wb-dispatched-row:enabled { cursor: pointer; }
.wb-dispatched-row:enabled:hover { background: var(--dsw-alias-background-hover, #8882); }
.wb-dispatched-row:focus-visible { outline: 2px solid var(--dsw-alias-accent-primary); outline-offset: -2px; }
.wb-dispatched-icon { display: grid; place-items: center; color: var(--dsw-alias-label-secondary); }
.wb-dispatched-icon > svg { width: 18px; height: 18px; }
.wb-dispatched-copy { display: grid; gap: 1px; min-inline-size: 0; }
.wb-dispatched-title, .wb-dispatched-status {
  min-inline-size: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.wb-dispatched-title { font-size: 14px; font-weight: 550; }
.wb-dispatched-status { color: var(--dsw-alias-label-secondary); font-size: 13px; }
[data-workbench-dispatched-chats] > li > small { display: block; padding: 0 14px 8px; }
`;
