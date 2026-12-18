import type { Hono } from "hono";
import { createApp } from "../../app.js";
import type { AppEnv } from "../../app-env.js";
import { services } from "../../harness/route-services.testing.js";
import { rejectAuth } from "../auth-slice.testing.js";
import { ForbiddenError, type Proof, type ProvenCaller } from "../auth.js";

// The two doors over the daemon's HTTP surface: the machine that runs the sandbox has a code made over its own session,
// and a device with no session trades the code for the owner's.

const OWNER = "o@x.com";

const mintSession = async (proof: Proof) => ({ token: `sess:${proof.email}:${proof.methods.join("+")}`, expiresAt: 42 });

// The owner, as the roster answers a proof for them; anyone else is a stranger.
const roster = async (proof: Proof): Promise<ProvenCaller> => {
    if (proof.email !== OWNER) {
        throw new ForbiddenError("not authorized for this sandbox");
    }
    return { ...proof, tier: "owner" };
};

// A daemon whose bearer middleware admits the owner proven by `methods`.
const daemon = (methods: Proof["methods"]): Hono<AppEnv> => {
    const caller: ProvenCaller = { email: OWNER, methods, tier: "owner" };
    const admit = async () => caller;
    return createApp(services({ ownerEmail: async () => OWNER, auth: { authorize: admit, authorizeOwner: async () => {}, authorizeProven: roster, mintSession } }));
};

const post = async (app: Hono<AppEnv>, path: string, body?: unknown): Promise<Response> =>
    app.request(path, {
        method: "POST",
        headers: { authorization: "Bearer x", ...(body === undefined ? {} : { "content-type": "application/json" }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

test("the machine's own session has a code made, and the code becomes the owner's session once", async () => {
    const app = daemon(["host"]);
    const made = await post(app, "/system/session/codes");
    expect(made.status).toBe(200);
    const { code, email } = (await made.json()) as { code: string; email: string };
    expect(email).toBe(OWNER);

    const signedIn = await post(app, "/system/session/code", { code });
    expect(signedIn.status).toBe(200);
    expect(await signedIn.json()).toEqual({ token: `sess:${OWNER}:host-code`, expiresAt: 42, email: OWNER });
    expect((await post(app, "/system/session/code", { code })).status).toBe(403);
});

test("a browser's session, the owner's own included, has no code made", async () => {
    expect((await post(daemon(["google"]), "/system/session/codes")).status).toBe(403);
    expect((await post(daemon(["host-code"]), "/system/session/codes")).status).toBe(403);
});

test("a code nobody made, or no code at all, opens nothing", async () => {
    const app = daemon(["host"]);
    expect((await post(app, "/system/session/code", { code: "AAAAA-AAAAA" })).status).toBe(403);
    expect((await post(app, "/system/session/code", {})).status).toBe(400);
    const anonymous = createApp(services({ auth: { authorize: rejectAuth, authorizeOwner: rejectAuth, authorizeProven: roster, mintSession } }));
    expect((await post(anonymous, "/system/session/codes")).status).toBe(401);
});
