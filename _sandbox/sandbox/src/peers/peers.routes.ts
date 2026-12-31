import { peersContract } from "@intentic/sandbox-contract/contracts/peers.contract";
import { implement } from "@orpc/server";
import type { OrpcContext } from "../app-env.js";
import { ensureMaintainer } from "../auth/owner-gates.js";
import type { Services } from "../composition.js";
import { emitDefinitionToml, settingsDefinition } from "../definition/definition.js";
import { awayOnRoster } from "../hosts/away/computer-away.js";
import { backupsOnRoster } from "../hosts/backup-care/backup-care.js";
import { ciDiskOnRoster } from "../hosts/ci-disk/ci-disk-watch.js";
import { manageDeviceSandbox } from "../hosts/device-reports.js";
import { HOST_PEER, hostSummaries } from "../hosts/host-peer.js";
import { PHONE_PEER, phoneSummaries } from "../phones/phone-peer.js";
import { labelRunner } from "../runners/naming/runner-label.js";
import { RUNNER_PEER, runnerSummaries } from "../runners/runner-peer.js";
import { refusedWith } from "../http/refusal.js";
import { mintDownloadPass } from "../webext/download-pass.js";
import { WEBEXT_PEER, webextSummaries } from "../webext/webext-peer.js";
import type { PeerDoor } from "./peer.js";
import type { PeerHub } from "./peer-hub.js";
import { scopesOf } from "./peer-routes.js";
import type { PeerStore } from "./peer-store.js";

// What a person does with the peers of every door (contracts/peers.contract.ts): read who is paired, mint a pairing for
// one id, and drop one. The peer's own side of its door, its socket and its enrollment, is peer-routes.ts.

// One door's pairing and its end: maintainer and up, the operating gate.
const peerPairings = <Extra>(
    services: Pick<Services, "auth" | "capabilities">,
    door: Pick<PeerDoor<{ token: string }, unknown, Record<never, never>>, "noun" | "scopesKind">,
    store: Pick<PeerStore<Extra>, "cardFor" | "mintPairing" | "revoke">,
    hub: Pick<PeerHub<never, unknown, unknown, unknown>, "disconnect">,
) => ({
    // A capability door mints only for an existing card, a runner's pairing names what it becomes.
    mint: async (headers: Headers, id: string) => {
        await ensureMaintainer(services, headers);
        if (door.scopesKind !== undefined) {
            // Through the card, as admission is: one environment of a machine is a connection of the machine's own
            // card, so re-pairing a distro is the same grant as re-pairing the PC it runs on.
            if ((await scopesOf(services, door.scopesKind, store.cardFor(id))) === undefined) {
                throw refusedWith(404, `no connected-${door.noun} capability with that id`);
            }
        } else if (id === "") {
            throw refusedWith(400, `name the ${door.noun}: ?id=<name>`);
        }
        return store.mintPairing(id);
    },
    // Drops the enrollment and the live socket; the software itself stays until removed at the keyboard.
    revoke: async (headers: Headers, id: string) => {
        await ensureMaintainer(services, headers);
        hub.disconnect(id, `this ${door.noun}'s access was revoked`);
        if (!(await store.revoke(id))) {
            throw refusedWith(404, `no such ${door.noun}`);
        }
        return { ok: true as const };
    },
});

export const createPeersRoutes = (services: Services) => {
    const os = implement(peersContract).$context<OrpcContext>();
    const hosts = peerPairings(services, HOST_PEER, services.hosts, services.hostHub);
    const browsers = peerPairings(services, WEBEXT_PEER, services.webexts, services.webextHub);
    const phones = peerPairings(services, PHONE_PEER, services.phones, services.phoneHub);
    const runners = peerPairings(services, RUNNER_PEER, services.runners, services.runnerHub);
    return {
        // With what the owner was told of each computer that went away and of each CI disk nothing keeps, and what is wrong
        // with this sandbox's own backups, which the editor's attention rows read.
        hosts: os.hosts.handler(async () => ({
            hosts: backupsOnRoster(ciDiskOnRoster(awayOnRoster(await hostSummaries(services), services.computersAway), services.ciDisks), services.backupCare),
        })),
        // Beside the token, a short code its install command carries instead (redeem-codes.ts), which the install script redeems.
        pairHost: os.pairHost.handler(async ({ input, context }) => {
            const minted = await hosts.mint(context.headers, input.query.id);
            return { ...minted, code: services.redeemCodes.mint({ kind: "device", pairToken: minted.token }, minted.expiresIn) };
        }),
        // The same gate and the same card as a pairing, checked by the mint itself, whose token nobody is told.
        keepHost: os.keepHost.handler(async ({ input, context }) => {
            const card = services.hosts.cardFor(input.query.id);
            await hosts.mint(context.headers, card);
            // The computer dials what the file says, from wherever it is installed. Before the mint, which would end the key it has.
            const sandbox = services.config.sandbox.publicUrl;
            if (sandbox === "") {
                throw refusedWith(409, "this sandbox has no public address, so a computer installed with a key file could not find it");
            }
            return { sandbox, key: await services.standingKeys.mint(card, input.query.several) };
        }),
        removeHost: os.removeHost.handler(async ({ input, context }) => {
            await ensureMaintainer(services, context.headers);
            // Before the enrollment, whose absence is a 404: a computer that never connected may still hold a key.
            await services.standingKeys.drop(input.id);
            return await hosts.revoke(context.headers, input.id);
        }),
        browsers: os.browsers.handler(async () => ({ browsers: await webextSummaries(services) })),
        pairBrowser: os.pairBrowser.handler(({ input, context }) => browsers.mint(context.headers, input.query.id)),
        passDownload: os.passDownload.handler(({ input, context }) => mintDownloadPass(services, input.upload, context.actor.reach)),
        removeBrowser: os.removeBrowser.handler(({ input, context }) => browsers.revoke(context.headers, input.id)),
        phones: os.phones.handler(async () => ({ phones: await phoneSummaries(services) })),
        pairPhone: os.pairPhone.handler(({ input, context }) => phones.mint(context.headers, input.query.id)),
        removePhone: os.removePhone.handler(({ input, context }) => phones.revoke(context.headers, input.id)),
        // The operating gate, as minting a pairing is: whoever may pair the phone may make it wakeable.
        wakePhone: os.wakePhone.handler(async ({ input: { id, ...registration }, context }) => {
            await ensureMaintainer(services, context.headers);
            if (!(await services.phones.enrolled(id))) {
                throw refusedWith(404, "no paired phone with that id");
            }
            await services.phoneWake.register(id, registration);
            return { ok: true as const };
        }),
        runners: os.runners.handler(async () => ({ runners: await runnerSummaries(services) })),
        // The two presses of the Devices view on a runner, as calls of their own (peers.contract.ts).
        addRunner: os.addRunner.handler(async function* ({ input, context }) {
            await ensureMaintainer(services, context.headers);
            yield* manageDeviceSandbox(services, input.host, { op: "runner-up", slug: input.name });
        }),
        takeDownRunner: os.takeDownRunner.handler(async function* ({ input, context }) {
            await ensureMaintainer(services, context.headers);
            const runner = (await services.runners.list()).find(({ id }) => id === input.id);
            if (runner === undefined) {
                throw refusedWith(404, "no such runner");
            }
            if (runner.host === undefined) {
                throw refusedWith(409, "this sandbox does not know which computer that runner is on: `removeRunner` forgets it here, and its container is removed on that computer.");
            }
            yield* manageDeviceSandbox(services, runner.host, { op: "runner-remove", slug: runner.id });
        }),
        pairRunner: os.pairRunner.handler(({ input, context }) => runners.mint(context.headers, input.query.id)),
        removeRunner: os.removeRunner.handler(({ input, context }) => runners.revoke(context.headers, input.id)),
        syncRunnerDefinition: os.syncRunnerDefinition.handler(async ({ input: { id }, context }) => {
            await ensureMaintainer(services, context.headers);
            const client = services.runnerHub.client(id);
            if (client === undefined) {
                throw refusedWith(409, "that runner is offline — wake its machine, then sync again.");
            }
            const toml = emitDefinitionToml(await settingsDefinition(services));
            const report = await client.applyDefinition({ toml });
            // The runner now runs exactly what was sent; adopting it here clears the drift without a reconnect.
            // The tab that pushed the settings refetches on its own mutation; every OTHER open tab hears it here.
            const announced = services.runnerHub.state(id).announced;
            if (announced !== undefined) {
                services.runnerHub.announce(id, { ...announced, definitionToml: toml });
            }
            return report;
        }),
        labelRunner: os.labelRunner.handler(async ({ input: { id, label }, context }) => {
            await ensureMaintainer(services, context.headers);
            await labelRunner(services, id, label);
            return { ok: true as const };
        }),
    };
};
