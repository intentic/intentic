import type { RawRoutes } from "@intentic/contract-serve";
import { json } from "../../transport";
import { identityDocument } from "./s2sIdentity";
import { fileOf, mediaOf, pictureOf } from "./s2sThreads";

// What an s2s call answers outside the contract's procedures (s2s.handler.ts): the public identity document, which any
// sandbox may read, and a message's file: its bytes, a smaller picture of it, and a recording as it is played. Spread into daemon/raw.ts's table.
export const s2sRoutes = {
    "GET /s2s/identity": ({ url }) => json(identityDocument(url)),
    "GET /s2s/messages/{id}/files/{name}": ({ param }) => fileOf(param(`id`), param(`name`)),
    "GET /s2s/messages/{id}/pictures/{name}": ({ param }) => pictureOf(param(`id`), param(`name`)),
    "GET /s2s/media/{ticket}": ({ param, request }) => mediaOf(param(`ticket`), request),
} satisfies RawRoutes;
