// Scoped to this plugin's own row; no selectors rewrite native notices/messages.
export const styles = `
[data-session-bridge-relay] { display:flex; justify-content:flex-end; min-width:0; }
[data-session-bridge-relay] .sb-relay-stack {
  display:flex; flex-direction:column; align-items:flex-end; gap:6px; min-width:0;
  max-width:min(calc(var(--dsh-chat-content-width, 748px) * .702), 82%);
}
[data-session-bridge-relay] .sb-relay-attribution {
  display:flex; align-items:center; justify-content:flex-end; gap:5px; max-width:100%; min-width:0;
  color:var(--dsw-alias-label-secondary); font-size:var(--dsh-content-font-size-secondary, 13px); line-height:20px;
}
[data-session-bridge-relay] .sb-relay-attribution > svg { flex:none; }
[data-session-bridge-relay] .sb-relay-attribution > span:first-of-type { flex:none; }
[data-session-bridge-relay] [data-relay-source] { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
[data-session-bridge-relay] button { font:inherit; color:inherit; border:0; background:transparent; cursor:pointer; padding:0; }
[data-session-bridge-relay] button:focus-visible { outline:2px solid var(--dsw-alias-label-primary); outline-offset:3px; border-radius:4px; }
[data-session-bridge-relay] .sb-relay-attribution button:hover { text-decoration:underline; }
/* Match the public UserMessageBubble geometry; render text through the public Factory. */
:where([data-session-bridge-relay]) [data-relay-bubble] {
  max-width:100%; min-width:0; box-sizing:border-box; background:var(--dsw-specific-bubble);
  border-radius:var(--dsw-radius-xl); padding:10px 16px;
  font-size:var(--dsh-content-font-size, 14px); line-height:calc(22px + var(--dsh-content-font-delta, 0px));
  color:var(--dsw-alias-label-primary); white-space:pre-wrap; overflow-wrap:anywhere;
}
/* Blue attribution bubble also works without Workbench; use theme aliases only. */
[data-session-bridge-relay] [data-relay-bubble] { background:color-mix(in srgb, var(--dsw-alias-trajectory-accent) 12%, var(--dsw-alias-bg-base)); }
body[data-ds-dark-theme] [data-session-bridge-relay] [data-relay-bubble] { background:color-mix(in srgb, var(--dsw-alias-trajectory-accent) 36%, var(--dsw-alias-bg-base)); }
[data-session-bridge-relay] [data-relay-body] { min-width:0; line-height:inherit; }
[data-session-bridge-relay] [data-relay-body][data-collapsed] { display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:2; overflow:hidden; }
[data-session-bridge-relay] [data-relay-expand] { display:flex; align-items:center; gap:6px; margin-top:12px; min-height:24px; }
[data-session-bridge-relay] .sb-relay-actions { display:flex; justify-content:flex-end; align-items:center; flex-wrap:wrap; gap:8px; max-width:100%; font-size:12px; line-height:20px; color:var(--dsw-alias-label-secondary); }
[data-session-bridge-relay] [data-relay-copy] { display:grid; place-items:center; width:24px; height:24px; border-radius:4px; }
[data-session-bridge-relay] [data-relay-copy]:hover { background:var(--dsw-alias-interactive-bg-hover); }
[data-session-bridge-relay] .sb-relay-copy-field { position:absolute; width:1px; height:1px; padding:0; opacity:0; pointer-events:none; }
@media (max-width:600px) {
  [data-session-bridge-relay] .sb-relay-stack { max-width:92%; }
  [data-session-bridge-relay] .sb-relay-attribution { flex-wrap:wrap; row-gap:0; }
  [data-session-bridge-relay] [data-relay-source] { max-width:100%; }
}
`;
