import type { ControlTokens } from "../auth/tokens/control-tokens.js";
import { type ExtensionHost, installedExtensions } from "../capabilities/extension-inventory/installed-extensions.js";

/* WHETHER ANYTHING HERE WAS BUILT ON INTENTIC, which is who a release's breaking notes are written for: an extension that
 * did not ship with it, or a program outside that holds a control token (an editor bridge, CI, a script). (2027-01-01) The
 * automatic update used to wait for a person's press over any breaking note at all. From 21 December about one release a day
 * carried one ("the System theme choice is gone", a docs page that moved), so every sandbox more than a day old stopped
 * updating by itself: people came back days later to the version they had left, its bugs and a notice that the page and
 * their sandbox are from different versions. Where nothing was built on it, such a release is taken like any other. */
export const builtOnHere = async (host: ExtensionHost, tokens: Pick<ControlTokens, "list">): Promise<boolean> => {
    try {
        const [extensions, held] = await Promise.all([installedExtensions(host), tokens.list()]);
        const now = Date.now();
        return extensions.some((extension) => extension.source !== "builtin") || held.some((token) => token.expiresAt === undefined || token.expiresAt > now);
    } catch {
        // What cannot be read may be there, and the press is the answer that breaks nothing.
        return true;
    }
};
