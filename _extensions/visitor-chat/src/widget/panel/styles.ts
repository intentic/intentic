import type { WidgetConfig } from "../../widget-wire.js";

/* THE PANEL'S SHEET, over the tokens the launcher's brought (theme.ts). As a string: the panel is one script a page loads. */

const PLACE = (position: WidgetConfig["position"]): string => {
    const [block, inline] = position.split("-") as ["top" | "bottom", "left" | "right"];
    return `${block}:var(--block-end);${inline}:var(--inline-end)`;
};

const pulled = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23000' stroke-width='2' stroke-linecap='square' stroke-miterlimit='2'%3E%3Cpath d='M9 5 3 11l6 6M3 11h11l6 6v2'/%3E%3C/svg%3E")`;

const shell = (position: WidgetConfig["position"]): string => `
.shell{position:fixed;${PLACE(position)};width:min(400px,calc(100vw - 2*var(--edge)));height:min(690px,calc(100dvh - 2*var(--edge)));--round:20px;--gutter:18px}
.shell.large{width:min(780px,calc(100vw - 2*var(--edge)));height:calc(100dvh - 2*var(--edge))}
.frame{position:absolute;inset:0;border:1px solid var(--line-strong);border-radius:var(--round);background:var(--card);box-shadow:var(--shadow)}
.panel{position:absolute;inset:1px;display:flex;flex-direction:column;overflow:hidden;border-radius:calc(var(--round) - 1px);background:var(--card);outline:none;overscroll-behavior:contain}
.shell.shutting{pointer-events:none}`;

const sky = `
.sky{position:absolute;inset:0 0 auto;height:min(74%,500px);overflow:hidden;pointer-events:none;-webkit-mask-image:linear-gradient(#000 58%,transparent 98%);mask-image:linear-gradient(#000 58%,transparent 98%)}
.sky-art{position:absolute;inset:0;transition:transform 1.1s var(--ease),opacity .9s var(--ease);
background:radial-gradient(90% 46% at 62% 66%,color-mix(in oklab,var(--accent) 34%,transparent),transparent 72%),linear-gradient(180deg,color-mix(in oklab,var(--accent) 5%,var(--card)) 8%,color-mix(in oklab,var(--accent) 22%,var(--card)) 66%)}
.sky-art svg{position:absolute;left:0;bottom:0;width:100%;height:48%}
.ridge-1{fill:color-mix(in oklab,var(--accent) 17%,var(--card))}.ridge-2{fill:color-mix(in oklab,var(--accent) 9%,var(--card))}.ridge-3{fill:color-mix(in oklab,var(--accent) 3%,var(--card))}
:host([data-pictured]) .sky{height:min(88%,600px)}
:host([data-pictured]) .sky-art{background:var(--visitor-chat-scene) 50% 100%/cover no-repeat}
:host([data-pictured]) .sky-art svg{display:none}
:host([data-pictured]) .large .sky{height:min(92%,720px)}:host([data-pictured]) .large .sky-art{bottom:auto;aspect-ratio:4/5}
.dusk{position:absolute;inset:0;opacity:0;background:linear-gradient(180deg,color-mix(in oklab,var(--card) 58%,transparent),color-mix(in oklab,var(--card) 74%,transparent) 11%,var(--card) 40%);transition:opacity .9s var(--ease)}
.talking .sky-art{transform:translateY(-46%)}
.talking .dusk{opacity:1}`;

const head = `
.head{position:absolute;inset:0 0 auto;display:flex;align-items:center;gap:2px;height:56px;padding:0 10px 0 var(--gutter)}
.mark{display:none;flex:none;width:22px;height:22px;margin-right:9px;background:var(--visitor-chat-mark) center/contain no-repeat}
:host([data-marked]) .mark{display:block}
.title{flex:1;min-width:0;overflow:hidden;font-size:15px;font-weight:600;letter-spacing:-.005em;white-space:nowrap;text-overflow:ellipsis}
.head-button{display:grid;flex:none;place-items:center;width:36px;height:36px;border-radius:10px;color:var(--ink);opacity:.72;transition:background-color .15s,opacity .15s}
@media(hover:hover){.head-button:hover{opacity:1;background:var(--wash)}}
.asking{position:absolute;top:50px;right:14px;z-index:3;width:min(270px,calc(100% - 28px));padding:14px;border:1px solid var(--line-strong);border-radius:14px;background:var(--card);box-shadow:var(--shadow);transform-origin:80% 0;animation:open .28s var(--ease)}
.asking p{font-size:14px}
.asking div{display:flex;justify-content:flex-end;gap:6px;margin-top:12px}
.plain,.loud{height:34px;padding:0 13px;border-radius:9px;font-size:13.5px;font-weight:500;line-height:34px}
.plain{color:var(--muted)}.plain:hover{color:var(--ink);background:var(--wash)}
.loud{color:var(--on-accent);background:var(--action);box-shadow:var(--action-shadow)}.loud:hover{filter:brightness(1.06)}`;

const log = `
.middle{position:relative;flex:1;min-height:0}
.log{position:absolute;inset:0;overflow:hidden auto;overscroll-behavior:contain;outline:none;-webkit-mask-image:linear-gradient(transparent 44px,#000 80px);mask-image:linear-gradient(transparent 44px,#000 80px)}
.flow{min-height:100%;overflow:clip}
.column{position:relative;max-width:680px;margin:0 auto;padding:84px calc(var(--gutter) - 8px) 18px var(--gutter)}
.opening{padding-bottom:6px}
.greeting{max-width:15em;font-size:26px;font-weight:500;line-height:1.2;letter-spacing:-.018em;text-wrap:balance;overflow-wrap:anywhere}
.ai-disclosure{max-width:27em;margin-top:10px;font-size:13px;line-height:1.5;color:var(--muted);text-wrap:pretty}
.msg{position:relative;outline:none;margin-top:6px;contain:layout style}
.msg.opens{margin-top:22px}
.msg:focus-visible .hold{outline:2px solid var(--accent-ink);outline-offset:4px;border-radius:8px}
.day{padding:4px 0 16px;font-size:12px;color:var(--subtle);text-align:center}
.who,.tail.writes{display:flex;align-items:center;gap:8px;margin-bottom:6px;font-size:13px;line-height:22px}
.who:empty{display:none}
.face{display:grid;flex:none;place-items:center;width:22px;height:22px;border-radius:7px;color:var(--accent-ink);background:var(--raised)}
.face .glyph{width:14px;height:14px}
.face.person{border-radius:50%}
.name{font-weight:600}
time{font-size:12px;color:var(--subtle);font-variant-numeric:tabular-nums}
.hold{position:relative}
.words{overflow-wrap:anywhere}
.visitor .hold{display:flex;flex-direction:column;align-items:flex-end;padding-left:44px}
.visitor .bubble{max-width:100%;padding:9px 14px;border-radius:16px;background:var(--raised)}
.visitor.ends .bubble{border-bottom-right-radius:5px}
.visitor .words p{white-space:pre-wrap}
.visitor[data-standing=held] .bubble,.visitor[data-standing=failed] .bubble{background:none;box-shadow:inset 0 0 0 1px var(--line-strong)}
.words.long{max-height:19.5em;overflow:hidden;-webkit-mask-image:linear-gradient(#000 70%,transparent);mask-image:linear-gradient(#000 70%,transparent)}
.whole,.word{font-size:12.5px;font-weight:500;color:var(--accent-ink)}
.whole{margin-top:4px}.whole:hover,.word:hover{text-decoration:underline;text-underline-offset:3px}
.meta{display:flex;align-items:center;justify-content:flex-end;gap:5px;min-height:0;font-size:12px;color:var(--subtle)}
.meta:not(:empty){margin-top:4px}
.agent .meta,.person .meta{justify-content:flex-start}
.tick{width:14px;height:14px}.tick.read{color:var(--accent-ink)}
.why{display:flex;align-items:center;gap:6px;min-width:0;color:var(--danger);text-align:right}.why .glyph{width:14px;height:14px}
.meta .word{flex:none;margin-left:5px}
.quoted{display:block;width:100%;margin-bottom:7px;padding-left:10px;border-left:2px solid var(--accent);font-size:13px;line-height:1.4}
.quoted-who{display:block;font-weight:600;font-size:12.5px}
.quoted-line{display:block;overflow:hidden;color:var(--muted);white-space:nowrap;text-overflow:ellipsis}
.found .hold{animation:found 1.4s var(--ease)}
@keyframes found{0%,55%{box-shadow:0 0 0 6px var(--wash);background-color:var(--wash);border-radius:8px}}
.tail{min-height:20px;font-size:13px;color:var(--subtle)}
.tail.waiting,.tail.failed{padding-top:12px}
.tail.failed{color:var(--danger)}
.tail.writes{margin-top:22px;color:var(--ink)}
.tail.writes.run{margin-top:10px}
.dots{display:flex;align-items:center;gap:4px;height:22px}
.dots i{width:5px;height:5px;background:var(--subtle);transform:rotate(45deg);animation:beat 1.2s ease-in-out infinite}
.dots i:nth-child(2){animation-delay:.15s}.dots i:nth-child(3){animation-delay:.3s}
@keyframes beat{0%,60%,100%{opacity:.35;transform:rotate(45deg) scale(.86)}30%{opacity:1;transform:rotate(45deg) scale(1.12)}}
.jump{position:absolute;bottom:12px;left:50%;display:flex;align-items:center;justify-content:center;gap:6px;min-width:36px;height:36px;padding:0 10px;margin-left:-18px;border:1px solid var(--line-strong);border-radius:18px;font-size:13px;font-weight:600;background:var(--card);box-shadow:var(--shadow);animation:open .25s var(--ease)}
.jump .glyph{width:16px;height:16px}.jump span:empty{display:none}
.jump.news{color:var(--on-accent);border-color:transparent;background:var(--action)}`;

// Thin, and there from the start: a column that narrows as it fills moves everything in it.
const bars = `
.log{scrollbar-gutter:stable}
::-webkit-scrollbar{width:8px;height:8px}
::-webkit-scrollbar-thumb{border:2px solid transparent;border-radius:4px;background:var(--line-strong) content-box}
::-webkit-scrollbar-thumb:hover{background-color:var(--subtle)}
@supports not selector(::-webkit-scrollbar){.log,.code pre,.table,textarea{scrollbar-width:thin;scrollbar-color:var(--line-strong) transparent}}
@media(pointer:coarse){.log{scrollbar-gutter:auto;scrollbar-width:none}.column{padding-right:var(--gutter)}}`;

const prose = `
.words>*+*{margin-top:.7em}
.words h3{font-size:16px;font-weight:600;line-height:1.35}.words h4{font-size:14.5px;font-weight:600}
.words *+h3,.words *+h4{margin-top:1.1em}
.words a{color:var(--accent-ink);text-decoration:underline;text-decoration-color:color-mix(in oklab,var(--accent-ink) 40%,transparent);text-underline-offset:3px}
.words a:hover{text-decoration-color:currentColor}
.words strong{font-weight:600}
.words ul,.words ol{padding-left:1.35em}
.words li+li,.words li>ul,.words li>ol{margin-top:.3em}
.words li::marker{color:var(--subtle)}
.words .task{list-style:none;position:relative}
.words .task::before{content:"";position:absolute;left:-1.25em;top:.38em;width:.75em;height:.75em;border:1.5px solid var(--subtle);border-radius:2px}
.words .task.done::before{border-color:var(--accent);background:var(--accent)}
.words blockquote{padding-left:12px;border-left:2px solid var(--line-strong);color:var(--muted)}
.words hr{height:1px;border:0;background:var(--line-strong)}
.words :not(pre)>code{padding:.12em .36em;border-radius:5px;font:.88em var(--mono);background:var(--well);box-shadow:inset 0 0 0 1px var(--line)}
.words .short{white-space:nowrap}
.visitor .words :not(pre)>code{background:var(--wash);box-shadow:none}
.code{position:relative;overflow:hidden;border:1px solid var(--line);border-radius:10px;background:var(--well)}
.code figcaption{display:flex;align-items:center;justify-content:space-between;height:32px;padding:0 4px 0 12px;font-size:12px;color:var(--subtle)}
.code.bare figcaption{position:absolute;top:0;right:0;padding:0 4px}.code.bare pre{padding:10px 40px 10px 12px}
.code pre{padding:2px 12px 12px;overflow-x:auto;font:12.5px/1.55 var(--mono);tab-size:4}
.code-copy{display:grid;place-items:center;width:28px;height:28px;border-radius:7px}
.code-copy:hover{color:var(--ink);background:var(--wash)}.code-copy .glyph{width:15px;height:15px}
.code-copy .glyph+.glyph,.act .glyph+.glyph,.done>.glyph:first-child{display:none}.done>.glyph+.glyph{display:block!important}
.table{overflow-x:auto;border:1px solid var(--line);border-radius:10px}
table{width:100%;border-collapse:collapse;font-size:13px;line-height:1.45}
th,td{padding:7px 11px;text-align:left;vertical-align:top}th{font-weight:600;white-space:nowrap}
tbody tr{border-top:1px solid var(--line)}`;

const files = `
.files{display:flex;flex-direction:column;align-items:flex-start;gap:6px;max-width:100%}.files:empty{display:none}
.visitor .files{align-items:flex-end}
.bubble:not([hidden])+.files:not(:empty){margin-top:6px}
.files.many{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));width:min(100%,280px)}
.files.many .picture{aspect-ratio:1}.files.many .file,.files.many .player{grid-column:1/-1;width:100%}
.picture{position:relative;display:block;overflow:hidden;border-radius:14px;background:var(--well);cursor:zoom-in}
.picture img{display:block;width:100%;height:100%;object-fit:cover;opacity:0;transition:opacity .3s}
.picture.there img{opacity:1}.picture.lifted{visibility:hidden}
.picture::after{content:"";position:absolute;inset:0;border-radius:inherit;box-shadow:inset 0 0 0 1px var(--line)}
.player{display:block;width:min(100%,300px);border-radius:12px}
.file,.tray-file{display:flex;align-items:center;gap:10px;min-width:0;max-width:min(100%,280px);padding:8px 12px 8px 8px;border:1px solid var(--line);border-radius:12px;background:var(--well)}
@media(hover:hover){.file:not(:disabled):hover{border-color:var(--line-strong)}}
.file-mark{position:relative;display:grid;flex:none;place-items:center;width:36px;height:36px;border-radius:8px;color:var(--accent-ink);background:var(--raised)}
.file:disabled .file-mark{color:var(--subtle)}
.file-words{flex:1;min-width:0;font-size:13.5px;line-height:1.35}
.file-name{display:block;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.file-size{display:block;margin-top:1px;font-size:12px;color:var(--subtle);font-variant-numeric:tabular-nums}
.file-save{width:16px;height:16px;color:var(--subtle)}.saving .file-save{animation:beat-plain 1s ease-in-out infinite}
@keyframes beat-plain{50%{opacity:.3}}
.wrong .file-size,.wrong .file-mark{color:var(--danger)}
.ring{position:absolute;inset:0;z-index:1;width:30px;height:30px;margin:auto;stroke-width:3;opacity:0;transform:rotate(-90deg);transition:opacity .25s}
.going .ring{opacity:1}
.ring .track{stroke:rgb(255 255 255/.28)}.ring .done{stroke:#fff;stroke-linecap:butt;stroke-dasharray:94.25;stroke-dashoffset:var(--left,94.25);transition:stroke-dashoffset .5s linear}
.going .file-mark>.glyph:first-child{opacity:0}.file-mark .track{stroke:var(--line-strong)}.file-mark .ring .done{stroke:var(--accent-ink)}
.going>img{filter:brightness(.62)}
.worn{display:flex;flex-wrap:wrap;gap:4px}.worn:not(:empty){margin-top:6px}
.reaction{display:flex;align-items:center;gap:4px;height:26px;padding:0 8px;border-radius:13px;font-size:14px;line-height:1;background:var(--raised);box-shadow:inset 0 0 0 1px var(--line)}
.reaction span{font-size:12px;font-weight:600}
.reaction.mine{background:color-mix(in oklab,var(--accent) 20%,var(--card));box-shadow:inset 0 0 0 1px color-mix(in oklab,var(--accent) 55%,transparent)}
.reaction.fresh{animation:pop .4s var(--ease)}
@keyframes pop{from{opacity:0;transform:scale(.4)}60%{transform:scale(1.12)}}`;

const actions = `
.bar{position:absolute;top:-34px;right:0;z-index:2;display:flex;align-items:center;gap:1px;height:36px;padding:0 3px;border:1px solid var(--line-strong);border-radius:11px;background:var(--card);box-shadow:0 .4rem 1.2rem -.4rem rgb(2 4 10/.5);animation:open .18s var(--ease)}
.bar::after{content:"";position:absolute;inset:auto 0 -10px;height:10px}
.emojis,.acts{display:flex;gap:1px}
.emoji,.act{display:grid;place-items:center;width:28px;height:28px;border-radius:8px}
.emoji{font-size:16px;line-height:1;transition:transform .15s var(--ease)}
.act{color:var(--muted)}.act .glyph{width:16px;height:16px}
.emoji:hover,.act:hover{background:var(--wash)}.act:hover{color:var(--ink)}.emoji:hover{transform:scale(1.14)}
.rare{display:none}.bar.wide .rare{display:grid}.bar.wide .acts{display:none}
.bar.quiet .emojis,.bar.quiet>.act{display:none}
.sheet{position:absolute;inset:0;z-index:4;display:flex;align-items:flex-end;background:rgb(4 6 12/.5);animation:dim .2s}
.sheet-card{width:100%;padding:12px 10px max(12px,env(safe-area-inset-bottom));border-radius:18px 18px 0 0;background:var(--card);box-shadow:inset 0 1px 0 var(--line-strong);animation:up .34s var(--ease)}
.sheet-emojis{display:flex;justify-content:space-between;padding:2px 4px 10px}
.sheet .emoji{width:40px;height:40px;font-size:24px}
.sheet-row{display:flex;align-items:center;gap:14px;width:100%;height:50px;padding:0 12px;border-radius:12px;font-size:16px}
.sheet-row:active{background:var(--wash)}.sheet-row .glyph{color:var(--muted)}
@keyframes dim{from{opacity:0}}@keyframes up{from{transform:translateY(100%)}}
.msg::before{content:"";position:absolute;top:50%;left:0;width:20px;height:20px;margin-top:-10px;opacity:var(--pull,0);transform:scale(calc(.6 + .4*var(--pull,0)));background:var(--accent-ink);-webkit-mask:${pulled} center/contain no-repeat;mask:${pulled} center/contain no-repeat;pointer-events:none}
@media(pointer:coarse){.msg{touch-action:pan-y;-webkit-touch-callout:none;user-select:none;-webkit-user-select:none}}
.viewer{position:fixed;inset:0;z-index:5;display:grid;place-items:center;padding:64px 16px 24px;color:#f3ede2;outline:none}
.viewer-ground{position:absolute;inset:0;background:rgb(6 8 14/.92)}
.viewer-picture{position:relative;max-width:100%;max-height:100%;width:auto;height:auto;object-fit:contain;cursor:zoom-out;min-height:0}
.viewer-bar{position:absolute;inset:0 0 auto;display:flex;align-items:center;gap:4px;height:56px;padding:0 12px 0 20px}
.viewer-name{flex:1;min-width:0;overflow:hidden;font-size:14px;white-space:nowrap;text-overflow:ellipsis}
.viewer .head-button,.viewer-step{color:inherit}.viewer .head-button:hover,.viewer-step:hover{background:rgb(255 255 255/.12)}
.viewer-step{position:absolute;top:50%;display:grid;place-items:center;width:44px;height:44px;margin-top:-22px;border-radius:50%;background:rgb(6 8 14/.55)}
.before{left:12px}.after{right:12px}`;

const foot = `
.foot{position:relative;width:100%;max-width:716px;margin:0 auto;padding:0 12px max(9px,env(safe-area-inset-bottom))}
.gate{margin-bottom:8px;padding:12px 14px;border:1px solid var(--line-strong);border-radius:14px;background:var(--card);font-size:13.5px;animation:open .28s var(--ease)}
.gate ::slotted(*){display:block;margin-top:10px;color-scheme:normal}
.offline,.problem{padding:0 6px 8px;font-size:13px;color:var(--muted)}
.problem{color:var(--danger)}
.well{border:1px solid var(--line-strong);border-radius:16px;background:var(--visitor-chat-ridges,none) 50% 100%/100% auto no-repeat var(--well);transition:border-color .15s,box-shadow .15s}
.well:focus-within{border-color:color-mix(in oklab,var(--accent) 60%,var(--line-strong));box-shadow:0 0 0 3px color-mix(in oklab,var(--accent) 16%,transparent)}
.row{display:flex;align-items:flex-end;padding:5px}
textarea,input{all:unset;box-sizing:border-box;font:inherit;color:var(--ink);cursor:text;-webkit-text-fill-color:currentColor}
textarea::placeholder,input::placeholder{color:var(--subtle);opacity:1}
textarea{flex:1;min-width:0;max-height:168px;padding:7px 4px;overflow-y:auto;line-height:22px;white-space:pre-wrap;overflow-wrap:anywhere}
.attach{display:grid;flex:none;place-items:center;width:36px;height:36px;border-radius:10px;color:var(--muted);transition:color .15s,background-color .15s}
@media(hover:hover){.attach:hover{color:var(--ink);background:var(--wash)}}
.send-seat{position:relative;flex:none;width:36px;height:36px}
.send,.disc{display:grid;place-items:center;width:36px;height:36px;border-radius:11px;color:var(--on-accent);background:var(--action);box-shadow:var(--action-shadow)}
.send{transition:opacity .2s,filter .15s,transform .2s var(--ease)}
.send:disabled{color:var(--subtle);background:var(--wash);box-shadow:none}
.send:not(:disabled):active{transform:scale(.92)}
@media(hover:hover){.send:not(:disabled):hover{filter:brightness(1.07)}}
.disc{position:absolute;inset:0;opacity:0;pointer-events:none}.disc .glyph{width:16px;height:16px}
.name-row{padding:9px 14px 8px;border-bottom:1px solid var(--line)}.name-row input{width:100%}
.about{display:flex;align-items:center;gap:10px;padding:8px 6px 8px 14px;border-bottom:1px solid var(--line);font-size:13px;line-height:1.4;animation:open .22s var(--ease)}
.about>.glyph{width:16px;height:16px;color:var(--accent-ink)}
.about-words{flex:1;min-width:0}
.about-close{display:grid;flex:none;place-items:center;width:30px;height:30px;border-radius:8px;color:var(--subtle)}.about-close:hover{color:var(--ink)}.about-close .glyph{width:14px;height:14px}
.tray{display:flex;flex-wrap:wrap;gap:8px;padding:10px 10px 4px}
.tray-picture{position:relative;width:60px;height:60px;border-radius:11px;background:var(--raised);animation:open .22s var(--ease)}
.tray-picture img{width:100%;height:100%;border-radius:inherit;object-fit:cover}
.tray-file{position:relative;max-width:210px;padding-right:24px;background:var(--card);animation:open .22s var(--ease)}
.tray-remove{position:absolute;top:-6px;right:-6px;z-index:1;display:grid;place-items:center;width:22px;height:22px;border-radius:50%;color:var(--card);background:var(--ink);box-shadow:0 0 0 2px var(--well)}
.tray-remove .glyph{width:10px;height:10px;stroke-width:3}
.maker{display:block;width:max-content;margin:8px auto 0;font-size:11.5px;line-height:1;color:var(--subtle);text-decoration:none}
.maker:hover{color:var(--ink)}
.drop{position:absolute;inset:8px;z-index:5;display:grid;place-items:center;border:2px dashed var(--accent);border-radius:14px;background:color-mix(in oklab,var(--card) 88%,transparent);font-size:16px;font-weight:500;pointer-events:none}
@keyframes open{from{opacity:0;transform:translateY(4px) scale(.97)}}`;

const phone = `
@media(max-width:520px){
.shell,.shell.large{inset:var(--seen-top,0px) 0 auto;width:100%;height:var(--seen-height,100dvh);--round:0px}
.frame{border:0}.panel{inset:0}
.head-button.size{display:none}
.head-button{width:42px;height:42px}
textarea,input{font-size:16px}
.foot{padding-inline:10px}}
@media(prefers-reduced-motion:reduce){.shell *{animation-duration:.01ms!important;transition-duration:.01ms!important}.dots i{animation:none;opacity:.7}}`;

export const panelStyles = (position: WidgetConfig["position"]): string => [shell(position), sky, head, log, bars, prose, files, actions, foot, phone].join("");
