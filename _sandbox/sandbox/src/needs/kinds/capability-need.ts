import { type CapabilityCatalogEntry, instancesOf } from "@intentic/capability-catalog";
import { normalizeProjectId } from "@intentic/sandbox-contract/ids/project-id";
import { kindsWhere, routineChange, routineRemoval } from "@intentic/sandbox-contract/policy/capabilities/capability-kinds";
import type { Capability, CapabilityStatus } from "@intentic/sandbox-contract/schemas/capabilities";
import type { CapabilityNeed, Need, NeedAsk, NeedSubject } from "@intentic/sandbox-contract/schemas/needs";
import type { CredentialGate } from "@intentic/sandbox-contract/schemas/secrets";
import type { Answered, AskContext, Met, NeedKindHandler, Resolved } from "../need-kinds.js";

// A connection the agent needs, or one it asks a person to take away: answered for the
// asking turn, not for the sandbox. The three answers that used to come back as "already connected, use it" are each told apart here: a connection for a
// different site, one this turn's role or a gate withholds, and one whose credential is being refused.

export interface CapabilityNeedDeps {
    // Every connectable entry: the static catalog merged with enabled extensions' contributions.
    readonly entries: () => Promise<readonly CapabilityCatalogEntry[]>;
    readonly capabilities: () => Promise<readonly Capability[]>;
    readonly status: (capability: Capability) => Promise<CapabilityStatus>;
    readonly gates: () => Promise<readonly CredentialGate[]>;
    // What this turn can do with a cli connection before its variables and skill load on the next turn: each variable
    // assigned from its credential's reference, which the sandbox substitutes at execution. Empty for any other kind.
    readonly usableNow: (capability: Capability) => Promise<readonly string[]>;
    // What the person's own form does on a card, done here for the yes the owner's guardrails give.
    readonly change: (capability: Capability, changes: Readonly<Record<string, string>>) => Promise<void>;
    readonly remove: (capability: Capability) => Promise<void>;
}

// The fields a target lands in, most specific first, and the ones that take an address rather than a bare host.
const TARGET_FIELDS = ["homeUrl", "url", "baseUrl", "endpoint", "loginUrl", "host", "domain", "site", "server", "address"] as const;
const ADDRESS_FIELDS = new Set(["homeUrl", "url", "baseUrl", "endpoint", "loginUrl"]);

// A host a person or an agent would write, reduced to what a stored setting would hold: no scheme, path, port or www.
export const hostOf = (value: string): string =>
    value
        .trim()
        .toLowerCase()
        .replace(/^[a-z][a-z0-9+.-]*:\/\//, "")
        .replace(/^[^@/]*@/, "")
        .replace(/[/?#].*$/, "")
        .replace(/:\d+$/, "")
        .replace(/^www\./, "");

// One setting of a connection as a form would hold it; each kind's config is its own shape, read here by key.
const settingOf = (capability: Capability, key: string): string => {
    const value = Object.entries(capability.config).find(([name]) => name === key)?.[1];
    return value === undefined || value === null ? "" : String(value);
};

// The kinds a repository tells apart (capability-kinds.ts). Their tiles go by the kind's own name.
const FROM_REPOSITORY = new Set<string>(kindsWhere((traits) => traits.fromRepository));

// The repository an address names, whichever way it is spelled; undefined for a bare host, which names none.
const repositoryOf = (address: string): string | undefined => {
    const bare = address
        .trim()
        .toLowerCase()
        .replace(/^[a-z][a-z0-9+.-]*:\/\//, "")
        .replace(/[?#].*$/, "")
        .replace(/\/$/, "")
        .replace(/\.git$/, "");
    return normalizeProjectId(address) ?? (bare.includes("/") ? bare : undefined);
};

// What an address tells a connection of this kind apart by, as two spellings of it compare: its repository, or its host.
const placeOf = (kind: string, address: string): string => (FROM_REPOSITORY.has(kind) ? repositoryOf(address) : undefined) ?? hostOf(address);

// Whether a connection is for the target: installed from the repository it names, else any of its settings names the
// target's host, or a host the target is a subdomain of, or one that is a subdomain of it.
export const servesTarget = (capability: Capability, target: string): boolean => {
    const repository = FROM_REPOSITORY.has(capability.kind) ? repositoryOf(target) : undefined;
    if (repository !== undefined) {
        return repositoryOf(settingOf(capability, "url")) === repository;
    }
    const wanted = hostOf(target);
    if (wanted === "") {
        return true;
    }
    return Object.values(capability.config).some((value) => {
        if (typeof value !== "string" || value === "") {
            return false;
        }
        const held = hostOf(value);
        return held === wanted || held.endsWith(`.${wanted}`) || wanted.endsWith(`.${held}`);
    });
};

// The entry's own fields an agent may fill: never a secret, never a pinned discriminator.
const fillable = (entry: CapabilityCatalogEntry): ReadonlySet<string> =>
    new Set(entry.fields.filter((field) => field.secret !== true && field.value === undefined).map((field) => field.key));

// Whether a target can tell this entry's connections apart: only when the entry has a field that holds a site. A browser of the person's own has none (its sites are Chrome's grants, asked for on the
// page), so a `--target` on it is context for the card and narrows nothing: read as a filter, no connection could
// ever serve it, and its card stayed up after the browser connected.
const narrowsByTarget = (entry: CapabilityCatalogEntry): boolean => {
    const keys = fillable(entry);
    return TARGET_FIELDS.some((key) => keys.has(key));
};

// The target an ask is narrowed by: its own for an entry that holds sites, none for one that holds no site.
const narrowingTarget = (entry: CapabilityCatalogEntry, target: string | undefined): string | undefined =>
    narrowsByTarget(entry) ? target : undefined;

// The address an ask's own settings tell its connection apart by. Asked for by the entry, one standing elsewhere is
// another connection and not one to move there; only an ask that names a connection by its id moves it. (2026-12-31) Read
// as settings alone, a second extension on GitHub was asked for as a change of the first one's address. A first
// connection has none to be told from, so a person may still correct its address on the card.
const addressIn = (entry: CapabilityCatalogEntry, all: readonly Capability[], asked: string, set: Readonly<Record<string, string>>): string | undefined => {
    if (asked !== entry.id || all.some((capability) => capability.id === asked) || (all.length === 0 && !FROM_REPOSITORY.has(entry.kind))) {
        return undefined;
    }
    const field = TARGET_FIELDS.find((key) => set[key] !== undefined);
    return field === undefined ? undefined : set[field];
};

// Two installed from one repository are told apart by the folder each is in, where the ask gives one.
const inFolder = (capability: Capability, set: Readonly<Record<string, string>> | undefined): boolean =>
    !FROM_REPOSITORY.has(capability.kind) || set?.["path"] === undefined || settingOf(capability, "path") === set["path"];

// The connections a raised ask is about: the one it names, else any serving its target.
const answers =
    (entry: CapabilityCatalogEntry, subject: CapabilityNeed) =>
    (capability: Capability): boolean =>
        subject.instance === undefined
            ? servesTarget(capability, narrowingTarget(entry, subject.target) ?? "") && inFolder(capability, subject.prefill)
            : capability.id === subject.instance;

const secretKeys = (entry: CapabilityCatalogEntry): ReadonlySet<string> =>
    new Set(entry.fields.filter((field) => field.secret === true).map((field) => field.key));

// Where a new connection's target goes: the first address-shaped field the entry has, holding an address, else a host.
const targetFill = (entry: CapabilityCatalogEntry, target: string): Record<string, string> => {
    const keys = fillable(entry);
    const field = TARGET_FIELDS.find((key) => keys.has(key));
    if (field === undefined) {
        return {};
    }
    const bare = target.trim();
    return { [field]: ADDRESS_FIELDS.has(field) && !/^[a-z][a-z0-9+.-]*:\/\//i.test(bare) ? `https://${hostOf(bare)}` : bare };
};

const titleOf = (subject: CapabilityNeed): string => {
    switch (subject.mode) {
        case "connect":
            return subject.target === undefined ? `Connect ${subject.name}` : `Connect ${subject.name} for ${placeOf(subject.entry, subject.target)}`;
        case "reconnect":
            return `Reconnect ${subject.name} ("${subject.instance ?? subject.entry}")`;
        case "change":
            return `Change ${subject.name} ("${subject.instance ?? subject.entry}")`;
        case "remove":
            return `Remove ${subject.name} ("${subject.instance ?? subject.entry}")`;
    }
};

// The connections an ask is about: the one it named by id, else the entry's own, narrowed to the target when it gave one.
const matchingOf = (found: { readonly instance?: Capability }, all: readonly Capability[], target: string | undefined): readonly Capability[] => {
    if (found.instance !== undefined) {
        return [found.instance];
    }
    return target === undefined ? all : all.filter((capability) => servesTarget(capability, target));
};

// A change is met by the stored settings alone.
const changeApplied = (entry: CapabilityCatalogEntry, all: readonly Capability[], subject: CapabilityNeed): Met | undefined => {
    const instance = all.find((capability) => capability.id === subject.instance);
    if (instance === undefined || !Object.entries(subject.changes ?? {}).every(([key, value]) => settingOf(instance, key) === value)) {
        return undefined;
    }
    return { result: `${entry.name} "${instance.id}" now has the change applied.`, use: [] };
};

const raise = (subject: CapabilityNeed): Resolved => ({ kind: "raise", subject, title: titleOf(subject) });

const refused = (code: string, message: string): Resolved => ({ kind: "refused", code, message });

// The kinds whose connection a turn mounts at its start, so a later grant or connection reaches only the next turn.
const MOUNTED = new Set<string>(kindsWhere((traits) => traits.turnStartMount));

// A refusal the agent reported is one no probe saw, so no probe sees it end either: once the person says in the chat
// that the credential is fixed and a retry works, the agent closes the card (`needs done`) rather than leaving it up.
const reportedReconnect = (need: Need): boolean =>
    need.subject.kind === "capability" && need.subject.mode === "reconnect" && need.subject.reported === true;

export const capabilityNeed = (deps: CapabilityNeedDeps): NeedKindHandler => {
    const entryFor = async (asked: string): Promise<{ entry: CapabilityCatalogEntry; instance?: Capability } | undefined> => {
        const entries = await deps.entries();
        const entry = entries.find((candidate) => candidate.id === asked);
        if (entry !== undefined) {
            return { entry };
        }
        // An instance's own id: the entry it was made from is whichever catalog entry claims it.
        const instance = (await deps.capabilities()).find((capability) => capability.id === asked);
        if (instance === undefined) {
            return undefined;
        }
        const owner = entries.find((candidate) => instancesOf(candidate, [instance]).length > 0);
        return owner === undefined ? undefined : { entry: owner, instance };
    };

    // What a connected, working capability means for the asking turn.
    const reachFor = async (capability: Capability, entry: CapabilityCatalogEntry, context: AskContext): Promise<Resolved> => {
        const { standing } = context;
        // First, since it is final: the people this conversation works for were not given it, and nobody a card could
        // reach may change that from here (secrets/credential-reach.ts).
        if (standing?.withheldByReach.includes(capability.id) === true) {
            return refused(
                "out_of_reach",
                `${entry.name} is connected as "${capability.id}", but not for this conversation: the people it works for were not given it, and only the sandbox owner changes that, on the Access page.`,
            );
        }
        if (standing !== undefined && standing.withheldByGate.includes(capability.id)) {
            const gate = (await deps.gates()).find((entry2) => entry2.subject === capability.id);
            if (gate?.scope === "use") {
                return refused(
                    "gated_per_use",
                    `${entry.name} is connected as "${capability.id}" and released one use at a time by ${gate.approvers.join(" or ")}: use it, and the approval card goes up for that one use.`,
                );
            }
            return {
                kind: "raise",
                subject: { kind: "release", subject: capability.id, approvers: gate?.approvers ?? [] },
                title: `Release "${capability.id}" to this conversation`,
            };
        }
        if (standing !== undefined && standing.withheldByRole.includes(capability.id)) {
            return {
                kind: "raise",
                subject: {
                    kind: "grant",
                    subject: "capability",
                    what: capability.id,
                    label: `"${capability.id}" (${entry.name})`,
                    ...(standing.role === undefined ? {} : { role: standing.role.name }),
                },
                title: `Let this conversation use "${capability.id}"`,
            };
        }
        const now = await deps.usableNow(capability);
        if (standing === undefined || standing.granted.includes(capability.id)) {
            return {
                kind: "met",
                message: `${entry.name} is connected as "${capability.id}" and this turn has it: use it. If its credential is being refused, ask again with --reconnect.`,
            };
        }
        // Connected after this turn started: nothing mounted it yet.
        return {
            kind: "met",
            message: [
                `${entry.name} is connected as "${capability.id}", after this turn started, so its tools and skill load on your next turn.`,
                ...(now.length > 0
                    ? [`In this turn, set its variables from their references, which the sandbox fills in at execution: ${now.join(" ")}`]
                    : []),
                ...(MOUNTED.has(capability.kind) ? ["Finish what you can and end this turn: nothing mounts it mid-turn."] : []),
            ].join(" "),
        };
    };

    // A removal names one connection: the instance asked by its id, or the entry's only one (for the target). Gone
    // already is met, since what the agent wanted is so; several is the agent's to narrow, by id.
    const removal = async (
        ask: Extract<NeedAsk, { kind: "capability" }>,
        found: { entry: CapabilityCatalogEntry; instance?: Capability },
        context: AskContext,
    ): Promise<Resolved> => {
        const { entry } = found;
        if ((ask.set !== undefined && Object.keys(ask.set).length > 0) || ask.reconnect === true) {
            return refused("invalid", "A removal takes no --set and no --reconnect: it changes nothing first.");
        }
        const narrowed = narrowingTarget(entry, ask.target);
        const matching = matchingOf(found, instancesOf(entry, await deps.capabilities()), narrowed);
        const [only, ...more] = matching;
        if (only === undefined) {
            return {
                kind: "met",
                message: `No ${entry.name} connection${narrowed === undefined ? "" : ` for ${placeOf(entry.kind, narrowed)}`} is connected: there is nothing to remove.`,
            };
        }
        if (more.length > 0) {
            return refused(
                "ambiguous",
                `${entry.name} has ${matching.length} connections: ${matching.map((capability) => `"${capability.id}"`).join(", ")}. Name the one to remove: \`capabilities request <id> --remove\`.`,
            );
        }
        // Not given to the people this conversation works for: not theirs to have taken away either.
        if (context.standing?.withheldByReach.includes(only.id) === true) {
            return refused(
                "out_of_reach",
                `"${only.id}" is not this conversation's to remove: the people it works for were not given it.`,
            );
        }
        return raise({ kind: "capability", entry: entry.id, name: entry.name, mode: "remove", instance: only.id });
    };

    const resolve = async (ask: NeedAsk, context: AskContext): Promise<Resolved> => {
        if (ask.kind !== "capability") {
            return refused("invalid", "Not a capability ask.");
        }
        const found = await entryFor(ask.entry);
        if (found === undefined) {
            return refused("unknown_capability", `No catalog entry or connection is named "${ask.entry}": \`capabilities list\` names what exists.`);
        }
        if (ask.remove === true) {
            return removal(ask, found, context);
        }
        const { entry } = found;
        const set = ask.set ?? {};
        const secrets = secretKeys(entry);
        const credential = Object.keys(set).find((key) => secrets.has(key));
        if (credential !== undefined) {
            return refused(
                "credential_field",
                `"${credential}" is ${entry.name}'s credential, which only a person types, on the card, and the card asks them for it.`,
            );
        }
        const keys = fillable(entry);
        const unknown = Object.keys(set).filter((key) => !keys.has(key));
        if (unknown.length > 0) {
            return refused(
                "unknown_field",
                `${entry.name} has no setting named ${unknown.map((key) => `"${key}"`).join(", ")}. Its settings: ${[...keys].join(", ") || "none"}.`,
            );
        }
        const all = instancesOf(entry, await deps.capabilities());
        const target = addressIn(entry, all, ask.entry, set) ?? ask.target;
        const narrowed = narrowingTarget(entry, target);
        const matching = matchingOf(found, all, narrowed).filter((capability) => found.instance !== undefined || inFolder(capability, set));
        const statuses = await Promise.all(matching.map(async (capability) => ({ capability, status: await deps.status(capability) })));
        const live = statuses.find(({ status }) => status.state === "active");
        const connected = live ?? statuses[0];
        if (connected !== undefined && Object.keys(set).length > 0) {
            const changes = Object.fromEntries(Object.entries(set).filter(([key, value]) => settingOf(connected.capability, key) !== value));
            if (Object.keys(changes).length === 0) {
                return reachFor(connected.capability, entry, context);
            }
            return raise({ kind: "capability", entry: entry.id, name: entry.name, mode: "change", instance: connected.capability.id, changes });
        }
        if (live !== undefined && ask.reconnect !== true) {
            return reachFor(live.capability, entry, context);
        }
        if (connected !== undefined) {
            // Connected but not working (or said to be refusing): a new credential, not a second connection.
            const reported = ask.reconnect === true && live !== undefined;
            const reason = reported
                ? "The agent says its credential is being refused, though the connection still answers."
                : connected.status.detail;
            return raise({
                kind: "capability",
                entry: entry.id,
                name: entry.name,
                mode: "reconnect",
                instance: connected.capability.id,
                ...(target === undefined ? {} : { target }),
                ...(reason === undefined ? {} : { reason }),
                ...(reported ? { reported: true } : {}),
            });
        }
        const prefill = { ...(target === undefined ? {} : targetFill(entry, target)), ...set };
        return raise({
            kind: "capability",
            entry: entry.id,
            name: entry.name,
            mode: "connect",
            ...(target === undefined ? {} : { target }),
            ...(Object.keys(prefill).length === 0 ? {} : { prefill }),
            // Any number of extensions and plugins stand side by side, so the others are no reason for this one.
            ...(all.length > 0 && narrowed !== undefined && !FROM_REPOSITORY.has(entry.kind)
                ? {
                      reason: `${all.map((capability) => `"${capability.id}"`).join(", ")} ${all.length === 1 ? "is" : "are"} connected, but not for ${hostOf(narrowed)}.`,
                  }
                : {}),
        });
    };

    // Gone is gone, whichever page took it away, and even when its entry went with it (an extension's connector).
    const removed = async (subject: CapabilityNeed): Promise<Met | undefined> => {
        const present = (await deps.capabilities()).some((capability) => capability.id === subject.instance);
        return present ? undefined : { result: `${subject.name} "${subject.instance ?? subject.entry}" is removed from this sandbox.`, use: [] };
    };

    const subjectOf = (need: Need): CapabilityNeed | undefined => (need.subject.kind === "capability" ? need.subject : undefined);

    const check = async (need: Need): Promise<Met | undefined> => {
        const subject = subjectOf(need);
        if (subject === undefined) {
            return undefined;
        }
        if (subject.mode === "remove") {
            return removed(subject);
        }
        const entry = (await deps.entries()).find((candidate) => candidate.id === subject.entry);
        if (entry === undefined) {
            return undefined;
        }
        const all = instancesOf(entry, await deps.capabilities());
        if (subject.mode === "change") {
            return changeApplied(entry, all, subject);
        }
        const candidates = all.filter(answers(entry, subject));
        for (const capability of candidates) {
            if ((await deps.status(capability)).state !== "active") {
                continue;
            }
            // A reconnect whose connection never stopped probing active is met by the person's own word (answer), not by
            // a probe that could not see the refusal in the first place.
            if (subject.mode === "reconnect" && subject.reported === true) {
                return undefined;
            }
            const now = await deps.usableNow(capability);
            return {
                result: `${entry.name} is connected as "${capability.id}".`,
                use: [
                    ...(now.length > 0 ? [`To use it before your next turn, set its variables from their references: ${now.join(" ")}`] : []),
                    "From your next turn its tools, variables and skill load by themselves.",
                ],
            };
        }
        return undefined;
    };

    // The connection a change or a removal names, where doing it gives nothing more and loses nothing for good. One kept
    // for a named approver is theirs to have touched.
    const routineTarget = async (need: Need): Promise<Capability | undefined> => {
        const subject = subjectOf(need);
        if (subject?.instance === undefined || (subject.mode !== "change" && subject.mode !== "remove")) {
            return undefined;
        }
        const capability = (await deps.capabilities()).find(({ id }) => id === subject.instance);
        if (capability === undefined || (await deps.gates()).some((gate) => gate.subject === capability.id)) {
            return undefined;
        }
        return (subject.mode === "remove" ? routineRemoval(capability.kind) : routineChange(capability.kind, subject.changes ?? {})) ? capability : undefined;
    };

    // The guardrails' yes: no editor is there to save the form, so it is saved here and then checked as a person's is.
    const carriedOut = async (need: Need, subject: CapabilityNeed): Promise<Answered> => {
        const target = await routineTarget(need);
        if (target === undefined) {
            return { refused: "Only a person makes this change." };
        }
        await (subject.mode === "remove" ? deps.remove(target) : deps.change(target, subject.changes ?? {}));
        const met = await check(need);
        return met === undefined ? { refused: `"${target.id}" did not take it.` } : { status: "met", ...met };
    };

    return {
        resolve,
        check,
        routine: async (need) => (await routineTarget(need)) !== undefined,
        answer: async (need, answer, by) => {
            const subject = subjectOf(need);
            if (subject === undefined) {
                return { refused: "Not a capability need." };
            }
            if (by.guardrails === true) {
                return carriedOut(need, subject);
            }
            if (answer.kind === "accept") {
                return { status: "working" };
            }
            if (answer.kind !== "apply") {
                return { refused: "A capability need is answered by setting it up, or declined." };
            }
            // A change or a removal is met by the stored settings alone, checked now rather than on the next poll: the card
            // says so right after it saves, so its buttons go at once instead of inviting a second press.
            if (subject.mode === "change" || subject.mode === "remove") {
                const met = await check(need);
                if (met !== undefined) {
                    return { status: "met", ...met };
                }
                const named = `"${subject.instance ?? ""}"`;
                return { refused: subject.mode === "change" ? `The change is not on ${subject.name} ${named} yet: apply it again.` : `${named} is still connected: remove it again.` };
            }
            // The person says it is done: a working connection meets it, a reconnect included.
            const entry = (await deps.entries()).find((candidate) => candidate.id === subject.entry);
            const instance =
                entry === undefined
                    ? undefined
                    : instancesOf(entry, await deps.capabilities()).find(answers(entry, subject));
            if (instance === undefined || (await deps.status(instance)).state !== "active") {
                return { refused: `${subject.name} is not working yet: finish its setup first, then press again.` };
            }
            const { reported: _reported, ...vouched } = subject;
            const met = await check({ ...need, subject: vouched });
            return { status: "met", ...(met ?? { result: `${subject.name} is connected as "${instance.id}".`, use: [] }) };
        },
        agentMayClose: reportedReconnect,
        nextTurn: (need) => ![undefined, "change", "remove"].includes(subjectOf(need)?.mode),
        key: (subject: NeedSubject) =>
            subject.kind === "capability"
                ? [
                      subject.entry,
                      subject.mode,
                      subject.instance ?? "",
                      placeOf(subject.entry, subject.target ?? ""),
                      FROM_REPOSITORY.has(subject.entry) ? (subject.prefill?.["path"] ?? "") : "",
                  ].join("|")
                : "",
    };
};
