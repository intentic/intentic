import { intoHead, PAGE_BRIDGE } from "@intentic/sandbox-contract/text/pages";
import { activeLocale } from "@intentic/ui/i18n";
import { escapeHtml } from "@intentic/ui/markdown";
import { FRAMED_DRESS, PAGE_DRESS } from "./dress";

/* THE ARTICLE AS ONE WEB PAGE that needs nothing beside it: its style, its pictures and the agent's pages are in the file,
   and its own policy lets it reach nothing else, wherever it is opened. */

// The pages the agent showed run their scripts in frames sealed like the ones they have here, and take this policy on
// (pages.ts has the same one for a page by itself). Without any, the file runs no script at all.
const policy = (scripts: boolean): string =>
    [
        `default-src 'none'`,
        `style-src 'unsafe-inline'`,
        ...(scripts ? [`script-src 'unsafe-inline' 'unsafe-eval'`, `connect-src data: blob:`] : []),
        `img-src data: blob:`,
        `font-src data:`,
        `media-src data: blob:`,
        `base-uri 'none'`,
        `form-action 'none'`,
    ].join(`; `);

// Each frame as tall as its page says it is, as in the conversation.
const FITTING = `addEventListener("message",function(e){var d=e.data,h=d&&d.method===${JSON.stringify(PAGE_BRIDGE.sizeChanged)}&&d.params&&d.params.height;if(!(h>0))return;document.querySelectorAll("iframe").forEach(function(f){if(f.contentWindow===e.source)f.style.height=Math.ceil(h)+"px"})});`;

export const webPageOf = (article: HTMLElement, title: string): string => {
    const pages = article.querySelector(`iframe`) !== null;
    return `<!doctype html>
<html lang="${activeLocale.value}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${policy(pages)}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${escapeHtml(title)}</title>
<style>${PAGE_DRESS}</style>${pages ? `<script>${FITTING}</script>` : ``}
</head>
<body>
${article.outerHTML}
</body>
</html>
`;
};

/** A page the agent showed, inside the file: its whole markup, in a frame that is nobody's origin. */
export const pageInside = (markup: string, title: string, height: number | undefined): HTMLElement => {
    const frame = document.createElement(`iframe`);
    frame.setAttribute(`sandbox`, `allow-scripts`);
    frame.setAttribute(`srcdoc`, intoHead(markup, FRAMED_DRESS));
    frame.setAttribute(`title`, title);
    frame.style.height = `${height ?? 480}px`;
    return frame;
};

const CHUNK = 0x8000;

/** Bytes as an address that holds them. */
export const dataAddress = (bytes: Uint8Array, type: string): string => {
    let binary = ``;
    for (let at = 0; at < bytes.length; at += CHUNK) {
        binary += String.fromCodePoint(...bytes.subarray(at, at + CHUNK));
    }
    return `data:${type};base64,${btoa(binary)}`;
};
