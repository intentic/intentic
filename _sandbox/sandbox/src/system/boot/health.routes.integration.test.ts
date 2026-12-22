import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { credentialDigest, loopbackProof, proofKeyOf } from "@intentic/sandbox-contract/protocol/doors/loopback-proof";
import { DaemonHealthSchema } from "@intentic/sandbox-contract/schemas/system";
import { sandboxIdFromToken } from "@intentic/sandbox-contract/tunnel-ids";
import { unstubbed } from "@intentic/testing";
import { Hono } from "hono";
import { LISTENER_HEADER, LOOPBACK_LISTENER } from "../../auth/proofs/listener.js";
import type { Services } from "../../composition.js";
import { testConfig } from "../../env.config.testing.js";
import { grantFiles } from "../../hosts/enrollment/file-access.js";
import { HOST_PEER } from "../../hosts/host-peer.js";
import { filePeerStore } from "../../peers/peer-store.js";
import { healthRawRoutes } from "./health.routes.js";

// A machine agent's loopback challenge on /health: answered only on the loopback port, only for a credential this daemon
// issued (a computer's device token, or its files', on a real temp /history), and keyed so that nothing else could answer it.
// HOME is a temp dir, since a sync enrollment writes authorized_keys there.

process.env["HOME"] = mkdtempSync(join(tmpdir(), "health-proof-"));
const historyRoot = mkdtempSync(join(tmpdir(), "health-proof-history-"));
const CONNECT = "connect-token";
const SANDBOX = sandboxIdFromToken(CONNECT) ?? "";
const hosts = filePeerStore(historyRoot, HOST_PEER.store);
const CHALLENGE = "a".repeat(64);

const app = (): Hono => {
    const hono = new Hono();
    const routes = healthRawRoutes({
        config: { ...testConfig, connectToken: CONNECT, historyRoot },
        boot: unstubbed<Services["boot"]>("boot", { progress: () => ({ ready: true, startedAt: 0, steps: [] }) }),
        announcer: unstubbed<Services["announcer"]>("announcer", { status: () => ({ state: "off" }) }),
        reach: unstubbed<Services["reach"]>("reach", { status: () => ({ state: "off" }) }),
        auth: undefined,
        hosts,
    });
    hono.get("/health", routes["GET /health"]);
    return hono;
};

const proofOf = async (token: string, { loopback = true, challenge = CHALLENGE } = {}): Promise<string | undefined> => {
    const query = `?proof=${challenge}&proofKey=${proofKeyOf(credentialDigest(token))}`;
    const response = await app().request(`/health${query}`, { headers: loopback ? { [LISTENER_HEADER]: LOOPBACK_LISTENER } : {} });
    return DaemonHealthSchema.parse(await response.json()).proof;
};

const linked = async (): Promise<string> => (await hosts.enroll(hosts.mintPairing("rog").token))?.token ?? "";

test("a host link's challenge on the loopback port is answered with the proof only its digest can make", async () => {
    const link = await linked();
    expect(await proofOf(link)).toBe(loopbackProof(credentialDigest(link), SANDBOX, CHALLENGE));
});

test("a sync token's challenge is answered from the file access it opens", async () => {
    const { token } = await grantFiles({ hosts }, { key: "ssh-ed25519 AAAAproof proof", mode: "mirror" }, {});
    expect(await proofOf(token)).toBe(loopbackProof(credentialDigest(token), SANDBOX, CHALLENGE));
});

// Through the tunnel a stranger holding the loopback port could ask for the proof and hand it back to the agent.
test("nothing is proven off the loopback port, for a credential nobody holds, or for a challenge of the wrong shape", async () => {
    const link = await linked();
    expect(await proofOf(link, { loopback: false })).toBeUndefined();
    expect(await proofOf("ihost_someone-else")).toBeUndefined();
    expect(await proofOf(link, { challenge: "short" })).toBeUndefined();
});
