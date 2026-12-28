import { defineRawRoutes } from "../../http/raw-route-server.js";
import { mistralRelay, type MistralRelayDeps } from "./mistral-relay.js";

export const mistralRelayRawRoutes = defineRawRoutes((services: MistralRelayDeps) => ({
    // The translator's requests to a Mistral key's endpoint, put the way Mistral takes them (mistral-relay.ts).
    "POST /mistral-relay/{id}/v1/chat/completions": mistralRelay(services),
}));
