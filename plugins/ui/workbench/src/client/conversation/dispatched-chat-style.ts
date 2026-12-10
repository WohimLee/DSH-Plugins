export const dispatchedChatStyles = `
[data-workbench-dispatched-chats] {
  list-style: none;
  margin: 0;
  padding: 0;
  min-inline-size: 0;
  overflow: clip;
  border: 1px solid var(--dsw-alias-border-primary, #8883);
  border-radius: 10px;
  background: var(--dsw-specific-bubble, #8881);
}
[data-workbench-dispatched-chats] > li + li {
  border-block-start: 1px solid var(--dsw-alias-border-primary, #8883);
}
.wb-dispatched-row {
  display: grid;
  grid-template-columns: 18px minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px;
  inline-size: 100%;
  min-block-size: 42px;
  padding: 8px 12px;
  appearance: none;
  border: none;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
  text-align: start;
}
.wb-dispatched-row:enabled { cursor: pointer; }
.wb-dispatched-row:enabled:hover { background: var(--dsw-alias-background-hover, #8882); }
.wb-dispatched-row:focus-visible { outline: 2px solid var(--dsw-alias-label-primary); outline-offset: -2px; }
.wb-dispatched-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
.wb-dispatched-status { color: var(--dsw-alias-label-secondary); font-size: 12px; white-space: nowrap; }
.wb-dispatched-row[data-dispatch-status=running] .wb-dispatched-status { color: var(--dsw-alias-label-primary); }
[data-workbench-dispatched-chats] > li > small { display: block; padding: 0 12px 8px; }
`;
