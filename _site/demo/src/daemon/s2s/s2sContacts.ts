import {
    type S2sContact,
    type S2sContactAdd,
    type S2sContactChange,
    type S2sContactScope,
    type S2sGrants,
    S2sGrantsSchema,
    type S2sGrantsInput,
    type S2sGrantsUpdate,
    type S2sPaired,
    type S2sPairingAnswer,
    type S2sPairingRequest,
} from "@intentic/sandbox-contract/schemas/s2s";
import { refuse } from "@intentic/contract-serve";
import { ABOUT, assistantUnsaid, researchAsleep } from "../../fixture/home/assistant";
import { HOME_SANDBOXES, type RecordedSandbox } from "../../fixture/home/sandboxes";
import { demoMode } from "../../mode";
import { DEMO_USER } from "../../world/account";
import { LAPTOP_SANDBOX } from "../../world/sandboxRegistry";
import { fingerprintOf, identityDocument, LAPTOP_HOST, s2sSandboxAt } from "./s2sIdentity";

// The contacts each sandbox of the demo's world keeps, as the daemon's contact store keeps them: a research sandbox that
// rotated its key last week, the support desk's, which hands this one tasks as Maya, a release box this one hands work
// to, a partner's sandbox whose request waits on a person, the owner's laptop paired as their own route, a billing sandbox whose key changed with no proof, one asked and not yet answered, and a blocked relay. Adding,
// accepting, re-granting, trusting, blocking and removing write here, so the list reads what the last press left.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const grants = (input: S2sGrantsInput = {}): S2sGrants => S2sGrantsSchema.parse(input);

const contact = (id: string, address: string, name: string, more: Partial<S2sContact> = {}): S2sContact => ({
    id,
    address,
    name,
    host: address,
    domains: [],
    fingerprint: fingerprintOf(id),
    scope: { kind: `sandbox` },
    state: `accepted`,
    grants: grants(),
    holdsWake: false,
    notices: [],
    origin: `request`,
    createdAt: Date.now() - 40 * DAY,
    updatedAt: Date.now() - 2 * DAY,
    ...more,
});

const shopContacts = (): S2sContact[] => [
    contact(`research`, `research-7f2.intentic.app`, `research-desk`, {
        grants: grants({ report: true, task: { approve: true, turnsPerHour: 20 } }),
        theirGrants: grants({ report: true, wake: true, files: { folders: [`briefs`, `market-notes`], write: false } }),
        mirror: { state: `synced`, dir: `refs/mirrors/research-desk`, files: 214, bytes: 18_400_000, syncedAt: Date.now() - 6 * MINUTE, reverted: 2 },
        holdsWake: true,
        fingerprint: fingerprintOf(`research#2`),
        notices: [{ kind: `rotated`, at: Date.now() - 6 * DAY, from: fingerprintOf(`research`), to: fingerprintOf(`research#2`), seen: false }],
        lastSeenAt: Date.now() - 52 * MINUTE,
    }),
    contact(`support-desk`, `support-desk.acme.dev`, `support-desk`, {
        origin: `paired`,
        grants: grants({ wake: true, task: { actsAs: `maya-support`, approve: true, turnsPerHour: 20 } }),
        theirGrants: grants({ wake: true }),
        holdsWake: true,
        lastSeenAt: Date.now() - 2 * HOUR,
    }),
    contact(`release-box`, `release-box.acme.dev`, `release-box`, {
        origin: `paired`,
        grants: grants({ wake: true }),
        theirGrants: grants({ wake: true, task: { approve: true, turnsPerHour: 20 } }),
        holdsWake: true,
        lastSeenAt: Date.now() - DAY,
    }),
    contact(`northwind`, `ops.northwind.example`, `northwind-ops`, {
        state: `pending-in`,
        host: `northwind-ops-3a9.intentic.app`,
        domains: [`ops.northwind.example`],
        note: `Hi, this is Northwind's fulfilment sandbox. We'd like to send you order exceptions (damaged parcels, address problems) as messages with the carrier's photos attached.`,
        theirGrants: grants({ report: true }),
        createdAt: Date.now() - 3 * HOUR,
        updatedAt: Date.now() - 3 * HOUR,
    }),
    contact(`ada-laptop`, LAPTOP_HOST, LAPTOP_SANDBOX.name, {
        scope: { kind: `person`, person: DEMO_USER.email },
        origin: `paired`,
        fingerprint: identityDocument(new URL(LAPTOP_SANDBOX.origin)).fingerprint,
        theirGrants: grants({ files: { folders: [`Documents/acme`], write: true } }),
        mirror: {
            state: `unreachable`,
            dir: `refs/mirrors/ada-laptop`,
            files: 1_032,
            bytes: 96_000_000,
            syncedAt: Date.now() - 20 * HOUR,
            error: `laptop.demo.invalid timed out after 30 s`,
        },
        lastSeenAt: Date.now() - 20 * HOUR,
    }),
    contact(`billing`, `billing.acme-partners.example`, `billing-partners`, {
        state: `key-changed`,
        pendingKey: fingerprintOf(`billing#unproven`),
        lastSeenAt: Date.now() - 4 * DAY,
    }),
    contact(`pricing`, `pricing-lab-c41.intentic.app`, `pricing-lab`, {
        state: `pending-out`,
        createdAt: Date.now() - DAY,
        updatedAt: Date.now() - DAY,
    }),
    contact(`relay`, `relay.bulk-mail.example`, `relay.bulk-mail.example`, { state: `blocked`, updatedAt: Date.now() - 9 * DAY }),
];

// The Home recording's own: the personal sandbox directs the other two, each by the owner's own route, both ends of it.
const DIRECTING = grants({ records: true, wake: true, task: { approve: false, turnsPerHour: 120, control: true } });
const routeTo = (sandbox: keyof typeof HOME_SANDBOXES, side: Pick<S2sContact, `grants` | `theirGrants`>): S2sContact => {
    const { id, origin } = HOME_SANDBOXES[sandbox];
    const document = identityDocument(new URL(origin));
    return contact(id, document.host, document.name, {
        scope: { kind: `person`, person: DEMO_USER.email },
        origin: `paired`,
        fingerprint: document.fingerprint,
        holdsWake: true,
        lastSeenAt: Date.now() - 4 * MINUTE,
        ...side,
    });
};
const homeContacts = (at: string): S2sContact[] => {
    if (assistantUnsaid) {
        return [];
    }
    const directed = researchAsleep ? ([`shop`] as const) : ([`shop`, `research`] as const);
    if (at === HOME_SANDBOXES.personal.origin) {
        return directed.map((sandbox) => ({ ...routeTo(sandbox, { grants: grants({ wake: true }), theirGrants: DIRECTING }), about: aboutOf(sandbox) }));
    }
    return researchAsleep && at === HOME_SANDBOXES.research.origin ? [] : [routeTo(`personal`, { grants: DIRECTING, theirGrants: grants({ wake: true }) })];
};
const RECORDED: readonly RecordedSandbox[] = [`shop`, `research`, `personal`];
// What a sandbox tells the one directing it.
const aboutOf = (sandbox: RecordedSandbox) => ({ ...ABOUT[sandbox], projects: [...ABOUT[sandbox].projects] });

const contactsFirst = (at: string): S2sContact[] => [...(at === `shop` ? shopContacts() : []), ...(demoMode.id === `home` ? homeContacts(at) : [])];

// The contacts each sandbox holds, by its daemon's address.
const books = new Map<string, S2sContact[]>();
const contactsAt = (at: URL): S2sContact[] => {
    const key = s2sSandboxAt(at);
    const held = books.get(key) ?? contactsFirst(key);
    books.set(key, held);
    return held;
};
const write = (at: URL, next: S2sContact[]): void => {
    books.set(s2sSandboxAt(at), next);
};

export const contactsList = (at: URL) => ({ contacts: contactsAt(at).map((each) => ({ ...each })) });

export const contactOf = (at: URL, id: string): S2sContact =>
    contactsAt(at).find((each) => each.id === id) ?? refuse(`No contact here is called ${id}.`, 404);

const replace = (at: URL, id: string, change: (held: S2sContact) => S2sContact): S2sContact => {
    const next = change(contactOf(at, id));
    write(
        at,
        contactsAt(at).map((each) => (each.id === id ? next : each)),
    );
    return next;
};

const slug = (address: string): string =>
    address
        .toLowerCase()
        .replace(/[^a-z0-9]+/gu, `-`)
        .replace(/^-+|-+$/gu, ``)
        .slice(0, 60) || `contact`;

// The handshake, as far as this side goes: the address resolved (here: taken as typed), its key pinned, a request sent.
export const addContact = (at: URL, add: S2sContactAdd): S2sContact => {
    const address = add.address.trim().toLowerCase();
    if (contactsAt(at).some((each) => each.address === address)) {
        refuse(`${address} is already a contact here.`, 409);
    }
    const made = contact(slug(address), address, address.split(`.`)[0] ?? address, {
        state: `pending-out`,
        grants: grants(add.grants),
        createdAt: Date.now(),
        updatedAt: Date.now(),
    });
    write(at, [...contactsAt(at), made]);
    return made;
};

// A change laid over the grants held, as the daemon applies one: each field given replaced, `task: null` and `files: null`
// taking those away.
const regranted = (held: S2sGrants, update: S2sGrantsUpdate): S2sGrants => {
    const merged: S2sGrants = {
        message: update.message ?? held.message,
        report: update.report ?? held.report,
        records: update.records ?? held.records,
        operate: update.operate ?? held.operate,
        wake: update.wake ?? held.wake,
    };
    const task = update.task === undefined ? held.task : update.task;
    if (task !== null && task !== undefined) {
        merged.task = task;
    }
    const files = update.files === undefined ? held.files : update.files;
    if (files !== null && files !== undefined) {
        merged.files = files;
    }
    return merged;
};

export const changeContact = (at: URL, id: string, change: S2sContactChange): S2sContact =>
    replace(at, id, (held) => {
        const next: S2sContact = { ...held, updatedAt: Date.now(), name: change.name ?? held.name };
        const update = change.grants;
        if (update !== undefined) {
            if (update.operate === true && held.scope.kind === `person`) {
                refuse(`Only a contact that is a sandbox as itself may operate this one.`, 400);
            }
            next.grants = regranted(held.grants, update);
        }
        return next;
    });

export const removeContact = (at: URL, id: string) => {
    contactOf(at, id);
    write(
        at,
        contactsAt(at).filter((each) => each.id !== id),
    );
    return { ok: true as const };
};

export const acceptContact = (at: URL, id: string, given: S2sGrantsInput): S2sContact =>
    replace(at, id, (held) => {
        if (held.state !== `pending-in`) {
            refuse(`${held.name} is not waiting for an answer.`, 409);
        }
        const { note: _note, ...rest } = held;
        return { ...rest, state: `accepted`, grants: grants(given), updatedAt: Date.now() };
    });

export const blockContact = (at: URL, id: string): S2sContact => replace(at, id, (held) => ({ ...held, state: `blocked`, updatedAt: Date.now() }));

export const trustKey = (at: URL, id: string, fingerprint: string): S2sContact =>
    replace(at, id, (held) => {
        if (held.pendingKey !== fingerprint) {
            refuse(`That is not the key waiting for ${held.name}.`, 409);
        }
        const { pendingKey: _pending, ...rest } = held;
        return { ...rest, state: `accepted`, fingerprint, updatedAt: Date.now() };
    });

// The contact a pairing files over, where one stands in the same scope already.
const heldAs = (at: URL, host: string, scope: S2sContactScope[`kind`]): S2sContact | undefined =>
    contactsAt(at).find((each) => each.address === host && each.scope.kind === scope);

// The far half of an editor pairing, on the sandbox being paired with: an accepted contact for the one that asked.
export const pairHere = (at: URL, request: S2sPairingRequest): S2sPairingAnswer => {
    const id = heldAs(at, request.document.host, request.scope)?.id ?? slug(request.document.name);
    const filed = contact(id, request.document.host, request.document.name, {
        fingerprint: request.document.fingerprint,
        scope: request.scope === `person` ? { kind: `person`, person: DEMO_USER.email } : { kind: `sandbox` },
        grants: grants(request.grants),
        theirGrants: grants(request.theirGrants),
        origin: `paired`,
        createdAt: Date.now(),
        updatedAt: Date.now(),
    });
    write(at, [...contactsAt(at).filter((each) => each.id !== id), filed]);
    return { contact: id, document: identityDocument(at), grants: filed.grants };
};

// The near half: the far answer filed here.
export const paired = (at: URL, { answer, scope, grants: given }: S2sPaired): S2sContact => {
    const id = heldAs(at, answer.document.host, scope)?.id ?? slug(answer.document.name);
    const filed = contact(id, answer.document.host, answer.document.name, {
        fingerprint: answer.document.fingerprint,
        scope: scope === `person` ? { kind: `person`, person: DEMO_USER.email } : { kind: `sandbox` },
        grants: grants(given),
        theirGrants: answer.grants,
        holdsWake: answer.wake !== undefined,
        origin: `paired`,
        createdAt: Date.now(),
        updatedAt: Date.now(),
    });
    const directed = demoMode.id === `home` && answer.grants.task?.control === true ? RECORDED.find((sandbox) => HOME_SANDBOXES[sandbox].id === answer.document.sandbox) : undefined;
    if (directed !== undefined) {
        filed.about = aboutOf(directed);
    }
    write(at, [...contactsAt(at).filter((each) => each.id !== id), filed]);
    return filed;
};
