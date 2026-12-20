import { AudienceSchema } from "@intentic/sandbox-contract/schemas/settings";
import { z } from "zod";
import { defineDocument } from "../store/evolution/documents.js";

// The words a person once chose for their own editor on this sandbox (developer or maker), by the address they signed in
// with. NO LONGER READ OR WRITTEN (2026-12-20): the sandbox's mode alone decides the words now (audience.routes.ts). The
// document stays registered so a file kept from before is still a known document on the history volume, carried on a
// move like the other per-person records, and harmless: nothing reads it.
export const memberAudienceDocument = defineDocument({
    root: "history",
    path: "member-audience.json",
    // Each person's own choice of which words their editor used here (developer or maker), keyed by sign-in address.
    // Carried: it is theirs. No longer read.
    portability: "carry",
    schema: z.object({ members: z.record(z.string(), AudienceSchema) }),
});
