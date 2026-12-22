// The parsers a rule over templates and scripts reads with: Vue's own for a component's markup, TypeScript's for what a
// script and a bound attribute hold. Loaded when a rule first asks, out of this checkout's install, since the checks run
// before `pnpm install` too; before one, those rules read nothing and say so.
import { join } from "node:path";
import { repoRoot } from "../../constants/src/node.mjs";
import { installed } from "./repo.mjs";

// The package that builds views, so both are the versions its templates are compiled with.
const HOST = join(repoRoot(import.meta.url), "_editor/web");

let loaded;
/** `{ sfc, ts }`, or undefined before an install. A broken install throws. */
export const parsers = () => {
    if (loaded === undefined) {
        const [sfc, ts] = ["vue/compiler-sfc", "typescript"].map((specifier) => installed(HOST, specifier));
        loaded = { parsers: sfc === undefined || ts === undefined ? undefined : { sfc, ts } };
    }
    return loaded.parsers;
};

/** What a rule that needs them says of a run without them (`partial`, file-rules.mjs). */
export const unparsed = () => (parsers() === undefined ? "not read: vue/compiler-sfc and typescript need node_modules, and this ran before the install" : undefined);
