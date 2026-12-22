import { directoryContract } from "@intentic/sandbox-contract/contracts/directory.contract";
import { implement } from "@orpc/server";
import type { OrpcContext } from "../../app-env.js";
import type { Services } from "../../composition.js";
import { defineRawRoutes } from "../../http/raw-route-server.js";
import { type AskerDeps, askerOf, mayUse } from "../askers.js";
import { refusedWith, unlessRefused } from "../../http/refusal.js";
import type { S2sDirectory } from "./directory-slice.js";

// The directory (contracts/directory.contract.ts, schemas/s2s-directory.ts): the listing the Identity section reads and a
// person sets; the other platforms this sandbox is listed on besides its home (schemas/s2s-listing.ts), each added by the
// consent a person's session asks for there; and a search, which the `messages` command makes with its turn proof. A hit's
// contact is cut to the contacts the caller may use, as `contacts.list` cuts them.

// The directory read as a call is answered, never as the router is built: a composition may serve it with none.
export const createDirectoryRoutes = (services: Pick<Services, "s2sDirectory">, askers: AskerDeps) => {
    const i = implement(directoryContract).$context<OrpcContext>();
    return {
        listing: i.listing.handler(async () => services.s2sDirectory.listing.view()),
        setListing: i.setListing.handler(async ({ input }) => {
            const { listing } = services.s2sDirectory;
            const view = await listing.put(input);
            // The directory is told now, past the answer; the timer retries what does not land.
            listing.kick();
            return view;
        }),
        platforms: i.platforms.handler(async () => services.s2sDirectory.listedOn.view()),
        addPlatform: i.addPlatform.handler(async ({ input, context }) => {
            const { listedOn } = services.s2sDirectory;
            // The consent names the account of the person whose session asks, never one a request names.
            const account = context.identity?.email.toLowerCase();
            if (account === undefined) {
                throw refusedWith(403, "a consent names the account of the person who asks for it, and no one is signed in to this request");
            }
            const consent = unlessRefused(await listedOn.add(input.platform, account));
            // Its card goes there now, past the answer, once the platform has pinned this identity; until then it answers 404,
            // which the timer retries.
            listedOn.kick();
            return consent;
        }),
        removePlatform: i.removePlatform.handler(async ({ input: { host } }) => {
            const { listedOn } = services.s2sDirectory;
            const view = await listedOn.remove(host);
            if (view === undefined) {
                throw refusedWith(404, `this sandbox is not listed on ${host.slice(0, 255)}`);
            }
            listedOn.kick();
            return view;
        }),
        search: i.search.handler(async ({ input, context }) => {
            const asker = await askerOf(askers, context);
            const outcome = await services.s2sDirectory.search(input, (row) => mayUse(asker, row.scope));
            switch (outcome.kind) {
                case "ok":
                    return outcome.results;
                case "no-platform":
                    throw refusedWith(503, "this sandbox has no platform, so no directory to search");
                case "unreachable":
                    throw refusedWith(503, `the directory could not be reached: ${outcome.error}`);
                case "refused":
                    throw refusedWith(502, `the directory refused the search: ${outcome.error}`);
            }
        }),
    };
};

// This sandbox's card, served with no credential while it is listed.
export const s2sDirectoryRawRoutes = defineRawRoutes((services: Pick<Services, "s2sDirectory">) => ({
    "GET /s2s/card": async (c) => {
        const card = await services.s2sDirectory.listing.card();
        return card === undefined ? c.json({ error: "this sandbox is not listed in a directory" }, 404) : c.json(card);
    },
}));
