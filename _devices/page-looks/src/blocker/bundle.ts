import { SCRIPTLETS } from "./scriptlets.js";
import { STAND_INS } from "./standIns.js";

// The scriptlets and stand-ins as `page/blocker.json` in the app's bundle, in the shape the filter engine takes its
// resources in (`blocker.rs`): a function under a name ending `.js`, its helpers as functions of their own beside it.

export interface Resource {
    readonly name: string;
    readonly aliases: readonly string[];
    readonly kind: { readonly mime: string };
    /** In base64. */
    readonly content: string;
    readonly dependencies?: readonly string[];
}

const base64 = (text: string): string => btoa(String.fromCodePoint(...new TextEncoder().encode(text)));
const js = (name: string): string => `${name}.js`;

export const resources = (): readonly Resource[] => {
    const helpers = new Map(SCRIPTLETS.flatMap(({ uses }) => uses.map((helper) => [helper.name, helper.toString()] as const)));
    return [
        ...[...helpers].map(([name, text]) => ({ name, aliases: [], kind: { mime: `fn/javascript` }, content: base64(text) })),
        ...SCRIPTLETS.map(({ name, aliases, uses, run }) => ({
            name: js(name),
            aliases: aliases.map(js),
            kind: { mime: `application/javascript` },
            content: base64(run.toString()),
            dependencies: uses.map((helper) => helper.name),
        })),
        ...STAND_INS.map(({ name, aliases, kind, body }) => ({
            name,
            aliases,
            kind: { mime: kind },
            content: `base64` in body ? body.base64 : base64(body.text),
        })),
    ];
};
