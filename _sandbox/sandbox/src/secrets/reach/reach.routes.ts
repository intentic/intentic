import { systemContract } from "@intentic/sandbox-contract/contracts/system.contract";
import { isKindOf, PEER_KINDS, type PeerKind } from "@intentic/sandbox-contract/policy/capabilities/capability-kinds";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import type { HostSummary } from "@intentic/sandbox-contract/schemas/hosts";
import type { Role } from "@intentic/sandbox-contract/schemas/roles";
import type { S2sGrants } from "@intentic/sandbox-contract/schemas/s2s";
import { REACH_DEVICE_GRANTS, type ReachDevice, type ReachLinkTerms } from "@intentic/sandbox-contract/schemas/sandbox-reach";
import type { Service } from "@intentic/sandbox-contract/schemas/services";
import { implement, ORPCError } from "@orpc/server";
import type { OrpcContext } from "../../app-env.js";
import type { Services } from "../../composition.js";
import { hostSummaries } from "../../hosts/host-peer.js";
import { opt } from "../../opt.js";
import { type ContactRow, vouchedSandboxOf } from "../../s2s/contacts/contacts-store.js";
import { buildSandboxReach, type ReachCaller, type ReachFacts } from "./reach-builder.js";
import { readPlatformRow } from "../../store/platform-row.js";
import { whereThisRuns } from "../../system/boot/announce.js";

// GET /system/reach: what this sandbox is tied to outside itself, for the account's access map (docs/architecture/accounts.md).
// Read from what the daemon stores and the connections live now, never by calling anyone: the other sandboxes are its own
// contacts, each with what it may do here and what it last said this one may do there. The builder (secrets/reach/)
// decides what the reader is told.

type DeviceCard = Extract<Capability, { kind: "device" }>;
// The peers that are not a computer: a phone and one of the owner's own browsers.
const HANDHELD_KINDS = PEER_KINDS.filter((kind) => kind !== "device");
type HandheldCard = Extract<Capability, { kind: Exclude<PeerKind, "device"> }>;

// What a set of grants lets a sandbox do beyond words and reports, in the terms both ends of a tie read; undefined when that
// is nothing.
const termsOf = (grants: S2sGrants | undefined, roles: readonly Role[]): ReachLinkTerms | undefined =>
    grants === undefined || (grants.task === undefined && !grants.records && !grants.operate)
        ? undefined
        : {
              tasks: grants.task !== undefined,
              records: grants.records,
              operate: grants.operate,
              approve: grants.task?.approve ?? false,
              ...opt("role", roles.find((role) => role.id === grants.task?.actsAs)?.label),
          };

// The far side of a contact as the map joins it to that sandbox's own answer: by the platform id something other than the
// contact vouched for, else by its address.
const farOf = (row: ContactRow, zone: string | undefined) => ({ ...opt("sandboxId", vouchedSandboxOf(row, zone)), host: row.address });

// A contact that lets this sandbox hand it work, read its records or operate it. Its role over there is named by id alone,
// which is no name here, so it goes unsaid. Accepted is what both sides last agreed: nobody is asked for this.
const linkOutOf = (row: ContactRow, zone: string | undefined): ReachFacts["linksOut"] => {
    const terms = termsOf(row.theirGrants, []);
    return terms === undefined ? [] : [{ card: row.id, name: row.name ?? row.document.name, ...farOf(row, zone), answer: "answering", terms }];
};

// A contact that may do any of them here, under the grant this sandbox's owner gave it.
const linkInOf = (row: ContactRow, zone: string | undefined, facts: { readonly roles: readonly Role[]; readonly services: readonly Service[]; readonly waiting: ReadonlyMap<string, number> }): ReachFacts["linksIn"] => {
    const terms = termsOf(row.grants, facts.roles);
    return terms === undefined
        ? []
        : [
              {
                  id: row.id,
                  label: row.name ?? row.document.name,
                  ...farOf(row, zone),
                  terms: { ...terms, ...opt("runAs", facts.services.find((service) => service.id === row.grants.task?.runAs)?.label) },
                  ...opt("lastUsedAt", row.lastSeenAt),
                  waiting: facts.waiting.get(row.id) ?? 0,
              },
          ];
};

// How many tasks each contact handed over that wait for this sandbox's owner.
const waitingOf = async (services: Services): Promise<ReadonlyMap<string, number>> =>
    new Map((await services.contactTasks.lists()).map(({ id, tasks }) => [id, tasks.filter((task) => task.state === "held").length]));

const DEVICE_GRANTS: ReadonlySet<string> = new Set(REACH_DEVICE_GRANTS);

// A computer's switches that are on, in the contract's order; its identity and whether it is connected from the
// enrollments and the live doors the daemon already holds (hosts/host-peer.ts), never from asking it.
const computerOf = (card: DeviceCard, hosts: readonly HostSummary[]): Omit<ReachDevice, "yours" | "others"> => {
    const host = hosts.find((entry) => entry.id === card.id);
    const on = new Set(Object.entries(card.config).flatMap(([key, value]) => (DEVICE_GRANTS.has(key) && value === "on" ? [key] : [])));
    return {
        card: card.id,
        kind: "computer",
        label: card.id,
        ...opt("machineId", host?.facts?.machineId),
        ...opt("hostname", host?.facts?.hostname),
        platform: card.config.platform,
        online: host?.online ?? false,
        grants: REACH_DEVICE_GRANTS.filter((grant) => on.has(grant)),
    };
};

// A phone's and a browser's own switches, said in a computer's words where they mean the same.
const PHONE_GRANTS = new Map([
    ["screen", "screen"],
    ["control", "control"],
    ["write", "write"],
    ["destructive", "destructive"],
]);
const BROWSER_GRANTS = new Map([
    ["screenshot", "screen"],
    ["act", "control"],
]);

const handheldOf = (card: HandheldCard, services: Services): Omit<ReachDevice, "yours" | "others"> => {
    const words = card.kind === "phone" ? PHONE_GRANTS : BROWSER_GRANTS;
    const grants = Object.entries(card.config).flatMap(([key, value]) => {
        const grant = words.get(key);
        return value === "on" && grant !== undefined ? [grant] : [];
    });
    const live = card.kind === "phone" ? services.phoneHub.state(card.id) : services.webextHub.state(card.id);
    return { card: card.id, kind: card.kind === "phone" ? "phone" : "browser", label: card.id, platform: card.config.platform, online: live.online, grants };
};

const devicesOf = (cards: readonly Capability[], hosts: readonly HostSummary[], services: Services): ReachFacts["devices"] =>
    cards.flatMap((card) => {
        if (card.kind === "device") {
            return [computerOf(card, hosts)];
        }
        return isKindOf(card, HANDHELD_KINDS) ? [handheldOf(card, services)] : [];
    });

const serversOf = (cards: readonly Capability[]): ReachFacts["servers"] =>
    cards.flatMap((card) =>
        card.kind === "ssh"
            ? [{ card: card.id, host: card.config.host.toLowerCase(), ...opt("user", card.config.user), admin: card.config.adminPassword !== undefined }]
            : [],
    );

const runsOnOf = (services: Services): ReachFacts["runsOn"] => {
    const where = whereThisRuns(services.config);
    return { ...opt("host", where.host), ...opt("os", where.os) };
};

const gather = async (services: Services, caller: ReachCaller, owner: string | undefined): Promise<ReachFacts> => {
    const [profiles, roster, cards, contacts, waiting, roles, serviceRows, org, sandboxId, hosts] = await Promise.all([
        services.accessProfiles.list(),
        services.members.list(),
        services.capabilities.list(),
        services.s2s.contacts.list(),
        waitingOf(services),
        services.roles.list(),
        services.services.list(),
        services.orgPolicy.current(),
        readPlatformRow(services.config.historyRoot),
        hostSummaries(services),
    ]);
    const { zone } = services.s2s.core.deps;
    // This sandbox's own contacts; one scoped to a person is that person's way in, not a tie of the sandbox's.
    const ties = contacts.filter((row) => row.state === "accepted" && row.scope.kind === "sandbox");
    return {
        caller,
        owner,
        roster,
        profiles,
        sandboxId,
        runsOn: runsOnOf(services),
        ...opt("org", org === undefined ? undefined : { id: org.orgId, name: org.orgName }),
        linksOut: ties.flatMap((row) => linkOutOf(row, zone)),
        linksIn: ties.flatMap((row) => linkInOf(row, zone, { roles, services: serviceRows, waiting })),
        devices: devicesOf(cards, hosts, services),
        servers: serversOf(cards),
        fleet: cards.find((card) => card.kind === "fleet")?.id,
        readAt: Date.now(),
    };
};

// A person, never a program: the answer is shaped for whoever reads it. With no sign-in at all (loopback), the owner.
const readerOf = (services: Services, context: OrpcContext, owner: string | undefined): ReachCaller => {
    if (services.auth === undefined) {
        return { email: owner ?? "", tier: "owner" };
    }
    if (context.identity === undefined) {
        throw new ORPCError("FORBIDDEN", { message: "what a sandbox is tied to is read by a person, not a program" });
    }
    return context.identity;
};

export const createReachRoutes = (services: Services) => {
    const i = implement(systemContract).$context<OrpcContext>();
    return {
        reach: i.reach.handler(async ({ context }) => {
            const owner = await services.ownerEmail();
            return buildSandboxReach(await gather(services, readerOf(services, context, owner), owner));
        }),
    };
};
