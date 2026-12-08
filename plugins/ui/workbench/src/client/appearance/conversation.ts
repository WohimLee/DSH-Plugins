export const conversationStyles = `
/* Workbench zoom scales this baseline independently of the host's text size. */
html[data-dsh-workbench] [data-conversation-content] {
  --wb-conversation-font: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  --wb-conversation-mono: ui-monospace, "SFMono-Regular", "SF Mono", Menlo, Consolas, "Liberation Mono", monospace;
  --wb-message-size: 14px;
  --wb-message-leading: 22.75px;
}
[data-conversation-content] [data-chat-flow-kind="assistant-step"] {
  --dsw-font-markdown-base: var(--wb-message-size) / var(--wb-message-leading) var(--wb-conversation-font);
  --dsw-font-markdown-code-block: 12px / 20px var(--wb-conversation-mono);
  --dsw-font-markdown-h1: 600 calc(var(--wb-message-size) + 5px) / 1.4 var(--wb-conversation-font);
  --dsw-font-markdown-h2: 600 calc(var(--wb-message-size) + 3px) / 1.4 var(--wb-conversation-font);
  --dsw-font-markdown-h3: 600 calc(var(--wb-message-size) + 1px) / 1.4 var(--wb-conversation-font);
  --dsw-font-markdown-h4: 600 var(--wb-message-size) / var(--wb-message-leading) var(--wb-conversation-font);
  --dsw-font-markdown-base-strong: var(--dsw-font-markdown-h4);
  --wb-table-size: 12px;
  --wb-table-leading: 23px;
  --dsw-font-markdown-table: var(--wb-table-size) / var(--wb-table-leading) var(--wb-conversation-font);
  --dsw-font-markdown-table-head: 600 var(--wb-table-size) / var(--wb-table-leading) var(--wb-conversation-font);
}
[data-conversation-content] [data-message-bubble] {
  font-family: var(--wb-conversation-font);
  font-size: var(--wb-message-size);
  line-height: var(--wb-message-leading);
}
[data-conversation-content] [data-chat-flow-kind="assistant-step"] :not(pre) > code {
  font-family: var(--wb-conversation-mono);
  font-size: 12.25px;
}
[data-conversation-content] [data-chat-flow-kind="assistant-step"] [data-code-block-content] {
  /* The host Markdown pre rule reads the code family separately. */
  --ds-font-family-code: var(--wb-conversation-mono);
}
/* On rc.5 only completed timing labels have nested duration spans. */
html[data-dsh-workbench] [data-conversation-content] [data-turn-process]:is([data-has-duration], :has(> span > span)) {
  font-family: var(--wb-conversation-font);
  font-size: 14px;
}
html[data-dsh-workbench] [data-conversation-content] [data-turn-process] > span > span { font-family: inherit; }
html[data-dsh-workbench] [data-conversation-content] [data-step-process] button[data-process-activity] {
  font-family: var(--wb-conversation-font);
  font-size: 14px;
  font-weight: 430;
}
html[data-dsh-workbench] body[data-ds-dark-theme] [data-conversation-content] [data-message-bubble] {
  --dsw-specific-bubble: var(--dsw-static-blue-900);
}
[data-conversation-content] [data-chat-flow-kind="assistant-step"] p:has(+ p):not([data-markdown-variant="compact"] p) {
  margin-block-end: 0.85em;
}
[data-conversation-content] [data-chat-flow-kind="assistant-step"] p + p:not([data-markdown-variant="compact"] p) {
  margin-block-start: 0.85em;
}

/* Keep the native terminal failure diagnostic below the title and message. */
html[data-dsh-workbench] [data-conversation-content] [data-chat-flow-kind="turn-error"] [role="status"] > code {
  font-size: 11px;
  line-height: 16px;
}

/* An answer admitted as a conversation input uses the normal user surface. */
[data-wb-late-question-reply] {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  min-inline-size: 0;
  color: var(--dsw-alias-label-secondary);
}
[data-wb-late-question-reply] > [data-message-bubble] {
  min-inline-size: 0;
  max-inline-size: min(calc(var(--dsh-chat-content-width, 748px) * .702), 88%);
}
[data-wb-late-question-reply] .wb-question-reply-body { margin: 0; }
[data-wb-late-question-reply] [data-wb-question-prompt] {
  color: color-mix(in srgb, currentColor 80%, transparent);
}
[data-wb-late-question-reply] [data-wb-question-answer] { color: inherit; }
[data-wb-late-question-reply] .wb-question-reply-actions { justify-content: flex-end; }

[data-wb-question-reply] {
  min-inline-size: 0;
  text-align: start;
  font-family: var(--wb-conversation-font, system-ui, sans-serif);
  font-size: 13px;
  line-height: 21px;
  color: var(--dsw-alias-label-secondary);
  background: transparent;
}
[data-wb-question-reply] > summary {
  display: flex;
  align-items: center;
  gap: 6px;
  inline-size: fit-content;
  max-inline-size: 100%;
  min-block-size: 24px;
  cursor: pointer;
  list-style: none;
  border-radius: 4px;
}
[data-wb-question-reply] > summary::-webkit-details-marker { display: none; }
[data-wb-question-reply] > summary > svg { flex: none; }
[data-wb-question-reply][open] .wb-question-reply-chevron { transform: rotate(90deg); }
[data-wb-question-reply] > summary:hover { color: var(--dsw-alias-label-primary); }
:is([data-wb-question-reply], [data-wb-late-question-reply]) :is(summary, button):focus-visible {
  outline: 2px solid var(--dsw-alias-label-primary);
  outline-offset: 2px;
}
.wb-question-reply-body {
  margin: 6px 0 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.wb-question-reply-body > div + div { margin-block-start: 12px; }
[data-wb-question-answer] { color: var(--dsw-alias-label-primary); }
dd[data-wb-question-answer] { margin: 4px 0 0; }
.wb-question-reply-copy-field {
  position: absolute;
  inline-size: 1px;
  block-size: 1px;
  padding: 0;
  opacity: 0;
  pointer-events: none;
}
.wb-question-reply-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  margin-block-start: 4px;
  font-size: 12px;
}
.wb-question-reply-actions > button {
  display: grid;
  place-items: center;
  inline-size: 24px;
  block-size: 24px;
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: inherit;
  cursor: pointer;
}
.wb-question-reply-actions > button:hover { background: var(--dsw-alias-interactive-bg-hover); }

/* The native draft, placeholder and mirror inherit typography from the card. */
@media (pointer: fine) {
  html[data-dsh-workbench] [data-composer-card] {
    font-size: 13.5px;
    line-height: 24px;
  }
}

/* Scope the question layout to the generic host card. The plan-review card
   and normal composer have separate surfaces. */
html[data-dsh-workbench] [data-question-key] > section {
  container: wb-question / inline-size;
  box-shadow: inset 0 0 0 1px var(--dsw-alias-border-l2-darkmode-thin);
}
html[data-dsh-workbench] [data-question-key] > section > header:has(+ [data-question-scroll]) {
  padding-block-start: 16px;
}
html[data-dsh-workbench] [data-question-key] [data-question-scroll] > div:has(> h2:first-child) {
  margin-block-start: 2px;
}
html[data-dsh-workbench] [data-question-key] > section > header h2,
html[data-dsh-workbench] [data-question-key] [data-question-scroll] > div > h2:first-child {
  font-size: 13px;
  line-height: 20px;
}
html[data-dsh-workbench] [data-question-key] [data-option-line] > span:first-child,
html[data-dsh-workbench] [data-question-key] [data-option-description] {
  font-size: 13px;
  line-height: 18px;
}
html[data-dsh-workbench] [data-question-key] [data-option-row] > button[role="radio"] > span:first-child {
  background: color-mix(in srgb, var(--dsw-alias-label-primary) 7%, transparent);
  border: 1px solid var(--dsw-alias-border-l2);
  color: var(--dsw-alias-label-secondary);
  font-variant-numeric: tabular-nums;
  line-height: 1;
}
html[data-dsh-workbench] [data-question-key] [data-option-row]:has(> button[role="radio"][aria-checked="true"]) {
  border-color: transparent;
}
/* Checked and hovered rows share the native neutral fill. A check tells them
   apart without inverting the shortcut or overriding the host focus ring. */
html[data-dsh-workbench] [data-question-key] [data-option-row] > button[role="radio"]::after {
  content: '';
  visibility: hidden;
  flex: none;
  inline-size: 6px;
  block-size: 10px;
  margin: 2px 2px 0 0;
  border: solid var(--dsw-alias-label-secondary);
  border-width: 0 1.5px 1.5px 0;
  transform: rotate(45deg);
}
html[data-dsh-workbench] [data-question-key] [data-option-row] > button[role="radio"][aria-checked="true"]::after {
  visibility: visible;
}
html[data-dsh-workbench] [data-question-key] [data-option-line] > span + span {
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  padding-inline: 0;
  font-weight: 500;
}
html[data-dsh-workbench] [data-question-key] [data-option-description] {
  color: var(--dsw-alias-label-secondary);
}
html[data-dsh-workbench] [data-question-key] [data-option-row] > button > span:has(> [data-option-line]) {
  column-gap: 8px;
}
html[data-dsh-workbench] [data-question-key] [data-wb-single-question-pager] { display: none; }

/* Keep the host controls and tab order. The grid shares one row between its
   inline answer field and actions, including when pagination is visible. */
html[data-dsh-workbench] [data-question-key] [data-question-scroll] div:has(> textarea) > :is(textarea, [aria-hidden="true"]) {
  font-size: 13px;
  line-height: 20px;
}
html[data-dsh-workbench] [data-question-key] > section > footer > div:last-child:has(> button + button) {
  gap: 6px;
  > button {
    block-size: 28px;
    min-block-size: 28px;
    padding-inline: 10px;
    border-radius: 999px;
    font-size: 13px;
    line-height: 18px;
  }
  > button:last-child:disabled {
    background: transparent;
    border: 1px solid var(--dsw-alias-border-l2);
    color: var(--dsw-alias-label-tertiary);
    opacity: 1;
  }
}
html[data-dsh-workbench] [data-question-key] > section:has(> [data-question-scroll] > :is([role="radiogroup"], [role="group"]) > div > div > textarea):has(> footer > div:last-child > button + button) {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  grid-auto-rows: max-content;
  grid-auto-flow: row dense;
  column-gap: 6px;
  padding: 0 14px 12px;
  overflow: auto;

  > header {
    grid-column: 1 / -1;
    padding: 12px 2px 6px;
  }
  > [data-question-scroll], > [data-question-scroll] > :is([role="radiogroup"], [role="group"]), > footer {
    display: contents;
  }
  > [data-question-scroll] > :not(:is([role="radiogroup"], [role="group"])) {
    grid-column: 1 / -1;
    margin-inline: 2px;
    margin-block-end: 6px;
  }
  [data-option-row] {
    grid-column: 1 / -1;
    min-block-size: 34px;
    > button:is([role="radio"], [role="checkbox"]) {
      min-block-size: 34px;
      padding-block: 5px;
    }
  }
  > [data-question-scroll] > :is([role="radiogroup"], [role="group"]) > div:has(> div > textarea) {
    grid-column: 1;
    align-items: center;
    min-inline-size: 0;
    min-block-size: 32px;
    padding: 4px 6px;
    margin-block-start: 4px;
  }
  > footer > :is(div:first-child, [role="status"]) {
    grid-column: 1 / -1;
    justify-self: start;
  }
  > footer > [role="status"]:empty { display: none; }
  > footer > div:last-child:has(> button + button) {
    grid-column: 2;
    align-self: center;
    margin-block-start: 4px;
  }

  @container wb-question (width < 28rem) {
    > [data-question-scroll] > :is([role="radiogroup"], [role="group"]) > div:has(> div > textarea),
    > footer > div:last-child:has(> button + button) { grid-column: 1 / -1; }
    > footer > div:last-child:has(> button + button) { justify-self: end; }
  }
}
@container wb-question (width < 64rem) {
  html[data-dsh-workbench] [data-question-key] [data-option-row] > button > span:has(> [data-option-line]) {
    flex-direction: column;
    align-items: flex-start;
  }
}
@media (max-width: 720px) {
  html[data-dsh-workbench] [data-question-key] > section > header:has(+ [data-question-scroll]) {
    padding-block-start: 10px;
  }
}

html[data-dsh-workbench] [data-changed-files] {
  /* The single-file header is the trigger inside a native HoverCard. */
  & > button:not([aria-expanded]),
  &[data-single] > span > button {
    height: 65px;

    & > span:nth-child(2) > span:first-child { font-size: 14px; }
    & > span:nth-child(2) > span:last-child { font-size: 13px; line-height: 18px; }
  }

  & > ul button { font-size: 13px; line-height: 22px; }
  & > ul button > span:first-child,
  & > button[aria-expanded] { font-size: 14px; }
}

html[data-dsh-workbench] [data-changes-hover-preview] [data-review-view] {
  font-size: 12px;
}

[data-slot="conversation.session.header"] nav :is(button, span) {
  font-size: 13px;
  line-height: 18px;
}

/* Use the host title, window-drag region and view controls. The rule only
   applies once a Session has views, so the blank composer keeps its layout. */
html[data-dsh-workbench] header[data-window-drag]:has([data-conversation-tabs]) {
  --wb-session-title-height: 36px;
  --wb-session-header-start: 20px;
  --wb-session-header-end: 28px;
  grid-template-rows: minmax(var(--wb-session-title-height), auto) auto;
  min-height: 0;
  padding: 0 var(--wb-session-header-end) 0 var(--wb-session-header-start);
}
html[data-dsh-workbench][data-platform="darwin"] header[data-window-drag]:has([data-conversation-tabs]) {
  --wb-session-title-height: max(36px, var(--dsh-frame-top-clearance, 0px));
}
[data-slot="conversation.session.header"] div:has(> [data-conversation-tabs]) {
  margin-block-start: 0;
  align-items: center;
  gap: 0 20px;
  min-height: 37px;
}
[data-slot="conversation.session.header"] div:has(> [data-conversation-tabs])::before {
  content: '';
  position: absolute;
  inset: 0 calc(-1 * var(--wb-session-header-end)) auto calc(-1 * var(--wb-session-header-start));
  border-block-start: 1px solid var(--dsw-alias-border-l3);
  pointer-events: none;
}
[data-conversation-tabs][role="tablist"] {
  min-height: 37px;
  gap: 0 20px;
}
[data-conversation-tabs] > [role="tab"] {
  min-height: 37px;
  margin-block-start: 0;
  padding-block: 9px;
}
[data-slot="conversation.session.header"] div:has(> [data-conversation-tabs]) button[aria-haspopup="menu"] {
  margin-block-start: 0;
}
/* The preset is a static titled label in this slot. Sibling action buttons retain their chrome. */
[data-slot="conversation.session.header.actions"] > span[title]:has(> svg) {
  background: transparent;
  color: var(--dsw-alias-label-caption);
}
`;
