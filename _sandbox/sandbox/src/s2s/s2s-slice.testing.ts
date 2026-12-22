import { join } from "node:path";
import { unstubbed } from "@intentic/testing";
import type { SliceFakeContext } from "../harness/slice-fake.testing.js";
import { fileContactsStore, s2sContactsDocument } from "./contacts/contacts-store.js";
import { sqliteThreadsStore } from "./messages/threads-store.js";
import { openS2sDb } from "./store/s2s-db.js";
import type { S2s } from "./s2s-service.js";
import type { S2sSlice } from "./s2s-slice.js";

// The sandbox-to-sandbox slice as route suites stand it up (harness/route-services.testing.ts): the message store and the
// threads in it, real, on the suite's own history volume (where the account door files a drop and a bundle packs them),
// and the contacts, real and empty, so a send has none to go over. What crosses to another sandbox (the outbox, admission,
// the inbox door) is unstubbed: a suite about that stands two daemons up (s2s.testing.ts). Only no other sandbox's address
// answers, and the outbox's settle listener is a no-op, since the messages routes register it as the app is built (first-settle.ts). Not part of the build.

export const s2sSliceFake = (context: Pick<SliceFakeContext, "historyRoot">) => {
    const store = openS2sDb(context.historyRoot);
    return {
        s2s: unstubbed<S2s>("s2s", {
            store,
            contacts: fileContactsStore(join(context.historyRoot, s2sContactsDocument.path)),
            threads: sqliteThreadsStore(store),
            outbox: unstubbed<S2s["outbox"]>("s2s.outbox", { onSettled: () => undefined }),
            core: unstubbed<S2s["core"]>("s2s.core", {
                deps: unstubbed<S2s["core"]["deps"]>("s2s.core.deps", {
                    zone: undefined,
                    resolve: async (host) => ({ ok: false, code: "unreachable", message: `${host} did not answer` }),
                }),
            }),
        }),
    } satisfies Partial<S2sSlice>;
};
