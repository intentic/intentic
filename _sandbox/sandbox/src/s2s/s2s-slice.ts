import { claimedHere } from "../system/project-claims.js";
import { currentRepos } from "../workspace/watch/repo-watch.js";
import type { AddressIo } from "@intentic/sandbox-contract/s2s";
import type { CompositionCore, Services } from "../composition.js";
import { rosterReader } from "../auth/members/member-caller.js";
import { publishRuntimeChange } from "../seams/runtime-feed.js";
import { defineSlice } from "../seams/slice.js";
import { chatDoorsOf } from "./chats/chat-doors.js";
import { nodeTxtResolver } from "./identity/identity-domains.js";
import { h2Pool } from "./h2-pool.js";
import { ingressDirectory, listedAtOf } from "./directory/directory-platform.js";
import { createS2s, type S2s } from "./s2s-service.js";
import { livePushes } from "./live/live-push.js";
import { createLiveRelay, platformRelay } from "./live/live-relay.js";
import { fileMirrorStore } from "./files/mirror-store.js";
import { type ContactMirrors, createContactMirrors } from "./files/mirrors.js";
import { publicAddressOf } from "../env.config.js";
import { hostProblem, hostUrl, identityFetcher } from "./s2s-wiring.js";

// The sandbox-to-sandbox contacts, inbox and outbox as a member of the daemon's services (`services.s2s`), and what runs
// beside them while the daemon is up: the outbox's retries, and the rotation notice sent whenever the key changes.

export interface S2sSlice {
    // Contacts, the one admission, the inbox's kinds and threads, and the one outbox (s2s-service.ts).
    readonly s2s: S2s;
    // The mirror of the files each contact shares with this sandbox, under refs/mirrors (files/mirrors.ts).
    readonly contactMirrors: ContactMirrors;
}

// the daemon's one set of kept HTTP/2 connections to other sandboxes' hosts (h2-pool.ts), each closed
// once unused for ten minutes, all of them with the process.
const kept = h2Pool(async (url: string, init: RequestInit): Promise<Response> => fetch(url, init));
const daemonFetch = kept.fetch;

/**
 * How this daemon reaches other sandboxes' addresses: its zone, the hosts it refuses (every loopback, private and
 * link-local one, unless the development switch lets two local daemons talk), and DNS TXT with the identity fetch.
 */
export const daemonAddressing = (config: CompositionCore["config"]) => {
    const { zone } = publicAddressOf(config);
    const problem = (host: string): string | undefined => (config.s2sPrivateHosts ? undefined : hostProblem(host, zone));
    const addressIo: AddressIo = { resolveTxt: nodeTxtResolver, fetchIdentity: identityFetcher(daemonFetch, hostUrl, problem) };
    return { zone, problem, addressIo };
};

export const s2sSlice = defineSlice<S2sSlice>({
    build: ({ config, authRoot, logger, databases, whole }: Pick<CompositionCore, "config" | "authRoot" | "logger" | "databases" | "whole">) => {
        const { zone, problem, addressIo } = daemonAddressing(config);
        // Read through `whole` when they run: the contacts and the calls are made just below, the trash and the roster beside.
        const contactMirrors = createContactMirrors({
            root: config.workspaceRoot,
            store: fileMirrorStore(config.historyRoot),
            contacts: () => whole().s2s.contacts,
            call: async (row, method, input, signal) => whole().s2s.calls.client.call(row, method, input, signal),
            trash: async (abs, rel) => whole().files.trash.put(abs, rel),
            ownerEmail: async () => whole().ownerEmail(),
            now: Date.now,
            logger,
            changed: () => publishRuntimeChange("messages"),
        });
        // The platform alone knows the claims. A failed look does not mean they were withdrawn.
        let claims: readonly string[] = [];
        return {
            contactMirrors,
            s2s: createS2s({
                historyRoot: config.historyRoot,
                about: async () => {
                    const [{ listing }, here, repos] = await Promise.all([whole().s2sDirectory.listing.view(), claimedHere(config), currentRepos(config.workspaceRoot)]);
                    if (here.ok) {
                        claims = here.projects;
                    }
                    return { description: listing.description, projects: [...claims, ...repos] };
                },
                databases,
                authRoot,
                // Read through `whole` when asked: the identity and the roster are composed beside this slice.
                identity: () => whole().s2sIdentity,
                addressIo,
                urlOf: hostUrl,
                fetch: daemonFetch,
                hostProblem: problem,
                zone,
                roster: rosterReader(whole),
                now: Date.now,
                logger,
                // Every open window's Contacts page and badge read again the moment a message or a contact moves, and each
                // contact is weighed against its mirror (a share granted, changed or withdrawn).
                changed: () => {
                    publishRuntimeChange("messages");
                    contactMirrors.reconcile();
                },
                typingChanged: () => publishRuntimeChange("typing"),
                live: {
                    changed: () => publishRuntimeChange("live-calls"),
                    relay: createLiveRelay(platformRelay(config), Date.now),
                    push: livePushes(() => whole().pushSender),
                },
                warm: kept.warm,
                chats: chatDoorsOf(whole),
                mirrorOf: contactMirrors.status,
                listedAt: listedAtOf(ingressDirectory(config)),
            }),
        };
    },
});

/**
 * Tries the outbox's entries as each falls due, replaces the wake secret a person off the roster since held (at boot here;
 * after that on each `access.revoked`, auth/members/revoke-held.ts), and tells every contact of a key change, and at boot
 * of a host other than the one it was last told (the host is this process's configuration), and works out how the pictures
 * of messages from before that was done look; answers the stop. Unref'd: it never holds the daemon up.
 */
export const startS2s = (services: Pick<Services, "s2s" | "s2sIdentity" | "events" | "logger">): (() => void) => {
    const stopOutbox = services.s2s.outbox.start();
    const sweepLeavers = (): void => {
        void services.s2s.sweepLeavers().catch((error: Error) => services.logger.warn({ err: error }, "s2s: replacing a departed person's wake secret failed"));
    };
    sweepLeavers();
    void services.s2s.announceMove().catch((error: Error) => services.logger.warn({ err: error }, "s2s: telling the contacts where this sandbox is now failed"));
    // A contact's large files come ahead of their message: those whose message never did.
    void services.s2s.sweepLarge().catch((error: Error) => services.logger.warn({ err: error }, "s2s: large files no message came for could not be removed"));
    const stopping = new AbortController();
    void services.s2s.looks.catchUp(stopping.signal).catch((error: Error) => services.logger.warn({ err: error }, "s2s: working out how earlier messages' pictures look failed"));
    const unsubscribes = [
        services.events.subscribe("access.revoked", sweepLeavers),
        services.s2sIdentity.onRotated(() => {
            void services.s2s.announceRotation().catch((error: Error) => services.logger.warn({ err: error }, "s2s: telling the contacts of a new key failed"));
        }),
    ];
    return () => {
        stopOutbox();
        stopping.abort();
        for (const unsubscribe of unsubscribes) {
            unsubscribe();
        }
    };
};
