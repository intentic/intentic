import type { WidgetConfig } from "../widget-wire.js";
import { tokens } from "./theme.js";

/* THE BUTTON'S SHEET, with the tokens the panel's own (panel/styles.ts) is drawn from too. As a string: the embed is one
   script a page loads, and nothing else it could fail to. */

export const launcherStyles = (config: Pick<WidgetConfig, "accent" | "position">): string => {
    const [block, inline] = config.position.split("-") as ["top" | "bottom", "left" | "right"];
    return `${tokens(config)}
:host{--edge:20px;--block-end:max(var(--edge),env(safe-area-inset-${block}));--inline-end:max(var(--edge),env(safe-area-inset-${inline}))}
.launcher{position:fixed;${block}:var(--block-end);${inline}:var(--inline-end);display:grid;place-items:center;width:56px;height:56px;border-radius:50%;
color:var(--on-accent);background:var(--action);box-shadow:var(--action-shadow),0 .5rem 1.75rem -.375rem rgb(2 4 10/.55),0 0 0 1px rgb(2 4 10/.12);
transition:transform .35s var(--ease),filter .2s;animation:arrive .5s var(--ease) both}
.launcher>.glyph{width:24px;height:24px;transition:transform .35s var(--ease)}
.launcher.away{visibility:hidden;transition:none}
@media(hover:hover){.launcher:hover{transform:translateY(-2px);filter:brightness(1.06)}.launcher:hover>.glyph{transform:scale(1.08)}}
.launcher:active{transform:scale(.94)}
.launcher.coming>.glyph{animation:coming 1s ease-in-out infinite}
.count{position:absolute;top:-3px;${inline === "right" ? "right" : "left"}:-3px;display:grid;place-items:center;min-width:21px;height:21px;padding:0 6px;border-radius:11px;
font-size:12px;font-weight:600;line-height:1;font-variant-numeric:tabular-nums;color:var(--card);background:var(--ink);box-shadow:0 0 0 2px var(--card);animation:arrive .4s var(--ease) both}
.peek{position:fixed;${block}:calc(var(--block-end) + 68px);${inline}:var(--inline-end);display:flex;align-items:flex-start;width:max-content;max-width:min(300px,calc(100vw - 2*var(--edge)));
border:1px solid var(--line-strong);border-radius:14px;background:var(--card);box-shadow:var(--shadow);transform-origin:${inline} ${block === "bottom" ? "bottom" : "top"};animation:peek .45s var(--ease) both}
.peek-open{flex:1;min-width:0;padding:11px 2px 12px 14px}
.peek-who{display:block;font-size:12px;color:var(--subtle)}
.peek-text{display:-webkit-box;margin-top:2px;overflow:hidden;font-size:14px;line-height:1.45;overflow-wrap:anywhere;-webkit-box-orient:vertical;-webkit-line-clamp:3}
.peek-close{display:grid;flex:none;place-items:center;width:34px;height:34px;margin:2px 2px 0 0;color:var(--subtle)}
.peek-close .glyph{width:14px;height:14px}
.peek-close:hover{color:var(--ink)}
@keyframes arrive{from{opacity:0;transform:scale(.6)}}
@keyframes peek{from{opacity:0;transform:translateY(${block === "bottom" ? "" : "-"}10px) scale(.96)}}
@keyframes coming{50%{opacity:.45}}
@media(prefers-reduced-motion:reduce){*,*::before,*::after{animation-duration:.01ms!important;transition-duration:.01ms!important}}
@media print{:host{display:none}}`;
};
