import type { RawRoutes } from "@intentic/contract-serve";
import { json } from "../../transport";
import { identityDocument } from "./s2sIdentity";
import { fileOf } from "./s2sThreads";

// What an s2s call answers outside the contract's procedures (s2s.handler.ts): the public identity document, which any
// sandbox may read, and a message's file, its bytes. Spread into daemon/raw.ts's table.
export const s2sRoutes = {
    "GET /s2s/identity": ({ url }) => json(identityDocument(url)),
    "GET /s2s/messages/{id}/files/{name}": ({ param }) => fileOf(param(`id`), param(`name`)),
} satisfies RawRoutes;
