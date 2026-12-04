/* THE PLATFORM'S INGRESS ROUTES as the source declares them, and which of a release's are gone or moved.

   PLATFORM_INGRESS (api-contract's ingress/routes.ts) is every plain route a machine calls on the platform: `ic`, the
   daemon, the edge, a builder. Copies of each release run in the field and update on their own schedule, so a route a
   release called keeps its method, path and request encoding. Read off the table's text, since checks run before
   install: what a route's request body holds is a zod schema no text comparison can judge, so a removed or newly
   required body field is not seen here. */
import { allowedAt } from "./allow.mjs";
import { closeOf, codeOf } from "./code-mask.mjs";

const CHECK = "ingress-shrink";
const TABLE = /\bexport const PLATFORM_INGRESS\b[^=]*=\s*\{/u;
const ENTRY = /([A-Za-z_$][\w$]*)\s*:\s*\{/uy;

const lineAt = (text, offset) => text.slice(0, offset).split("\n").length;
const literal = (entry, field) => new RegExp(String.raw`\b${field}\s*:\s*["'\x60]([^"'\x60]*)["'\x60]`, "u").exec(entry)?.[1];

/**
 * Each route the table in `text` declares, as name → `{ method, path, body, line }`, or undefined when there is no table.
 * A route whose method or path is not a literal is read with that field undefined, which no release's route matches.
 */
export const ingressRoutes = (text) => {
    const code = codeOf(text);
    const table = TABLE.exec(code);
    if (table === null) {
        return undefined;
    }
    const open = table.index + table[0].length - 1;
    const close = closeOf(code, open);
    const routes = new Map();
    for (let at = open + 1; at < close; at++) {
        ENTRY.lastIndex = at;
        const entry = /^[\s,]/u.test(code[at - 1]) ? ENTRY.exec(code) : null;
        if (entry === null) {
            continue;
        }
        const brace = at + entry[0].length - 1;
        const end = closeOf(code, brace);
        const declared = text.slice(brace, end + 1);
        routes.set(entry[1], {
            method: literal(declared, "method"),
            path: literal(declared, "path"),
            body: literal(declared, "body"),
            line: lineAt(text, at),
        });
        at = end;
    }
    return routes;
};

const spelled = ({ method, path, body }) => `${method ?? "?"} ${path ?? "?"} (${body ?? "?"} body)`;

/**
 * Each route `base` declares that no route of `head` still serves at the same method, path and request encoding, as
 * `{ name, line, was, now }`: `now` is what `head` declares under that name, undefined when the name is gone. A route
 * renamed in the table is still served, since a machine calls the method and path, never the name. `headLines` is the
 * head table's lines, for `allow(ingress-shrink)` on or above a moved route.
 */
export const ingressShrinks = (base, head, headLines = []) => {
    const served = new Set([...head.values()].map(spelled));
    return [...base]
        .map(([name, was]) => ({ name, was, now: head.get(name) }))
        .filter(({ was }) => !served.has(spelled(was)))
        .filter(({ now }) => now === undefined || !allowedAt(headLines, now.line, CHECK))
        .map(({ name, was, now }) => ({ name, line: now?.line, was: spelled(was), now: now === undefined ? undefined : spelled(now) }));
};
