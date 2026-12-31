import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

// THE WIDGET'S TWO SCRIPTS, out of dist/ as they were built. `widget.js` is named in every snippet, so it is asked about on
// every page load and answered 304; `panel.js`, which only somebody who opens the chat downloads, is named with the build it is of
// (the chat's settings say which), so a browser keeps it for good.

type Bundle = `widget.js` | `panel.js`;

export interface Bundles {
    readonly serve: (name: Bundle, request: Request) => Promise<Response>;
    /** Which build of a bundle this is; undefined for one that is not there. */
    readonly buildOf: (name: Bundle) => Promise<string | undefined>;
}

export const bundles = (extensionDir: string): Bundles => {
    const held = new Map<Bundle, { readonly body: string; readonly build: string }>();
    // Read once and kept; a failed read is not kept, so a checkout built later heals by itself.
    const read = async (name: Bundle): Promise<{ readonly body: string; readonly build: string }> => {
        const known = held.get(name);
        if (known !== undefined) {
            return known;
        }
        const body = await readFile(join(extensionDir, `dist`, name), `utf8`);
        const bundle = { body, build: createHash(`sha256`).update(body).digest(`hex`).slice(0, 32) };
        held.set(name, bundle);
        return bundle;
    };
    return {
        buildOf: async (name) => {
            // a bundle that is not there is answered in the console, where it is asked for
            const bundle = await read(name).catch(() => undefined);
            return bundle?.build;
        },
        serve: async (name, request) => {
            const type = { "content-type": `application/javascript; charset=utf-8` };
            // a missing bundle is said below
            const bundle = await read(name).catch(() => undefined);
            if (bundle === undefined) {
                // JS, not a 404, so the site's console says what is wrong; never a throw, since this must not break the page.
                return new Response(`console.error("[intentic] the Visitor chat widget bundle is missing from this sandbox");`, { status: 500, headers: type });
            }
            const etag = `"${bundle.build}"`;
            const named = new URL(request.url).searchParams.get(`v`) === bundle.build;
            const headers = { "cache-control": named ? `public, max-age=31536000, immutable` : `no-cache`, etag };
            return request.headers.get(`if-none-match`) === etag ? new Response(null, { status: 304, headers }) : new Response(bundle.body, { headers: { ...headers, ...type } });
        },
    };
};
