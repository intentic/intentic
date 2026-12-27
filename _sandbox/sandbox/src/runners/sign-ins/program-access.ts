import { join } from "node:path";
import { errorMessage } from "@intentic/base/errors";
import type { Context } from "hono";
import { z } from "zod";
import type { AppEnv } from "../../app-env.js";
import { signedPayloads } from "../../auth/signed-payload.js";
import type { Config } from "../../env.config.js";
import { presentedToken } from "../../http/presented-token.js";
import { opt } from "../../opt.js";
import { loadOrMintKey } from "../../store/plain-files/minted-key.js";
import { LentAccessSchema, tokenMark } from "./access-token.js";
import type { LentProgram } from "./lent-stores.js";
import type { ParentSignIns } from "./parent-sign-ins.js";

/* WHERE A VENDOR'S PROGRAM ON A RUNNER GETS ITS NEXT ACCESS TOKEN. The program renews nothing itself: it runs a command it was
   started with, a while before its token ends and again when the vendor turns one down, and takes what that prints. The
   command asks this daemon, on a bearer signed for one account of the parent's, and this daemon asks the parent
   (vendor-cli-access.ts), so the runner's own token stays out of the program's environment, as model-relay.ts keeps it. */

const PARENT_ACCESS_PATH = "/parent-access";
// The models relay's key; the domain keeps an address of the one from passing as the other.
const KEY_FILE = "parent-models.key";
// Grok Build ends the command after seven seconds and carries on with the token it has.
const COMMAND_TIMEOUT_SECONDS = 6;

export interface ProgramAccess {
    // The shell command a program here is given for `account`'s access tokens; undefined on a sandbox, whose program signs in
    // from its own home. The same words each time: they are part of what tells the program's process from another.
    readonly commandFor: (program: LentProgram, account: string) => Promise<string | undefined>;
    // `POST /parent-access`.
    readonly route: (c: Context<AppEnv>) => Promise<Response>;
}

export const createProgramAccess = (deps: { readonly config: Pick<Config, "sandbox">; readonly authRoot: string; readonly parent: () => ParentSignIns | undefined }): ProgramAccess => {
    const sessions = signedPayloads(() => loadOrMintKey(join(deps.authRoot, KEY_FILE)), z.object({ p: z.enum(["grokBuild"]), a: z.string().min(1) }), { domain: "parent-access:" });
    // The mark of the token each program was last given: a program that asks to replace its token does not say which it had.
    const given = new Map<string, string>();
    return {
        commandFor: async (program, account) => {
            if (deps.parent() === undefined) {
                return undefined;
            }
            const url = `http://127.0.0.1:${String(deps.config.sandbox.port)}${PARENT_ACCESS_PATH}`;
            const bearer = await sessions.sign({ p: program, a: account });
            // GROK_AUTH_EXPIRED is the program's word for "the one I have is no good, or soon won't be".
            return `curl -fsS --noproxy '*' --max-time ${String(COMMAND_TIMEOUT_SECONDS)} -X POST -H 'authorization: Bearer ${bearer}' "${url}?replace=\${GROK_AUTH_EXPIRED:-0}"`;
        },
        route: async (c) => {
            const bearer = presentedToken(c.req.raw.headers);
            const parent = deps.parent();
            const session = await sessions.verify(bearer);
            if (session === undefined || parent === undefined) {
                return Response.json({ error: "unknown session" }, { status: 401 });
            }
            const replacing = c.req.query("replace") === "1" ? given.get(bearer) : undefined;
            try {
                const answer = await parent.call({ store: session.p, call: "access", args: [session.a, ...(replacing === undefined ? [] : [replacing])] });
                const access = answer.lends ? LentAccessSchema.optional().parse(answer.value) : undefined;
                if (access === undefined) {
                    return Response.json({ error: "this sign-in is gone" }, { status: 410 });
                }
                given.set(bearer, tokenMark(access.token));
                // An OAuth token answer without the refresh token, which is what the program reads.
                return Response.json(
                    { access_token: access.token, expires_in: access.expiresInSeconds, ...opt("issuer", access.issuer) },
                    { headers: { "cache-control": "no-store" } },
                );
            } catch (error) {
                return Response.json({ error: errorMessage(error) }, { status: 502 });
            }
        },
    };
};
