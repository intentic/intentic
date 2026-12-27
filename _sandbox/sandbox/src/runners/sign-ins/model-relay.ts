import { join } from "node:path";
import type { Context } from "hono";
import { z } from "zod";
import type { AppEnv } from "../../app-env.js";
import { signedPayloads } from "../../auth/signed-payload.js";
import { tokenEquals } from "../../auth/token-equals.js";
import type { Config } from "../../env.config.js";
import { presentedToken } from "../../http/presented-token.js";
import { loadOrMintKey } from "../../store/plain-files/minted-key.js";
import type { ParentSignIns } from "./parent-sign-ins.js";

/* WHERE A LOOP ON A RUNNER SENDS ITS MODEL REQUESTS. A loop is configured with a base URL and a bearer when it starts, and
   an OpenCode server keeps them for every turn it serves. The parent's address and this runner's token would do, and the
   agent's own shell could then read the token that opens every one of the parent's runner doors. So a loop is given an
   address on this daemon's loopback instead, signed for one source, with the translator's fixed bearer as any routed
   loop has it (agent/providers/translator-gateway.ts), and the runner's token is added here, on the way out. */

const PARENT_MODELS_PATH = "/parent-models";
const KEY_FILE = "parent-models.key";

export interface ModelRelay {
    // Where a loop here sends `source`'s model requests (runner-protocol.ts runnerModelsUrl) when the sign-in for it is this
    // daemon's parent's; undefined on a sandbox, which has its own.
    readonly baseUrlFor: (source: string) => Promise<string | undefined>;
    // `ALL /parent-models/{session}/*`.
    readonly route: (c: Context<AppEnv>) => Promise<Response>;
}

export const createModelRelay = (deps: {
    readonly config: Pick<Config, "translator" | "sandbox">;
    readonly authRoot: string;
    readonly parent: () => ParentSignIns | undefined;
}): ModelRelay => {
    const sessions = signedPayloads(() => loadOrMintKey(join(deps.authRoot, KEY_FILE)), z.object({ s: z.string().min(1) }), { domain: "parent-models:" });
    return {
        baseUrlFor: async (source) =>
            deps.parent() === undefined ? undefined : `http://127.0.0.1:${String(deps.config.sandbox.port)}${PARENT_MODELS_PATH}/${await sessions.sign({ s: source })}`,
        route: async (c) => {
            const session = c.req.param("session") ?? "";
            const parent = deps.parent();
            const source = (await sessions.verify(session))?.s;
            // An address this daemon did not sign, or any on one with no parent, is no address.
            if (source === undefined || parent === undefined) {
                return Response.json({ error: "unknown model session" }, { status: 404 });
            }
            const { token } = deps.config.translator;
            if (token === "" || !tokenEquals(presentedToken(c.req.raw.headers), token)) {
                return Response.json({ error: "this door takes the model translator's bearer" }, { status: 401 });
            }
            const url = new URL(c.req.url);
            const rest = `${url.pathname.slice(`${PARENT_MODELS_PATH}/${session}`.length)}${url.search}`;
            return await parent.model(source, c.req.raw, rest);
        },
    };
};
