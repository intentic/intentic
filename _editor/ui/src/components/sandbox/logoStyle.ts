import { LOGO_GLYPHS, LOGO_ICONS, type LogoIcon } from "../../icons/logoGlyphs.js";
import { hexToOklch, maxChroma, oklchToHex } from "../../lib/oklch.js";

export { LOGO_ICONS, type LogoIcon };

/** What the Stylize logo picker chooses: one of its glyphs, in a colour. */
export interface LogoStyle {
    icon: LogoIcon;
    color: string;
}

const PREFIX = `data:image/svg+xml,`;

// A colour moved along lightness and chroma only, kept inside sRGB.
const shifted = (color: string, lighter: number, chroma: number): string => {
    const base = hexToOklch(color) ?? { L: 0.67, C: 0.1, h: 50 };
    const L = Math.min(0.92, Math.max(0.12, base.L + lighter));
    return oklchToHex({ L, C: Math.min(base.C * chroma, maxChroma(L, base.h)), h: base.h });
};

// THE GLAZE: the glyph as a solid piece in its own colour, lit from above like the skins' plates. Lighter at the top,
// deeper at the foot, a soft highlight round its upper edges and a crisp lip just under them, a shade along its lower
// edges, a thin rim a step darker than its foot, and a shadow cast down onto whatever it sits on. No plate: the glyph is
// the whole logo, so it sits on the rail's tile and on a light or dark page alike. The body is defined once and every
// layer refers to it, which keeps an image near 4 kB however detailed its glyph.
const glaze = (icon: LogoIcon, color: string): string => {
    const { body, detail, shade } = LOGO_GLYPHS[icon];
    const top = shifted(color, 0.15, 0.8);
    const foot = shifted(color, -0.12, 0.95);
    const rim = shifted(color, -0.32, 0.8);
    const engraved =
        detail === undefined
            ? ``
            : `<path d="${detail}" fill="none" stroke="${rim}" stroke-opacity=".4" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round"/>` +
              `<path d="${detail}" transform="translate(0 1.1)" fill="none" stroke="#fffaf0" stroke-opacity=".3" stroke-width=".8" stroke-linecap="round" stroke-linejoin="round"/>`;
    return (
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" data-intentic-logo="${icon}:${color}">` +
        `<defs>` +
        `<path id="b" d="${body}"/>` +
        `<linearGradient id="g" x1="0" y1="6" x2="0" y2="58" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="${top}"/><stop offset=".5" stop-color="${color}"/><stop offset="1" stop-color="${foot}"/></linearGradient>` +
        `<linearGradient id="u" x1="0" y1="6" x2="0" y2="36" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>` +
        `<linearGradient id="d" x1="0" y1="34" x2="0" y2="58" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="${rim}" stop-opacity="0"/><stop offset="1" stop-color="${rim}" stop-opacity=".55"/></linearGradient>` +
        `<mask id="t"><rect width="64" height="64" fill="url(#u)"/></mask>` +
        `<clipPath id="c"><use href="#b" clip-rule="evenodd"/></clipPath>` +
        `<filter id="f" x="-10%" y="-10%" width="120%" height="120%"><feGaussianBlur stdDeviation="1.1"/></filter>` +
        `<filter id="s" x="-30%" y="-25%" width="160%" height="170%">` +
        `<feGaussianBlur in="SourceAlpha" stdDeviation="2.4"/><feOffset dy="3" result="o"/><feFlood flood-color="#0d0804" flood-opacity=".5"/><feComposite in2="o" operator="in" result="far"/>` +
        `<feGaussianBlur in="SourceAlpha" stdDeviation=".5"/><feOffset dy="1" result="p"/><feFlood flood-color="#0d0804" flood-opacity=".35"/><feComposite in2="p" operator="in" result="near"/>` +
        `<feMerge><feMergeNode in="far"/><feMergeNode in="near"/><feMergeNode in="SourceGraphic"/></feMerge>` +
        `</filter>` +
        `</defs>` +
        `<use href="#b" fill="url(#g)" fill-rule="evenodd" filter="url(#s)"/>` +
        `<g clip-path="url(#c)">${ 
        shade === undefined ? `` : `<path d="${shade}" fill="${rim}" fill-opacity=".28"/>` 
        }<use href="#b" fill="none" stroke="#fffaf0" stroke-opacity=".75" stroke-width="4" filter="url(#f)" mask="url(#t)"/>` +
        `<use href="#b" fill="none" stroke="url(#d)" stroke-width="3"/>` +
        `<use href="#b" transform="translate(0 .9)" fill="none" stroke="#fffaf0" stroke-opacity=".55" stroke-width="1.2" mask="url(#t)"/>${ 
        engraved 
        }</g>` +
        `<use href="#b" fill="none" stroke="${rim}" stroke-opacity=".45" stroke-width=".8"/>` +
        `</svg>`
    );
};

// A normal sandbox image, so the existing API and every logo surface can use it unchanged. The marker lets the picker
// recover its choices when reopened, Android draw the glyph itself (its SVG reader has no filters: mobile-core logo.rs), and
// SandboxLogo redraw an older preset in the current look; an uploaded image remains an uploaded image.
export const logoStyleImage = ({ icon, color }: LogoStyle): string => `${PREFIX}${encodeURIComponent(glaze(icon, color))}`;

/** The glyph's silhouette alone, flat, on the 64-unit grid: for a browser tab's 16 px icon, where light and shadow blur. */
export const logoSilhouette = ({ icon, color }: LogoStyle): string => `<path d="${LOGO_GLYPHS[icon].body}" fill="${color}" fill-rule="evenodd"/>`;

/** The icon and colour a logo made by the picker was saved with, or undefined for any other image. */
export const readLogoStyle = (image: string | null | undefined): LogoStyle | undefined => {
    if (!image?.startsWith(PREFIX)) {
        return undefined;
    }
    let svg: string;
    try {
        svg = decodeURIComponent(image.slice(PREFIX.length));
    } catch (cause) {
        // Bad percent escapes identify a custom or damaged image, which has no preset to restore.
        if (cause instanceof URIError) {
            return undefined;
        }
        throw cause;
    }
    const match = /data-intentic-logo="([a-z-]+):(#[0-9a-f]{6})"/i.exec(svg);
    const icon = LOGO_ICONS.find((candidate) => candidate === match?.[1]);
    return icon === undefined || match?.[2] === undefined ? undefined : { icon, color: match[2] };
};
