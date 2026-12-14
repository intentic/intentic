import { S2sDirectoryQuerySchema, S2sListingInputSchema } from "@intentic/sandbox-contract/schemas/s2s";
import { S2sListingPlatformInputSchema } from "@intentic/sandbox-contract/schemas/s2s-listing";
import type { Context } from "hono";
import type { AppEnv } from "../../app-env.js";
import type { Services } from "../../composition.js";
import { defineRawRoutes } from "../../http/raw-route-server.js";
import { type AskerDeps, askerOf, mayUse } from "../askers.js";
import { askerDepsOf } from "../s2s-wiring.js";
import type { S2sDirectory } from "./directory-slice.js";
import { isListedOnRefusal } from "./listed-on.js";

// The directory's routes (RAW_ROUTES, schemas/s2s-directory.ts): this sandbox's card, served with no credential while it
// is listed; the listing the Identity section reads and a person sets; the other platforms it is listed on besides its
// home (schemas/s2s-listing.ts), each added by the consent a person's session asks for there; and a search, which the
// `messages` command makes with its turn proof. A hit's contact is cut to the contacts the caller may use, as GET
// /s2s/contacts cuts them.

export const directoryRoutesOf = (directory: S2sDirectory, askers: AskerDeps) => ({
    "GET /s2s/card": async (c: Context<AppEnv>) => {
        const card = await directory.listing.card();
        return card === undefined ? c.json({ error: "this sandbox is not listed in a directory" }, 404) : c.json(card);
    },
    "GET /s2s/me/listing": async (c: Context<AppEnv>) => c.json(await directory.listing.view()),
    "PUT /s2s/me/listing": async (c: Context<AppEnv>) => {
        // allow(silent-catch): a body that is not JSON reads as none, which the schema then refuses.
        const raw: unknown = await c.req.json().catch(() => undefined);
        const input = S2sListingInputSchema.safeParse(raw ?? {});
        if (!input.success) {
            return c.json(
                { error: `that is no listing: ${input.error.issues[0]?.path.join(".") ?? ""} ${input.error.issues[0]?.message ?? ""}`.trim() },
                400,
            );
        }
        const view = await directory.listing.put(input.data);
        // The directory is told now, past the answer; the timer retries what does not land.
        directory.listing.kick();
        return c.json(view);
    },
    "GET /s2s/me/listing/platforms": async (c: Context<AppEnv>) => c.json(await directory.listedOn.view()),
    "POST /s2s/me/listing/platforms": async (c: Context<AppEnv>) => {
        // allow(silent-catch): a body that is not JSON reads as none, which the schema then refuses.
        const raw: unknown = await c.req.json().catch(() => undefined);
        const input = S2sListingPlatformInputSchema.safeParse(raw ?? {});
        if (!input.success) {
            return c.json({ error: "name the platform to be listed on by its api's https origin: { platform }" }, 400);
        }
        // The consent names the account of the person whose session asks, never one a request names.
        const account = c.get("identity")?.email.toLowerCase();
        if (account === undefined) {
            return c.json({ error: "a consent names the account of the person who asks for it, and no one is signed in to this request" }, 403);
        }
        const answer = await directory.listedOn.add(input.data.platform, account);
        if (isListedOnRefusal(answer)) {
            return c.json({ error: answer.refused }, answer.status);
        }
        // Its card goes there now, past the answer, once the platform has pinned this identity; until then it answers 404,
        // which the timer retries.
        directory.listedOn.kick();
        return c.json(answer);
    },
    "DELETE /s2s/me/listing/platforms/{host}": async (c: Context<AppEnv>) => {
        const host = c.req.param("host") ?? "";
        const view = await directory.listedOn.remove(host);
        if (view === undefined) {
            return c.json({ error: `this sandbox is not listed on ${host.slice(0, 255)}` }, 404);
        }
        directory.listedOn.kick();
        return c.json(view);
    },
    "GET /s2s/directory": async (c: Context<AppEnv>) => {
        const query = S2sDirectoryQuerySchema.safeParse(c.req.query());
        if (!query.success) {
            return c.json(
                { error: `that is no search: ${query.error.issues[0]?.path.join(".") ?? ""} ${query.error.issues[0]?.message ?? ""}`.trim() },
                400,
            );
        }
        const asker = await askerOf(askers, c);
        const outcome = await directory.search(query.data, (row) => mayUse(asker, row.scope));
        switch (outcome.kind) {
            case "ok":
                return c.json(outcome.results);
            case "no-platform":
                return c.json({ error: "this sandbox has no platform, so no directory to search" }, 503);
            case "unreachable":
                return c.json({ error: `the directory could not be reached: ${outcome.error}` }, 503);
            case "refused":
                return c.json({ error: `the directory refused the search: ${outcome.error}` }, 502);
        }
    },
});

export const s2sDirectoryRawRoutes = defineRawRoutes((services: Pick<Services, "s2sDirectory" | "agents" | "ownerEmail" | "members">) =>
    directoryRoutesOf(services.s2sDirectory, askerDepsOf(services)),
);
