import type { Services } from "../../composition.js";
import { connectedTranslatorProviders, TRANSLATOR_BINARY_MISSING } from "../../agent/providers/translator.js";
import { engineReady } from "../../engines/engine-resolve.js";
import { CODEX_BINARY_MISSING, codexBinary } from "./codex-path.js";

// Whether Codex can serve a turn, for the health probe's tooltip; the refusal of a turn planned anyway says the same words
// (codex-provider.ts codexRoute). Distinguishes a subscription nobody connected from a translator pack that isn't
// installed, via the auth-dir on disk, not the Management API.

export const NO_TRANSLATOR = "This sandbox has no model translator, so Codex can't run here. Run a sandbox built from the published image.";
export const CONNECT_CHATGPT = "Connect your ChatGPT subscription in Sandbox ▸ Agent to run Codex.";

/** What keeps Codex from serving a turn; undefined when nothing does. */
export const codexUnready = async (services: Pick<Services, "authRoot" | "cliProxy" | "config">): Promise<string | undefined> => {
    // Checked first: true for every credential path, and a core image carries the SDK but not the CLI it names.
    if ((await codexBinary()) === undefined) {
        return CODEX_BINARY_MISSING;
    }
    if (services.config.openaiApiKey !== "") {
        return undefined;
    }
    if (services.config.translator.url === "") {
        return NO_TRANSLATOR;
    }
    if ((await services.cliProxy.accounts()).codex.length > 0) {
        return undefined;
    }
    // No account here means nobody connected one, or the translator can't run; the auth-dir tells them apart.
    return (await connectedTranslatorProviders(services.authRoot)).has("codex") && !(await engineReady("translator")) ? TRANSLATOR_BINARY_MISSING : CONNECT_CHATGPT;
};
