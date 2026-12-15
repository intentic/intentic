import { WebExtPresentationSchema, webextPresentationUrl } from "@intentic/sandbox-contract/webext";
import { type SandboxKey, sandboxKey, store } from "../store.js";

// What a paired sandbox is called and its logo, as its owner set them in the platform (2026-12-15), so the popup shows
// each sandbox the way the app's switcher does rather than as a name from its pairing code alone. Read from the
// sandbox's own copy (GET /system/webext/presentation, on this browser's token) when its socket opens, at most once an
// hour per sandbox while this worker lives. A sandbox too old to answer, or one out of reach, leaves what was kept.

const ASK_TIMEOUT_MS = 10_000;
const AT_MOST_EVERY_MS = 60 * 60_000;
// The pairing code's own cap on a name (webext-links.ts), so a renamed sandbox is held to the same.
const NAME_LIMIT = 80;

const asked = new Map<SandboxKey, number>();

export const refreshPresentation = async (url: string): Promise<void> => {
    const key = sandboxKey(url);
    const last = asked.get(key);
    if (last !== undefined && Date.now() - last < AT_MOST_EVERY_MS) {
        return;
    }
    asked.set(key, Date.now());
    const sandbox = await store.sandbox(key);
    if (sandbox === undefined) {
        return;
    }
    const answer = await fetch(webextPresentationUrl(sandbox.url), {
        headers: { authorization: `Bearer ${sandbox.token}` },
        signal: AbortSignal.timeout(ASK_TIMEOUT_MS),
    })
        .then(async (response) => (response.ok ? WebExtPresentationSchema.safeParse(await response.json()) : undefined))
        // allow(silent-catch): out of reach or not answering is the same as an old sandbox: what was kept stays
        .catch(() => undefined);
    if (answer?.success !== true) {
        return;
    }
    const { name, image } = answer.data;
    const logo = image?.startsWith("data:image/") === true ? image : undefined;
    // Written only when it changed: every write wakes an open popup to draw again.
    if (logo !== (await store.logo(key))) {
        await store.setLogo(key, logo);
    }
    const named = name?.trim().slice(0, NAME_LIMIT);
    if (named !== undefined && named !== "" && named !== sandbox.name) {
        await store.rename(key, named);
    }
};
