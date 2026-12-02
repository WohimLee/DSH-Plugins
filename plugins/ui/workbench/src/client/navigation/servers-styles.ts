export const serversStyles = `
.wb-servers {
  --wb-servers-muted: var(--dsw-alias-label-secondary, GrayText);
  --wb-servers-border: var(--dsw-alias-border-primary);
  --wb-servers-hover: var(--dsw-alias-background-hover);
  --wb-servers-focus: var(--dsw-alias-accent-primary, Highlight);
  display: grid;
  grid-template-columns: 164px minmax(0, 1fr);
  height: 100%; min-height: 0; box-sizing: border-box;
  color: var(--dsw-alias-label-primary, CanvasText);
}
html[data-platform="darwin"] .wb-servers { --wb-servers-clearance: var(--dsh-frame-top-clearance, 0px); }
.wb-servers :is(h1, h2, p, dl, dd) { margin: 0; }
.wb-servers h1 { font-size: 20px; line-height: 28px; font-weight: 500; letter-spacing: normal; overflow-wrap: anywhere; }
.wb-servers h2 { font-size: 15px; font-weight: 600; }
.wb-servers :is(p, dl) { font-size: 13px; color: var(--wb-servers-muted); overflow-wrap: anywhere; }
.wb-servers-nav {
  box-sizing: border-box; min-width: 0; min-height: 0; overflow: auto;
  padding: calc(8px + var(--wb-servers-clearance, 0px)) 10px 8px;
  border-inline-end: 1px solid var(--wb-servers-border);
  background-color: var(--dsw-specific-sidebar-fill);
}
.wb-servers-nav > h2 { margin: 0 9px 10px; font-size: 14px; line-height: 20px; }
.wb-servers-nav > p { margin: 19px 9px 5px; font-size: 11px; font-weight: 550; }
.wb-servers .wb-servers-nav > button {
  display: flex; align-items: center; justify-content: flex-start; gap: 9px;
  min-width: 0; width: 100%; min-height: 31px;
  padding: 6px 9px; border-color: transparent; color: var(--wb-servers-muted); background: transparent;
  font-size: 13px; text-align: start; overflow-wrap: anywhere;
}
.wb-servers-nav > button > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wb-servers .wb-servers-nav > button:is(:hover:enabled, [aria-current="page"]) { background: var(--wb-servers-hover); color: inherit; }
.wb-servers-body {
  min-width: 0; min-height: 0; overflow: auto;
  padding: calc(28px + var(--wb-servers-clearance, 0px)) clamp(24px, 4vw, 48px) 24px;
}
.wb-servers-inner { display: grid; gap: 23px; max-width: 960px; margin-inline: auto; }
.wb-servers-header { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 12px 16px; }
.wb-servers-list { display: grid; gap: 10px; min-width: 0; }
.wb-servers-row {
  display: grid; grid-template-columns: minmax(0, 1fr) fit-content(38%) auto; gap: 10px; align-items: center;
  min-width: 0; min-height: 60px; padding: 8px 6px; border: 0; border-block: 1px solid var(--wb-servers-border);
  background: transparent; color: inherit; font: inherit; text-align: start; cursor: pointer;
}
.wb-servers-row:hover { background: var(--wb-servers-hover); }
.wb-servers :is(.wb-servers-row, input):focus-visible { outline: 2px solid var(--wb-servers-focus); outline-offset: -2px; }
.wb-servers-identity { min-width: 0; display: flex; align-items: center; gap: 10px; overflow-wrap: anywhere; }
.wb-servers svg { flex: none; }
.wb-servers-row strong { display: block; font-size: 13px; line-height: 19px; }
.wb-servers-row :is(small, .wb-servers-row-status) { color: var(--wb-servers-muted); font-size: 12px; line-height: 17px; overflow-wrap: anywhere; }
.wb-servers-row-status { justify-self: end; text-align: end; }
.wb-servers-card {
  min-width: 0; display: grid; gap: 12px; padding: 16px; border: 1px solid var(--wb-servers-border);
  border-radius: 10px; background: var(--dsw-alias-background-hover);
}
.wb-servers-fields { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 10rem); gap: 12px; }
.wb-servers-fields label { display: grid; gap: 6px; min-width: 0; font-size: 13px; overflow-wrap: anywhere; }
.wb-servers-fields input {
  min-width: 0; width: 100%; box-sizing: border-box; padding: 7px 10px; font: inherit; color: inherit;
  background: var(--dsw-alias-background-primary, Canvas); border: 1px solid var(--wb-servers-border); border-radius: 7px;
}
.wb-servers-card footer { display: flex; flex-wrap: wrap; gap: 8px; justify-content: flex-end; }
.wb-servers-card dl { display: flex; flex-wrap: wrap; gap: 4px 12px; }
.wb-servers-card dd { color: var(--dsw-alias-label-primary, CanvasText); }
.wb-servers-card button[data-emphasis="true"]:enabled { color: var(--wb-servers-focus); }
@media (max-width: 767px) { .wb-servers-body { padding-inline: 20px; } }
@media (max-width: 720px) {
  .wb-servers { grid-template-columns: 131px minmax(0, 1fr); }
  .wb-servers-nav { padding-inline: 7px; }
  .wb-servers-fields { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 475px) {
  .wb-servers { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto minmax(0, 1fr); }
  .wb-servers-nav {
    display: flex; flex-wrap: wrap; gap: 3px; padding-inline: 9px; padding-block-end: 6px;
    border-inline-end: 0; border-block-end: 1px solid var(--wb-servers-border);
  }
  .wb-servers .wb-servers-nav > button { width: auto; max-width: 100%; gap: 5px; padding-inline: 7px; }
  .wb-servers-nav > h2 { flex-basis: 100%; margin: 0 7px 3px; }
  .wb-servers-nav > p { display: none; }
  .wb-servers-body { padding-block-start: 16px; }
  .wb-servers-row, .wb-servers-identity { gap: 6px; }
}
@media (pointer: coarse) { .wb-servers .wb-servers-nav > button, .wb-servers-body .wb-control { min-height: 44px; } }
`;
