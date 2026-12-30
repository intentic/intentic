// What a page the agent shows in the chat is sealed and styled with, spelled once for both places that draw one: the
// daemon's headless check (agent/pages/page-check.ts), which lays the page out the way the chat will, and the chat's
// own frame (the editor's chat/transcript/pages). A page runs its scripts in a frame with an opaque origin and no
// network: the policy below is the whole of what it may load, and the bootstrap is the whole of what it may say.
import { parseJsonOr } from "@intentic/base/json";
import { z } from "zod";

// Everything a sealed page may load is already inside it: its own inline scripts and styles, and pictures, fonts and
// media carried in as data. Nothing reaches the network, another frame, or a form target. The one exception is the
// video and audio files the page named on disk when it was shown (PAGE_MEDIA below): too large to carry, they stream
// from the sandbox, and the chat opens `media-src` to exactly those addresses, one by one, for that page alone.
export const sealedPagePolicy = (media: readonly string[] = []): string =>
    [
        `default-src 'none'`,
        // Inline only, which is every script a sealed document can hold. Eval gives nothing more to a frame that can
        // reach nothing.
        `script-src 'unsafe-inline' 'unsafe-eval'`,
        `style-src 'unsafe-inline'`,
        `img-src data: blob:`,
        `font-src data:`,
        // An address that could break out of its source expression (a space, `;` or `,`) is left out rather than let
        // it widen the policy.
        [`media-src data: blob:`, ...media.filter((address) => /^https?:\/\/[^\s;,']+$/i.test(address))].join(` `),
        // Reading back what the page already holds: `fetch()` on a data: or blob: URL (audio to decode, a file it
        // built), which reaches no network. Every other address stays refused, the page's own media included.
        `connect-src data: blob:`,
        `frame-src 'none'`,
        `worker-src 'none'`,
        `object-src 'none'`,
        `form-action 'none'`,
        `base-uri 'none'`,
        `manifest-src 'none'`,
    ].join(`; `);

// The seal of a page that names no media: every page drawn anywhere but the chat's own frame, and the headless check.
export const SEALED_PAGE_POLICY = sealedPagePolicy();

// The bridge between a page and the chat around it speaks the MCP Apps extension's own JSON-RPC over postMessage
// (io.modelcontextprotocol/ui), so one host serves both the agent's pages and an MCP server's app. `submit` is this
// product's own: the answer an `ask_page` page sends back.
export const PAGE_BRIDGE = {
    initialize: `ui/initialize`,
    toolsCall: `tools/call`,
    updateModelContext: `ui/update-model-context`,
    requestDisplayMode: `ui/request-display-mode`,
    initialized: `ui/notifications/initialized`,
    sizeChanged: `ui/notifications/size-changed`,
    hostContextChanged: `ui/notifications/host-context-changed`,
    toolInput: `ui/notifications/tool-input`,
    toolResult: `ui/notifications/tool-result`,
    openLink: `ui/open-link`,
    message: `ui/message`,
    submit: `intentic/submit`,
    // An uncaught error in the page's own scripts, told as it happens: the chat hands it to the agent that showed the
    // page while its turn still runs, and offers the reader the ask afterwards.
    error: `intentic/page-error`,
    // A video or audio element of the page's own failed to load: the chat checks whether the page's media ticket is
    // still good, since the sealed frame cannot see why a load failed and the chat can.
    mediaError: `intentic/media-error`,
    // The page has finished loading. Said even by one with no height to report (a blank page), so the chat knows there is
    // nothing more to wait for.
    loaded: `intentic/page-loaded`,
    // The pointer rests on one of the page's pictures that is drawn smaller than it is: the chat floats it bigger beside
    // the page, the way it does a turn's own screenshots. Said again with no picture once the pointer leaves it.
    pictureLook: `intentic/picture-look`,
    // A press on such a picture: the chat opens its picture viewer at it, walking every such picture on the page.
    pictureOpen: `intentic/picture-open`,
} as const;

// Which of a page's pictures the chat offers bigger (pictureLook, pictureOpen): one carried in as data whose own pixels
// outnumber what it is drawn at by this much on a side, and that is at least this many pixels on its longer side, so an
// icon drawn from a sharper file is left alone. How many one press hands the viewer, at most.
export const PAGE_PICTURE_LARGER = 1.2;
export const PAGE_PICTURE_MIN_SIDE = 160;
export const PAGE_PICTURES_MAX = 100;

// How many distinct errors a page tells, and how long each may be: enough to fix it by, never a flood.
export const PAGE_ERRORS_MAX = 10;
export const PAGE_ERROR_CHARS = 600;

// A request the page's policy refused is told after the error it causes (a fetch rejects first), so an error waits this
// long and names any refusal this close to it: "Failed to fetch" alone does not say the policy stopped it.
const REFUSAL_NEAR_MS = 100;

// The width the chat's reply column usually is, which the check lays a page out at and measures it by.
export const PAGE_COLUMN_WIDTH = 720;

export type PageAppearance = "dark" | "light";

// The variables a page styles against, as the chat resolves them from its own look (and follows it as it changes).
export const PAGE_THEME_VARIABLES = [
    `--background`,
    `--foreground`,
    `--card`,
    `--card-foreground`,
    `--muted`,
    `--muted-foreground`,
    `--border`,
    `--input`,
    `--ring`,
    `--primary`,
    `--primary-foreground`,
    `--accent`,
    `--accent-foreground`,
    `--success`,
    `--warning`,
    `--danger`,
    `--info`,
    `--chart-1`,
    `--chart-2`,
    `--chart-3`,
    `--chart-4`,
    `--chart-5`,
    `--code-background`,
    `--radius`,
    `--font-sans`,
    `--font-mono`,
] as const;
export type PageThemeVariable = (typeof PAGE_THEME_VARIABLES)[number];

export interface PageTheme {
    readonly appearance: PageAppearance;
    readonly variables: Readonly<Record<PageThemeVariable, string>>;
}

const FONTS = {
    "--font-sans": `"Public Sans", ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`,
    "--font-mono": `"JetBrains Mono", ui-monospace, "SF Mono", "Cascadia Code", Menlo, Consolas, monospace`,
    "--radius": `8px`,
} as const;

// The chat's two looks as fixed colours, the editor's own roles in Sunset and in Light: what a page wears where nothing
// live can say (the daemon's headless check, a page opened on its own), and what the chat starts from before it reads
// its own.
export const PAGE_FALLBACK_THEMES: Readonly<Record<PageAppearance, PageTheme>> = {
    dark: {
        appearance: `dark`,
        variables: {
            "--background": `#090c15`,
            "--foreground": `#efe3cd`,
            "--card": `#171c29`,
            "--card-foreground": `#efe3cd`,
            "--muted": `#252c3c`,
            "--muted-foreground": `#b7a68d`,
            "--border": `#252a39`,
            "--input": `#313748`,
            "--ring": `#e5c489`,
            "--primary": `#c9a05c`,
            "--primary-foreground": `#090c15`,
            "--accent": `#e5c489`,
            "--accent-foreground": `#090c15`,
            "--success": `#7fa383`,
            "--warning": `#d0b380`,
            "--danger": `#d3887b`,
            "--info": `#81a4b9`,
            "--chart-1": `#de7514`,
            "--chart-2": `#026fd7`,
            "--chart-3": `#01a69f`,
            "--chart-4": `#734ac3`,
            "--chart-5": `#ca449a`,
            "--code-background": `#252c3c`,
            ...FONTS,
        },
    },
    light: {
        appearance: `light`,
        variables: {
            "--background": `#f4efe7`,
            "--foreground": `#2b2119`,
            "--card": `#fdfaf5`,
            "--card-foreground": `#2b2119`,
            "--muted": `#ece5da`,
            "--muted-foreground": `#6b5c4d`,
            "--border": `#e2d9cc`,
            "--input": `#d6cbbb`,
            "--ring": `#a3591a`,
            "--primary": `#b8651d`,
            "--primary-foreground": `#ffffff`,
            "--accent": `#a3591a`,
            "--accent-foreground": `#ffffff`,
            "--success": `#1f7a43`,
            "--warning": `#8a5a00`,
            "--danger": `#b42f1e`,
            "--info": `#1f5fa8`,
            "--chart-1": `#ec7c0e`,
            "--chart-2": `#0367c7`,
            "--chart-3": `#00aba4`,
            "--chart-4": `#5f38a7`,
            "--chart-5": `#d14ba0`,
            "--code-background": `#f7f2ea`,
            ...FONTS,
        },
    },
};

// The variables as a tool description names them: a colour and its `-foreground` said once, the chart series as a range.
const themeVariablesSaid = (): string => {
    const names: ReadonlySet<string> = new Set(PAGE_THEME_VARIABLES);
    const charts = PAGE_THEME_VARIABLES.filter((name) => /^--chart-\d+$/.test(name));
    const paired = (name: string): boolean => name.endsWith(`-foreground`) && names.has(name.slice(0, -`-foreground`.length));
    return PAGE_THEME_VARIABLES.filter((name) => !paired(name) && (!charts.includes(name) || name === charts[0]))
        .map((name) => (names.has(`${name}-foreground`) ? `${name}(-foreground)` : name === charts[0] ? `--chart-1…${charts.length}` : name))
        .join(`, `);
};

// CSS variables and change events available to a page.
export const PAGE_THEME_GUIDE =
    `The live theme's CSS variables on :root follow light/dark: ${themeVariablesSaid()}. A canvas, or a ` +
    `chart library handed colour values, does not follow automatically. getComputedStyle(document.documentElement) returns them, and the document's \`intentic:theme\` event reports changes.`;

// Where a page is drawn, which the model has no other way to know.
export const PAGE_LAYOUT_GUIDE =
    `The page is drawn borderless over the chat's own background, in the ${PAGE_COLUMN_WIDTH}px reply column (360px on a ` +
    `phone), in a frame that takes the page's own height.`;

// The base every page starts from: the theme's colours and fonts (native controls in the accent too), no margin, no
// scrollbar (the frame fits the page).
// `canvas` paints the page's own background, for where there is no conversation behind it (a check, a download).
const baseCss = (canvas: boolean): string =>
    `html{${canvas ? `background:var(--background);` : `background:transparent;`}color:var(--foreground);font-family:var(--font-sans);` +
    `font-size:14px;line-height:1.5;-webkit-font-smoothing:antialiased;-webkit-text-size-adjust:100%;scrollbar-width:none;accent-color:var(--primary)}` +
    `html::-webkit-scrollbar{display:none}body{margin:0}code,kbd,pre,samp{font-family:var(--font-mono)}` +
    // A picture the chat opens bigger on a press says so, at no specificity, so any cursor the page gives it wins.
    `:where(img[data-intentic-zoom]){cursor:zoom-in}`;

// The theme as one `:root` rule; a value can hold nothing that ends the rule.
export const pageThemeCss = (theme: PageTheme, canvas = false): string =>
    `:root{color-scheme:${theme.appearance};${PAGE_THEME_VARIABLES.map((name) => `${name}:${theme.variables[name].replace(/[;{}<>]/g, ``)};`).join(``)}}${baseCss(canvas)}`;

// A script that scrolls something into view, or focuses something, moves every scroller around it, and a sandboxed
// frame's edge does not stop it: in Chromium 156 a page calling `scrollIntoView()` or `focus()` as it loaded scrolled
// the chat around it by 2000px (2026-11-24), so a log that shows its newest line or a mock-up that focuses its search
// field took the reader away from what they were reading. Run first inside a frame, this keeps both to the page: the
// scrollers inside it and its own viewport move as the browser would move them (block and inline alignment, scroll
// margins and padding, clamped to each one's range, a fixed box leaving its viewport alone), and nothing outside it.
// Right after the reader's own press in the page (its transient activation) the browser's own runs instead, since then
// the scroll is theirs: "show me the chart" may bring the chart into the chat's view. What the browser scrolls by its
// own hand is out of reach here: a modal dialog focusing its first control, a form reporting a field it refuses.
const CONTAINED_SCROLL = `(function(){if(window.parent===window)return;
var E=Element.prototype,into=E.scrollIntoView,needed=E.scrollIntoViewIfNeeded;
function pressed(){var a=navigator.userActivation;return !!(a&&a.isActive);}
function px(v){return parseFloat(v)||0;}
function shift(a,z,lo,hi,how){var inside=a>=lo&&z<=hi;if(how==="start")return a-lo;if(how==="end")return z-hi;if(how==="center"||(how==="if-needed"&&!inside))return (a+z-lo-hi)/2;if(inside||how==="if-needed"||(a<lo&&z>hi))return 0;var big=z-a>hi-lo;return a<lo?(big?z-hi:a-lo):(big?a-lo:z-hi);}
function contain(el,block,inline,behavior){var g=getComputedStyle(el),r=el.getBoundingClientRect(),top=r.top-px(g.scrollMarginTop),bottom=r.bottom+px(g.scrollMarginBottom),left=r.left-px(g.scrollMarginLeft),right=r.right+px(g.scrollMarginRight),dx=0,dy=0,root=document.scrollingElement||document.documentElement,fixed=g.position==="fixed",e=el;
function move(c,s,at,by){var y=shift(top-dy,bottom-dy,at.top+px(s.scrollPaddingTop),at.top+c.clientHeight-px(s.scrollPaddingBottom),block),x=shift(left-dx,right-dx,at.left+px(s.scrollPaddingLeft),at.left+c.clientWidth-px(s.scrollPaddingRight),inline),n=s.direction==="rtl"?c.clientWidth-c.scrollWidth:0;y=Math.max(-c.scrollTop,Math.min(c.scrollHeight-c.clientHeight-c.scrollTop,y));x=Math.max(n-c.scrollLeft,Math.min(n+c.scrollWidth-c.clientWidth-c.scrollLeft,x));if(x||y)by({left:x,top:y,behavior:behavior});dx+=x;dy+=y;}
while(!fixed){e=e.parentElement||(e.getRootNode&&e.getRootNode().host);if(!e||e===root||e===document.documentElement)break;var s=getComputedStyle(e),h=getComputedStyle(document.documentElement);if(!(e===document.body&&h.overflowX+h.overflowY==="visiblevisible")&&/auto|scroll|hidden/.test(s.overflowX+s.overflowY)){var b=e.getBoundingClientRect();move(e,s,{top:b.top+e.clientTop,left:b.left+e.clientLeft},e.scrollBy.bind(e));}fixed=s.position==="fixed";}
if(!fixed)move(root,getComputedStyle(root),{top:0,left:0},window.scrollBy.bind(window));}
E.scrollIntoView=function(v){if(pressed())return into.apply(this,arguments);var o=v!==null&&typeof v==="object"?v:{block:v===false?"end":"start"};contain(this,o.block||"start",o.inline||"nearest",o.behavior||"auto");};
if(needed)E.scrollIntoViewIfNeeded=function(c){if(pressed())return needed.apply(this,arguments);var how=c===false?"nearest":"if-needed";contain(this,how,how,"auto");};
function guard(P){var f=P&&P.focus;if(!f)return;P.focus=function(o){if(pressed())return f.apply(this,arguments);var p={},k;if(o&&typeof o==="object")for(k in o)p[k]=o[k];var wants=!p.preventScroll;p.preventScroll=true;f.call(this,p);var at=this.getRootNode&&this.getRootNode();if(wants&&at&&at.activeElement===this)contain(this,"if-needed","if-needed","auto");};}
guard(window.HTMLElement&&HTMLElement.prototype);guard(window.SVGElement&&SVGElement.prototype);})();`;

// The page's half of the bridge, run first in its head: the theme it starts in and every change the chat posts, the
// height it needs whenever that changes, which of its pictures the pointer rests on or presses (one already drawn at its
// own size, or inside something the page made pressable, is never offered), and `window.intentic` for the page's own
// scripts (submit an answer, send the chat a message, open a link). Every request is answered by the chat, which alone
// decides whether to act on it.
const bootstrapScript = (canvas: boolean): string => `(function(){
var style=document.getElementById("intentic-theme"),n=0,pending={},theme=null,canvas=${canvas ? `true` : `false`};
var names=${JSON.stringify(PAGE_THEME_VARIABLES)};
function apply(t){if(!t||typeof t!=="object"||!t.variables)return;var c=":root{color-scheme:"+(t.appearance==="light"?"light":"dark")+";";for(var i=0;i<names.length;i++){var v=t.variables[names[i]];if(typeof v==="string")c+=names[i]+":"+v.replace(/[;{}<>]/g,"")+";";}c+="}";if(style)style.textContent=c+${JSON.stringify(baseCss(false))}.replace("background:transparent;",canvas?"background:var(--background);":"background:transparent;");theme={appearance:t.appearance==="light"?"light":"dark",variables:t.variables};document.dispatchEvent(new CustomEvent("intentic:theme",{detail:theme}));}
var framed=window.parent!==window;
function post(m){if(framed)window.parent.postMessage(m,"*");}
var told={},faults=0,refused=[];
document.addEventListener("securitypolicyviolation",function(e){refused.push({at:Date.now(),what:e.effectiveDirective+" refused "+String(e.blockedURI||"inline").slice(0,80)});if(refused.length>20)refused.shift();});
function fault(t){var at=Date.now();setTimeout(function(){var seen=[];for(var i=0;i<refused.length;i++){var r=refused[i];if(Math.abs(r.at-at)<=${REFUSAL_NEAR_MS}&&seen.indexOf(r.what)<0)seen.push(r.what);}t=String(t);if(seen.length)t+=" (the page's policy refused: "+seen.join("; ")+")";t=t.slice(0,${PAGE_ERROR_CHARS});if(told[t]||faults>=${PAGE_ERRORS_MAX})return;told[t]=1;faults++;post({jsonrpc:"2.0",method:${JSON.stringify(PAGE_BRIDGE.error)},params:{message:t}});},${REFUSAL_NEAR_MS});}
function said(x,fallback){return x&&typeof x.stack==="string"?x.stack.split("\\n").slice(0,2).map(function(l){return l.trim();}).join(" "):fallback;}
window.addEventListener("error",function(e){if(e instanceof ErrorEvent)fault(said(e.error,(e.message||"Script error")+(e.lineno?" (line "+e.lineno+")":"")));});
window.addEventListener("unhandledrejection",function(e){fault("Unhandled rejection: "+said(e.reason,String(e.reason)));});
var mediaTold=false;window.addEventListener("error",function(e){var t=e.target;if(mediaTold||!t||!t.tagName||!/^(VIDEO|AUDIO|SOURCE)$/.test(t.tagName))return;var s=String(t.currentSrc||t.src||"");if(/^(data|blob):/i.test(s)||s==="")return;mediaTold=true;post({jsonrpc:"2.0",method:${JSON.stringify(PAGE_BRIDGE.mediaError)},params:{}});},true);
function request(method,params){return new Promise(function(resolve,reject){if(!framed){reject(new Error("This page is not inside a chat."));return;}var id="intentic-"+(++n);pending[id]={resolve:resolve,reject:reject};post({jsonrpc:"2.0",id:id,method:method,params:params});});}
window.addEventListener("message",function(e){if(e.source!==window.parent)return;var d=e.data;if(!d||d.jsonrpc!=="2.0")return;if(d.method===${JSON.stringify(PAGE_BRIDGE.hostContextChanged)}&&d.params){apply({appearance:d.params.theme,variables:d.params.styles&&d.params.styles.variables});return;}if(d.id!==undefined&&pending[d.id]){var p=pending[d.id];delete pending[d.id];if(d.error)p.reject(new Error(String(d.error.message||"Refused")));else p.resolve(d.result);}});
var looking=false;
function larger(t){if(!t||t.tagName!=="IMG")return null;var s=String(t.currentSrc||t.src||"");if(s.slice(0,11).toLowerCase()!=="data:image/")return null;var w=t.naturalWidth,v=t.naturalHeight,r=t.getBoundingClientRect();if(!w||!v||r.width<1||r.height<1||Math.max(w,v)<${PAGE_PICTURE_MIN_SIDE}||(w<r.width*${PAGE_PICTURE_LARGER}&&v<r.height*${PAGE_PICTURE_LARGER}))return null;return{src:s,alt:String(t.alt||"").slice(0,200),left:r.left,top:r.top,width:r.width,height:r.height,aspect:w/v};}
function opens(t){if(t.closest("a,button,label,summary,select,textarea,[role=button],[role=link],[role=option],[onclick]"))return false;var up=t.parentElement;return getComputedStyle(t).cursor!=="pointer"&&!(up&&getComputedStyle(up).cursor==="pointer");}
function look(p){if(!p&&!looking)return;looking=!!p;post({jsonrpc:"2.0",method:${JSON.stringify(PAGE_BRIDGE.pictureLook)},params:p||{}});}
document.addEventListener("pointerover",function(e){if(e.pointerType==="touch")return;var t=e.target,p=larger(t);if(p){if(opens(t))t.setAttribute("data-intentic-zoom","");else t.removeAttribute("data-intentic-zoom");}look(p);},true);
document.addEventListener("pointerout",function(e){if(e.target&&e.target.tagName==="IMG")look(null);},true);
window.addEventListener("scroll",function(){look(null);},true);
document.addEventListener("click",function(e){var t=e.target;if(e.defaultPrevented||e.button!==0||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;var p=larger(t);if(!p||!opens(t))return;var all=[],seen={},at=-1,list=document.images,has=Object.prototype.hasOwnProperty;for(var i=0;i<list.length;i++){var mine=list[i]===t,q=mine?p:larger(list[i]);if(!q)continue;var k=has.call(seen,q.src)?seen[q.src]:-1;if(k<0){if(all.length>=${PAGE_PICTURES_MAX}){if(at>=0)break;if(!mine)continue;all.pop();}k=seen[q.src]=all.length;all.push({src:q.src,alt:q.alt});}if(mine)at=k;}look(null);post({jsonrpc:"2.0",method:${JSON.stringify(PAGE_BRIDGE.pictureOpen)},params:{pictures:all,index:at}});});
if(framed){var h=-1,z=function(){var r=document.documentElement,b=document.body,v=Math.ceil(Math.max(r.scrollHeight>r.clientHeight?r.scrollHeight:r.getBoundingClientRect().height,b?b.getBoundingClientRect().bottom:0));if(v===h||v<=0)return;h=v;post({jsonrpc:"2.0",method:${JSON.stringify(PAGE_BRIDGE.sizeChanged)},params:{height:v}});};if(window.ResizeObserver){var o=new ResizeObserver(z);o.observe(document.documentElement);document.addEventListener("DOMContentLoaded",function(){if(document.body)o.observe(document.body);z();});}window.addEventListener("load",function(){z();post({jsonrpc:"2.0",method:${JSON.stringify(PAGE_BRIDGE.loaded)},params:{}});});setTimeout(z,50);}
window.intentic={
submit:function(value){return request(${JSON.stringify(PAGE_BRIDGE.submit)},{value:value===undefined?null:JSON.parse(JSON.stringify(value))});},
send:function(text){return request(${JSON.stringify(PAGE_BRIDGE.message)},{role:"user",content:[{type:"text",text:String(text)}]});},
openLink:function(url){return request(${JSON.stringify(PAGE_BRIDGE.openLink)},{url:String(url)});},
get theme(){return theme;}
};
})();`;

// The page's head opening: its theme, then the bootstrap, ahead of anything the page writes itself, so the first paint
// already wears the theme and a page's own `:root` rules still win.
export const pageHead = (theme: PageTheme, options: { readonly canvas?: boolean } = {}): string => {
    const canvas = options.canvas === true;
    return (
        `<style id="intentic-theme">${pageThemeCss(theme, canvas)}</style>` +
        // The bootstrap, holding the theme it starts from as `intentic.theme`; `<` escaped so the JSON cannot end the script.
        `<script>${CONTAINED_SCROLL}${bootstrapScript(canvas).replace(`theme=null`, `theme=${JSON.stringify(theme).replace(/</g, `\\u003c`)}`)}</script>`
    );
};

// A sandboxed frame has an opaque origin, so it often runs in a process of its own and learns its size a beat after its
// document starts: through parse, DOMContentLoaded and load it is 0×0, and a page that measures itself as it loads (a
// chart sizing its SVG from clientWidth) draws into nothing and stays that way. Knowing its width is not enough either:
// innerWidth can already say 720 while every box still measures 0, on the very resize that says so (54 of 72 frames
// opened together, 2026-12-26). So this shell holds the page until a box in it measures a width, then writes the page
// into itself, and the page's first script already sees the size it is drawn at. It looks on each resize and animation
// frame, and on a timer as well: Chromium gives neither to a frame of another origin that is off the screen, and the
// chat draws its pages before the reader reaches them. Never at once, since a document cannot be opened again from the
// script it is still parsing. Only for a frame that runs scripts: in one that does not, the shell would be all there is.
// The chat's frame and the file viewer draw a page through it, and the daemon's check lays one out through it, so all
// three see the same start.
export const sizedFirst = (html: string): string =>
    `<!DOCTYPE html><script>(function(){var page=${JSON.stringify(html).replace(/</g, `\\u003c`)},done=false,wait=4;` +
    `function go(){if(done||document.documentElement.getBoundingClientRect().width===0)return;done=true;removeEventListener("resize",go);` +
    `document.open();document.write(page);document.close();}addEventListener("resize",go);` +
    `function frame(){if(!done){go();if(!done)requestAnimationFrame(frame);}}requestAnimationFrame(frame);` +
    `function look(){if(!done){go();if(!done)setTimeout(look,wait=Math.min(250,wait*2));}}setTimeout(look,wait);})()</script>`;

// Where in a document its head's contents begin: just inside `<head>`, else a head made for it. Only the opening of the
// document is scanned, and a comment or script holding something tag-shaped there is skipped over.
const HEAD_OPEN = /<head(?:\s[^>]*)?>/i;
const HTML_OPEN = /<html(?:\s[^>]*)?>/i;
const DOCTYPE = /^\s*<!doctype[^>]*>/i;

// Blanks comments and raw-text elements to the same length, so a tag written inside one is never taken for the real one.
const blanked = (html: string): string =>
    html.replace(/<!--[\s\S]*?(?:-->|$)|<(script|style|textarea|title|template|noscript)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, (match) =>
        ` `.repeat(match.length),
    );

// `inner` placed first inside the document's head, making the head (and the html) where the page wrote none.
export const intoHead = (html: string, inner: string): string => {
    const scan = blanked(html);
    const head = HEAD_OPEN.exec(scan);
    if (head !== null) {
        const at = head.index + head[0].length;
        return html.slice(0, at) + inner + html.slice(at);
    }
    const root = HTML_OPEN.exec(scan);
    if (root !== null) {
        const at = root.index + root[0].length;
        return `${html.slice(0, at)}<head>${inner}</head>${html.slice(at)}`;
    }
    const doctype = DOCTYPE.exec(html);
    if (doctype !== null) {
        const at = doctype[0].length;
        return `${html.slice(0, at)}<head>${inner}</head>${html.slice(at)}`;
    }
    return `<!doctype html><head>${inner}</head>${html}`;
};

// A page sealed whole, as a string: the policy first, then the theme and bootstrap. What the daemon's check renders, and
// what a page opened on its own (a download, the outbox) carries, with `canvas` painting its own background there.
export const sealedPage = (html: string, theme: PageTheme, options: { readonly canvas?: boolean; readonly policy?: boolean } = {}): string =>
    intoHead(
        html,
        `${options.policy === false ? `` : `<meta http-equiv="Content-Security-Policy" content="${SEALED_PAGE_POLICY}">`}` +
            `<meta name="referrer" content="no-referrer">${pageHead(theme, options)}`,
    );

// The theme a stored page carries for being opened on its own (the outbox, a download, the file viewer), at no
// specificity at all (`:where`), so the chat's live theme and every rule the page writes itself win over it wherever
// either is present. Follows the OS's own light or dark.
const variablesCss = (theme: PageTheme): string =>
    `color-scheme:${theme.appearance};${PAGE_THEME_VARIABLES.map((name) => `${name}:${theme.variables[name]};`).join(``)}`;
export const pageDefaultsCss = (): string =>
    `:where(:root){${variablesCss(PAGE_FALLBACK_THEMES.dark)}}` +
    `@media (prefers-color-scheme: light){:where(:root){${variablesCss(PAGE_FALLBACK_THEMES.light)}}}` +
    `:where(html){background:var(--background);color:var(--foreground);font-family:var(--font-sans);font-size:14px;line-height:1.5;accent-color:var(--primary)}` +
    `:where(body){margin:0}:where(.intentic-standalone) :where(body){padding:16px}`;

// What `window.intentic` does where no chat is around the page: a link opens, an answer has nowhere to go and says so.
const STANDALONE_SCRIPT =
    `if(window.parent===window)document.documentElement.classList.add("intentic-standalone");` +
    `if(!window.intentic){window.intentic={theme:null,` +
    `openLink:function(u){window.open(String(u),"_blank","noopener");return Promise.resolve();},` +
    `submit:function(){return Promise.reject(new Error("This page is not inside a chat."));},` +
    `send:function(){return Promise.reject(new Error("This page is not inside a chat."));}};}`;

// A page as it is stored: what the agent wrote, carried, with defaults that make it whole on its own. Inside the chat
// the frame's own theme and bootstrap come first and win (pageHead), so the stored file is drawn exactly as written.
export const standalonePage = (html: string): string =>
    intoHead(html, `<style id="intentic-page-defaults">${pageDefaultsCss()}</style><script>${STANDALONE_SCRIPT}</script>`);

// Whether a page is written in the chat's colours without carrying them: it reads one of the theme's variables bare, no
// fallback beside it, and declares it nowhere. A page with a stylesheet of its own to load may declare it in there, so
// it is taken at its word.
const LINKED_SHEET = /<link\b[^>]*\bstylesheet\b/i;
export const readsChatTheme = (html: string): boolean =>
    !LINKED_SHEET.test(html) &&
    PAGE_THEME_VARIABLES.some((name) => new RegExp(`var\\(\\s*${name}\\s*\\)`).test(html) && !new RegExp(`${name}\\s*:`).test(html));

/**
 * A page file drawn by itself, in a frame that is not the chat's (the file viewer, a page's picture): one written in the
 * chat's colours gets them and a margin, since on its own it would draw dark on white against the window's edge; any
 * other comes back as it is.
 */
export const pageByItself = (html: string): string =>
    readsChatTheme(html)
        ? intoHead(
              html,
              `<style id="intentic-page-defaults">${pageDefaultsCss()}:where(body){padding:24px}</style><script>${STANDALONE_SCRIPT}</script>`,
          )
        : html;

// A stored page as a published conversation carries it (share-publish.ts): sealed off the network, its scripted
// scrolling kept to itself (CONTAINED_SCROLL), and saying its own height to the page around it, in the bridge's own
// words, so the shared transcript fits its frame. It keeps the theme it was stored with (standalonePage), which follows
// the reader's light or dark.
const SIZE_SCRIPT =
    `(function(){if(window.parent===window)return;var h=-1;function z(){var r=document.documentElement,b=document.body,` +
    `v=Math.ceil(Math.max(r.getBoundingClientRect().height,b?b.getBoundingClientRect().bottom:0));if(v===h||v<=0)return;h=v;` +
    `window.parent.postMessage({jsonrpc:"2.0",method:${JSON.stringify(PAGE_BRIDGE.sizeChanged)},params:{height:v}},"*");}` +
    `if(window.ResizeObserver)new ResizeObserver(z).observe(document.documentElement);window.addEventListener("load",z);setTimeout(z,50);})();`;
export const publishedPage = (stored: string): string =>
    intoHead(
        withoutPageMedia(stored),
        `<meta http-equiv="Content-Security-Policy" content="${SEALED_PAGE_POLICY}"><meta name="referrer" content="no-referrer"><script>${CONTAINED_SCROLL}${SIZE_SCRIPT}</script>`,
    );

// What an MCP server's app is shown with (agent/pages/mcp-apps.ts): the call's arguments and its result, kept inside the
// stored page as a data block the chat hands the app over the bridge (`tool-input`, `tool-result`) once it is ready.
export const MCP_APP_DATA_ID = `intentic-mcp-app`;
export interface McpAppData {
    readonly server: string;
    readonly tool: string;
    readonly input: unknown;
    readonly result: unknown;
}
export const mcpAppDataScript = (data: McpAppData): string =>
    `<script type="application/json" id="${MCP_APP_DATA_ID}">${JSON.stringify(data).replace(/</g, `\\u003c`)}</script>`;
const MCP_APP_DATA_BLOCK = new RegExp(`<script type="application/json" id="${MCP_APP_DATA_ID}">([\\s\\S]*?)</script>`);
// Read back out of a stored page's text; undefined for a page that is not an app's, or a block that does not parse.
export const readMcpAppData = (html: string): McpAppData | undefined => {
    const match = MCP_APP_DATA_BLOCK.exec(html);
    if (match === null) {
        return undefined;
    }
    // A block that does not parse is not an app's, as the comment on this function says.
    // SAFETY: server and tool are checked by type below; input and result are opaque to this reader.
    const data = parseJsonOr(match[1] ?? ``, undefined) as Partial<McpAppData> | null | undefined;
    return typeof data?.server === `string` && typeof data.tool === `string`
        ? { server: data.server, tool: data.tool, input: data.input, result: data.result }
        : undefined;
};

// The video and audio files a page named on disk (agent/pages/page-assets.ts), far too large to carry inside it as
// pictures are: when the page is shown, each file's reference becomes `intentic-media:<n>` and the page carries a
// manifest of what <n> was at that moment (its real path, type, size and modification time), signed under a key only the
// daemon holds, over the page's own stored path and those files, so a manifest written into the records by anyone else,
// or moved to another page, is never served (agent/pages/page-media.ts). The chat swaps each
// reference for an address under a ticket it mints for that one page (the daemon's GET /pages/media/{ticket}/{n}),
// which streams the file in byte ranges only while it is still exactly what was shown. Anywhere else (the headless
// check, a download, a published share) the reference loads nothing and the player stays empty.
export const PAGE_MEDIA_REF = `intentic-media:`;
export const PAGE_MEDIA_ID = `intentic-page-media`;
// How many media files one page may name: a comparison of takes, not a library.
export const PAGE_MEDIA_MAX = 32;
export interface PageMediaFile {
    // The file's real path in the sandbox, links resolved.
    readonly path: string;
    // The type it is served as, from its name, its bytes having said the same.
    readonly type: string;
    readonly size: number;
    readonly mtimeMs: number;
}
// Every reference in a page's text, with the manifest index it names.
export const PAGE_MEDIA_REFS = /intentic-media:(\d{1,3})/g;
const PAGE_MEDIA_OPEN = `<script type="application/json" id="${PAGE_MEDIA_ID}">`;
const PAGE_MEDIA_BLOCK = new RegExp(`${PAGE_MEDIA_OPEN.replace(/[.*+?^${}()|[\]\\]/g, `\\$&`)}([\\s\\S]*?)</script>`);
export interface PageMediaManifest {
    readonly files: readonly PageMediaFile[];
    // The daemon's HMAC over `pageMediaSigned(page, files)`, base64url.
    readonly signature: string;
}
// What a manifest's signature covers: the page it belongs to, by its stored path, and each file's every field, in a
// fixed order, so no spelling of the same JSON can sign differently and a manifest copied into another page fails.
export const pageMediaSigned = (page: string, files: readonly PageMediaFile[]): string =>
    JSON.stringify([page, files.map((file) => [file.path, file.type, file.size, file.mtimeMs])]);
export const pageMediaScript = (manifest: PageMediaManifest): string =>
    `${PAGE_MEDIA_OPEN}${JSON.stringify({ files: manifest.files, signature: manifest.signature }).replace(/</g, `\\u003c`)}</script>`;
// A page's text with no manifest: what the agent wrote can never pose as the one the daemon writes, and a page leaving
// the sandbox (a published share) does not carry the sandbox's paths with it. Each whole block goes, then any opening
// left over, repeated until none is left, so removing one cannot join the text around it into another.
export const withoutPageMedia = (html: string): string => {
    let out = html.replace(new RegExp(PAGE_MEDIA_BLOCK.source, `g`), ``);
    while (out.includes(PAGE_MEDIA_OPEN)) {
        out = out.split(PAGE_MEDIA_OPEN).join(``);
    }
    return out;
};
const PageMediaManifestSchema = z.object({
    files: z
        .array(z.object({ path: z.string().min(1), type: z.string().min(1), size: z.number().nonnegative(), mtimeMs: z.number() }))
        .min(1)
        .max(PAGE_MEDIA_MAX),
    signature: z.string().min(1),
});
// A stored page's manifest as written, or undefined for a page that names no media (or a block that does not parse). Not
// yet trusted: only the daemon can say whether its signature holds.
export const readPageMedia = (html: string): PageMediaManifest | undefined => {
    const match = PAGE_MEDIA_BLOCK.exec(html);
    return match === null ? undefined : PageMediaManifestSchema.safeParse(parseJsonOr(match[1] ?? ``, undefined)).data;
};
// A page's media references swapped for what `address` answers for each index; one past the manifest is left as it is.
export const placePageMedia = (html: string, count: number, address: (index: number) => string): string =>
    html.replace(PAGE_MEDIA_REFS, (whole, index: string) => (Number(index) < count ? address(Number(index)) : whole));

// A page's answer as the agent is handed it: JSON text, whatever the page sent, refused past the cap rather than cut.
export const pageValueText = (value: unknown): string => JSON.stringify(value === undefined ? null : value) ?? `null`;
