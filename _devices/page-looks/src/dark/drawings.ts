// DRAWINGS WRITTEN INTO A STYLESHEET (`url("data:image/svg+xml,…")`): the arrow of a list, the tick of a box. No rule reaches
// the colours inside, so the drawing is written again with its dark ink light. What is light in it stays: it was drawn for
// something dark, and that is dark still.

const DATA = /^url\(\s*(["']?)data:image\/svg\+xml([^,]*),([\s\S]*)\1\s*\)$/i;
const COLOURS = /\b(fill|stroke|stop-color|color)(\s*=\s*["']\s*|\s*:\s*)(#[\da-f]{3,8}\b|(?:rgb|hsl)a?\([^)]*\)|[a-z]+)/gi;

const opened = (kind: string, body: string): string | undefined => {
    try {
        return /;\s*base64/i.test(kind) ? atob(body) : decodeURIComponent(body.replaceAll(`\\"`, `"`).replaceAll(`\\'`, `'`));
    } catch {
        // allow(silent-catch): not written as an address is: left as it stands.
        return undefined;
    }
};

/** `url` with the ink of its drawing as `ink` has it; undefined where it is no drawing, or none of it changes. */
export const redrawn = (url: string, ink: (colour: string) => string | undefined): string | undefined => {
    const [, , kind = ``, body = ``] = DATA.exec(url) ?? [];
    const drawing = body === `` ? undefined : opened(kind, body);
    const root = drawing === undefined ? undefined : /<svg\b[^>]*>/i.exec(drawing)?.[0];
    if (drawing === undefined || root === undefined) {
        return undefined;
    }
    const black = ink(`#000`);
    // What says no colour is black.
    const said =
        /\sfill\s*=|\bfill\s*:/i.test(root) || black === undefined ? root : root.replace(/^<svg\b/i, `<svg fill="${black}" color="${black}"`);
    const changed = drawing
        .replace(root, () => said)
        .replace(COLOURS, (all, property: string, sign: string, colour: string) => {
            const made = /^(?:none|inherit|currentcolor|transparent)$/i.test(colour) ? undefined : ink(colour);
            return made === undefined ? all : `${property}${sign}${made}`;
        });
    return changed === drawing ? undefined : `url("data:image/svg+xml,${encodeURIComponent(changed)}")`;
};
