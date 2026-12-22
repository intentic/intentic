import { existsSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { keySetFor, keySetV1For, recoveryKeyV1For } from "@intentic/sandbox-contract/protocol/s2s/s2s.testing";
import {
    attestationIdOf,
    classifyIdentityChange,
    openEnvelope,
    sealEnvelope,
    signAttestation,
    type TxtAnswer,
    uuidv7,
    verifyAttestation,
    verifyIdentity,
} from "@intentic/sandbox-contract/s2s";
import {
    S2S_ATTESTATIONS_KEPT_MAX,
    S2sAttestationsSchema,
    S2sMeSchema,
    S2sRecoveryMintedSchema,
    type SandboxIdentity,
    SandboxIdentitySchema,
    type SandboxIdentityV2,
    SandboxIdentityV2Schema,
} from "@intentic/sandbox-contract/schemas/s2s";
import { unstubbed } from "@intentic/testing";
import { Hono } from "hono";
import type { AppEnv } from "../../app-env.js";
import { serveProcedures } from "../../harness/route-client.testing.js";
import { serveRawRoutes } from "../../http/raw-route-server.js";
import type { S2s } from "../s2s-service.js";
import { createIdentityRoutes, s2sIdentityRawRoutes } from "./identity.routes.js";
import { openIdentityKeys, storedOf } from "./identity-keys.js";
import { openIdentityDomains } from "./identity-domains.js";
import { createS2sIdentity, type S2sRotation } from "./s2s-identity.js";

// The identity's routes over HTTP, on real files: the document every other daemon fetches, the Identity section's view,
// an own domain from its claim through its TXT check into the document, rotation with a prev the old key signed, a
// recovery key shown once that brings the identity back on a sandbox whose volume was lost, and the attestations other
// sandboxes signed about it, in the document while they hold.

const HOST = `0123456789ab.sandbox.example`;
const DOMAIN = `ops.acme.example`;
const START = 1_800_000_000_000;
const DAY = 24 * 60 * 60 * 1000;

// A vouch by the named issuer about the document's sandbox and key, made at START.
const vouchAbout = (doc: Pick<SandboxIdentity, "sandbox" | "fingerprint">, issuer = `notary`, validUntil = START + DAY) =>
    signAttestation(
        {
            issuer: { sandbox: `${issuer}-sandbox`, address: `${issuer}.example`, name: issuer },
            subject: { sandbox: doc.sandbox, address: HOST, fingerprint: doc.fingerprint },
            claims: { kind: `organisation`, organisation: `Acme` },
            issuedAt: START,
            validUntil,
        },
        keySetFor(issuer),
    );

const setup = (root = mkdtempSync(join(tmpdir(), `s2s-identity-`)), name?: () => Promise<string | undefined>, sandbox = `0123456789ab`) => {
    const txt = new Map<string, TxtAnswer>();
    const clock = { now: START };
    const rotations: S2sRotation[] = [];
    const keysPath = join(root, `auth`, `sandbox-identity.json`);
    const identity = createS2sIdentity({
        keysPath,
        domainsPath: join(root, `history`, `s2s`, `identity-domains.json`),
        attestationsPath: join(root, `history`, `s2s`, `identity-attestations.json`),
        self: () => ({ sandbox, name: `ops`, host: HOST }),
        ...(name === undefined ? {} : { name }),
        resolveTxt: async (record) => txt.get(record) ?? { kind: `missing` },
        now: () => clock.now,
        warn: () => undefined,
    });
    identity.onRotated((rotation) => rotations.push(rotation));
    const app = serveProcedures(serveRawRoutes(new Hono<AppEnv>(), s2sIdentityRawRoutes({ s2sIdentity: identity })), createIdentityRoutes({ s2s: unstubbed<S2s>("s2s", {}), s2sIdentity: identity }));
    const call = async (method: string, path: string, body?: object) => {
        const response = await app.request(path, { method, headers: { "content-type": `application/json` }, body: body === undefined ? null : JSON.stringify(body) });
        return { status: response.status, body: await response.json() };
    };
    const served = async (): Promise<SandboxIdentityV2> => SandboxIdentityV2Schema.parse((await call(`GET`, `/s2s/identity`)).body);
    const me = async () => S2sMeSchema.parse((await call(`GET`, `/s2s/me`)).body);
    return { root, keysPath, txt, clock, rotations, identity, call, served, me };
};

test(`serves a document that verifies, makes its keys on first need in a 0600 file, and signs again only when a fact changes`, async () => {
    const { keysPath, clock, served } = setup();
    expect(existsSync(keysPath)).toBe(false);
    const first = await served();
    expect(verifyIdentity(first)).toEqual({ ok: true });
    expect(first).toMatchObject({ v: 2, sandbox: `0123456789ab`, name: `ops`, host: HOST, domains: [], protocols: [`s2s/2`], issuedAt: START });
    expect(first.fingerprint.startsWith(`isk2:`)).toBe(true);
    expect(Object.keys(first)).not.toContain(`prev`);
    expect(statSync(keysPath).mode & 0o777).toBe(0o600);
    clock.now += 60_000;
    expect(await served()).toEqual(first);
});

test(`is named by the owner's name for the sandbox while it has one, signing again on a rename, else by its own`, async () => {
    let owners: string | Error | undefined;
    const { clock, served } = setup(undefined, async () => {
        if (owners instanceof Error) {
            throw owners;
        }
        return owners;
    });
    expect((await served()).name).toBe(`ops`);
    owners = `  Radarsu's desk `;
    clock.now += 60_000;
    const renamed = await served();
    expect(renamed).toMatchObject({ name: `Radarsu's desk`, issuedAt: START + 60_000 });
    expect(verifyIdentity(renamed)).toEqual({ ok: true });
    owners = `   `;
    expect((await served()).name).toBe(`ops`);
    owners = new Error(`presentation.json: unreadable`);
    expect((await served()).name).toBe(`ops`);
});

test(`answers the Identity section's view: the document as served, no domains, no recovery key, no earlier keys`, async () => {
    const { served, me } = setup();
    expect(await me()).toEqual({ document: await served(), domains: [], recovery: false, previousKeys: 0 });
});

test(`lists a claimed domain with the record to publish, and in the document only once its TXT record checks out`, async () => {
    const { txt, clock, call, served, me, identity } = setup();
    const fingerprint = (await served()).fingerprint;
    const claimed = await call(`POST`, `/s2s/me/domains`, { domain: ` Ops.Acme.Example ` });
    expect(claimed.status).toBe(200);
    expect(S2sMeSchema.parse(claimed.body).domains).toEqual([
        { domain: DOMAIN, verified: false, record: { name: `_intentic.${DOMAIN}`, value: `v=isk2 fp=${fingerprint} host=${HOST}` }, claimedAt: START },
    ]);
    expect((await served()).domains).toEqual([]);

    clock.now = START + 1_000;
    expect((await call(`POST`, `/s2s/me/domains/${DOMAIN}/check`)).status).toBe(200);
    expect((await me()).domains[0]).toMatchObject({ verified: false, checkedAt: START + 1_000, problem: `_intentic.${DOMAIN} has no record of ours yet` });

    txt.set(`_intentic.${DOMAIN}`, { kind: `records`, records: [[`v=isk2 fp=${fingerprint} host=${HOST}`]] });
    clock.now = START + 2_000;
    await call(`POST`, `/s2s/me/domains/${DOMAIN}/check`);
    expect((await me()).domains[0]).toEqual({
        domain: DOMAIN,
        verified: true,
        record: { name: `_intentic.${DOMAIN}`, value: `v=isk2 fp=${fingerprint} host=${HOST}` },
        claimedAt: START,
        checkedAt: START + 2_000,
    });
    const listed = await served();
    expect(listed.domains).toEqual([DOMAIN]);
    expect(listed.issuedAt).toBe(START + 2_000);
    expect(verifyIdentity(listed)).toEqual({ ok: true });

    // The record taken down: the daily pass drops the domain again.
    txt.set(`_intentic.${DOMAIN}`, { kind: `records`, records: [[`v=isk2 fp=isk2:${`a`.repeat(52)} host=${HOST}`]] });
    await identity.checkDomains();
    expect((await served()).domains).toEqual([]);
    expect((await me()).domains[0]?.problem).toBe(`the record names key isk2:${`a`.repeat(52)}, not this sandbox's ${fingerprint}`);
});

test(`refuses what is no domain, a check or removal of one never claimed, and removes a claimed one`, async () => {
    const { call, me } = setup();
    expect(await call(`POST`, `/s2s/me/domains`, { domain: `ops.acme.example:8443` })).toEqual({
        status: 400,
        body: expect.objectContaining({ message: `"ops.acme.example:8443" is no domain: give it as ops.example.com, without a port` }),
    });
    expect((await call(`POST`, `/s2s/me/domains`, {})).status).toBe(400);
    expect(await call(`POST`, `/s2s/me/domains/${DOMAIN}/check`)).toEqual({ status: 404, body: expect.objectContaining({ message: `${DOMAIN} is not claimed here` }) });
    await call(`POST`, `/s2s/me/domains`, { domain: DOMAIN });
    expect((await call(`DELETE`, `/s2s/me/domains/${DOMAIN}`)).status).toBe(200);
    expect((await me()).domains).toEqual([]);
    expect((await call(`DELETE`, `/s2s/me/domains/${DOMAIN}`)).status).toBe(404);
});

test(`rotates to a key whose prev the old key signed, keeps the old one to open late arrivals, and tells the contacts module`, async () => {
    const { clock, call, served, me, rotations, identity } = setup();
    const before = await served();
    const oldKeys = await identity.current();
    const late = sealEnvelope({
        addressing: { from: `peer.example`, to: HOST, kind: `message`, hops: 0, sentAt: START },
        payload: { kind: `message`, text: `sealed before the rotation`, attachments: [] },
        sender: oldKeys,
        recipient: before.keys,
    });

    clock.now = START + 5_000;
    const rotated = S2sMeSchema.parse((await call(`POST`, `/s2s/me/rotate`)).body);
    const after = await served();
    expect(rotated.document).toEqual(after);
    expect(after.fingerprint).not.toBe(before.fingerprint);
    expect(after.prev).toMatchObject({ by: `key`, fingerprint: before.fingerprint, keys: before.keys, at: START + 5_000 });
    expect(verifyIdentity(after)).toEqual({ ok: true });
    expect(classifyIdentityChange({ fingerprint: before.fingerprint }, after)).toEqual({ kind: `rotated` });
    expect(rotated.previousKeys).toBe(1);
    expect(rotations).toEqual([{ previous: before.fingerprint, document: after, by: `key` }]);

    const keys = await identity.openWith();
    expect(keys.map((set) => set.fingerprint)).toEqual([after.fingerprint, before.fingerprint]);
    expect(openEnvelope(late, { sender: oldKeys.public, keys })).toMatchObject({ ok: true, payload: { text: `sealed before the rotation` } });

    for (let turn = 0; turn < 4; turn++) {
        await call(`POST`, `/s2s/me/rotate`);
    }
    expect((await me()).previousKeys).toBe(3);
    expect((await identity.openWith()).map((set) => set.fingerprint)).not.toContain(before.fingerprint);
});

test(`keeps its key when it is given another sandbox id, the key before it vouching again, so its document still verifies`, async () => {
    const before = setup();
    const pinned = await before.served();
    await before.call(`POST`, `/s2s/me/rotate`);
    const rotated = await before.served();

    const after = await setup(before.root, undefined, `ba9876543210`).served();
    expect(after).toMatchObject({ sandbox: `ba9876543210`, fingerprint: rotated.fingerprint, prev: { by: `key`, fingerprint: pinned.fingerprint } });
    expect(verifyIdentity(after)).toEqual({ ok: true });
    // A contact still on the key before the rotation follows it, whatever id the sandbox has now.
    expect(classifyIdentityChange({ fingerprint: pinned.fingerprint }, after)).toEqual({ kind: `rotated` });

    // A recovery key's vouch cannot be made again without its secret: left out, and the document verifies without it.
    const lost = setup();
    const { secret } = S2sRecoveryMintedSchema.parse((await setup().call(`POST`, `/s2s/me/recovery`)).body);
    expect((await lost.call(`POST`, `/s2s/me/recover`, { secret })).status).toBe(200);
    const renamed = await setup(lost.root, undefined, `ba9876543210`).served();
    expect(renamed.fingerprint).toBe((await lost.served()).fingerprint);
    expect(renamed.prev).toBeUndefined();
    expect(verifyIdentity(renamed)).toEqual({ ok: true });
});

test(`shows a recovery key once, keeps only its public half, and brings the identity back on a sandbox that lost its volume`, async () => {
    const original = setup();
    const before = await original.served();
    const minted = await original.call(`POST`, `/s2s/me/recovery`);
    expect(minted.status).toBe(200);
    const { secret, fingerprint } = S2sRecoveryMintedSchema.parse(minted.body);
    expect(secret.startsWith(`isrs2.`)).toBe(true);
    expect(fingerprint.startsWith(`isr2:`)).toBe(true);
    const published = await original.served();
    expect(published.recovery).toBe(fingerprint);
    expect(verifyIdentity(published)).toEqual({ ok: true });
    expect((await original.me()).recovery).toBe(true);
    expect(JSON.stringify(await original.me())).not.toContain(secret.slice(`isrs2.`.length));
    expect(readFileSync(original.keysPath, `utf8`)).not.toContain(secret.slice(`isrs2.`.length));

    // The volume lost: a fresh sandbox with the same name and host, and only the pasted secret.
    const fresh = setup();
    fresh.clock.now = START + 86_400_000;
    const recovered = await fresh.call(`POST`, `/s2s/me/recover`, { secret: `  ${secret}\n` });
    expect(recovered.status).toBe(200);
    const after = await fresh.served();
    expect(after.prev).toMatchObject({ by: `recovery`, fingerprint, at: START + 86_400_000 });
    expect(after.recovery).toBe(fingerprint);
    expect(verifyIdentity(after)).toEqual({ ok: true });
    expect(classifyIdentityChange({ fingerprint: before.fingerprint, recovery: fingerprint }, after)).toEqual({ kind: `recovered` });
    expect(fresh.rotations.map((rotation) => rotation.by)).toEqual([`recovery`]);
});

test(`refuses a recovery key that is not one, or not this sandbox's`, async () => {
    const one = setup();
    await one.call(`POST`, `/s2s/me/recovery`);
    const other = setup();
    const { secret } = S2sRecoveryMintedSchema.parse((await other.call(`POST`, `/s2s/me/recovery`)).body);
    expect(await one.call(`POST`, `/s2s/me/recover`, { secret: `hello` })).toEqual({
        status: 400,
        body: expect.objectContaining({ message: `that is no recovery key: one starts isrs2. (or isrs1., for one made before December 2026)` }),
    });
    expect((await one.call(`POST`, `/s2s/me/recover`, { secret })).status).toBe(409);
    expect((await one.call(`POST`, `/s2s/me/recover`, {})).status).toBe(400);
    expect(one.rotations).toEqual([]);
});

test(`moves a sandbox holding an s2s/1 key onto s2s/2 on first need, the old key vouching, keeping its domain, recovery key and old seeds`, async () => {
    const { keysPath, root, txt, clock, served, me, rotations, identity } = setup();
    const old = keySetV1For(`ops`);
    const oldRecovery = recoveryKeyV1For(`ops`);
    // As a build before s2s/2 left the files: an s2s/1 key set, an s2s/1 recovery key, and a domain its record vouched for.
    await openIdentityKeys(keysPath).update(() => ({
        current: storedOf(old, START - DAY),
        previous: [],
        recovery: { keys: oldRecovery.public, fingerprint: oldRecovery.fingerprint, createdAt: START - DAY },
    }));
    await openIdentityDomains(join(root, `history`, `s2s`, `identity-domains.json`)).update(() => ({
        domains: [{ domain: DOMAIN, claimedAt: START - DAY, matched: { fingerprint: old.fingerprint, host: HOST }, checkedAt: START - DAY }],
    }));
    txt.set(`_intentic.${DOMAIN}`, { kind: `records`, records: [[`v=isk1 fp=${old.fingerprint} host=${HOST}`]] });

    const moved = await served();
    expect(moved).toMatchObject({ v: 2, protocols: [`s2s/2`], recovery: oldRecovery.fingerprint, domains: [DOMAIN] });
    expect(moved.prev).toMatchObject({ by: `key`, fingerprint: old.fingerprint, keys: old.public, at: START });
    expect(verifyIdentity(SandboxIdentitySchema.parse(JSON.parse(JSON.stringify(moved))))).toEqual({ ok: true });
    // A contact that pinned the s2s/1 key follows it as a rotation.
    expect(classifyIdentityChange({ fingerprint: old.fingerprint, recovery: oldRecovery.fingerprint }, moved)).toEqual({ kind: `rotated` });
    expect(rotations).toEqual([{ previous: old.fingerprint, document: moved, by: `key` }]);
    // The old seeds stay to open what was sealed to them; nothing moves twice.
    expect((await identity.openWith()).map((set) => [set.v, set.fingerprint])).toEqual([
        [2, moved.fingerprint],
        [1, old.fingerprint],
    ]);
    expect((await me()).previousKeys).toBe(1);
    clock.now = START + 60_000;
    expect(await served()).toEqual(moved);
    expect(rotations).toHaveLength(1);
    // The daily check keeps the domain on the record naming the key that vouched; the view offers the new record to publish.
    await identity.checkDomains();
    expect((await served()).domains).toEqual([DOMAIN]);
    expect((await me()).domains[0]).toMatchObject({ verified: true, record: { value: `v=isk2 fp=${moved.fingerprint} host=${HOST}` } });
});

test(`recovers with a recovery key kept from s2s/1 (isrs1.) onto a fresh s2s/2 key, keeping that key published`, async () => {
    const fresh = setup();
    const oldRecovery = recoveryKeyV1For(`lost`);
    const pinnedBefore = keySetV1For(`lost`);
    fresh.clock.now = START + DAY;
    const recovered = await fresh.call(`POST`, `/s2s/me/recover`, { secret: oldRecovery.secret });
    expect(recovered.status).toBe(200);
    const after = await fresh.served();
    expect(after).toMatchObject({ v: 2, recovery: oldRecovery.fingerprint });
    expect(after.prev).toMatchObject({ by: `recovery`, fingerprint: oldRecovery.fingerprint, keys: oldRecovery.public, at: START + DAY });
    expect(verifyIdentity(after)).toEqual({ ok: true });
    expect(classifyIdentityChange({ fingerprint: pinnedBefore.fingerprint, recovery: oldRecovery.fingerprint }, after)).toEqual({ kind: `recovered` });
});

test(`carries a vouch a person added while it holds, signs again without it once it lapses, and lists why`, async () => {
    const { clock, call, served, identity } = setup();
    const before = await served();
    const vouch = vouchAbout(before);
    const message = uuidv7(START);
    const id = attestationIdOf(vouch);

    clock.now = START + 1_000;
    expect(await identity.addAttestation(vouch, { contact: `c-notary`, message })).toEqual({
        attestations: [{ id, attestation: vouch, contact: `c-notary`, message, acceptedAt: START + 1_000, verified: true, published: true }],
    });
    const carrying = await served();
    expect(carrying.attestations).toEqual([vouch]);
    expect(carrying.issuedAt).toBe(START + 1_000);
    expect(verifyIdentity(carrying)).toEqual({ ok: true });
    expect(verifyAttestation(vouch, carrying, { now: clock.now, trustedIssuers: [keySetFor(`notary`).fingerprint] })).toEqual({ ok: true, trusted: true });

    // Lapsed: the next signing leaves it out by itself; the row stays, saying why, until a person removes it.
    clock.now = START + DAY;
    const lapsed = await served();
    expect(Object.keys(lapsed)).not.toContain(`attestations`);
    expect(lapsed.issuedAt).toBe(START + DAY);
    expect(verifyIdentity(lapsed)).toEqual({ ok: true });
    const listed = S2sAttestationsSchema.parse((await call(`GET`, `/s2s/me/attestations`)).body);
    expect(listed.attestations).toEqual([
        { id, attestation: vouch, contact: `c-notary`, message, acceptedAt: START + 1_000, verified: false, problem: `it lapsed at ${new Date(START + DAY).toISOString()}`, published: false },
    ]);

    expect(await call(`DELETE`, `/s2s/me/attestations/${id}`)).toEqual({ status: 200, body: { attestations: [] } });
    expect(await call(`DELETE`, `/s2s/me/attestations/${id}`)).toEqual({ status: 404, body: expect.objectContaining({ message: `no attestation ${id} is held here` }) });
});

test(`refuses a vouch about another sandbox or key, keeps one per issuer, holds at most four, and keeps one through one rotation only`, async () => {
    const { clock, call, served, identity } = setup();
    const before = await served();
    clock.now = START + 1_000;
    expect(await identity.addAttestation(vouchAbout({ ...before, sandbox: `elsewhere` }), {})).toEqual({
        refused: `that attestation does not verify against this sandbox's identity: it is about sandbox elsewhere, not 0123456789ab`,
        status: 409,
    });

    const issuers = Array.from({ length: S2S_ATTESTATIONS_KEPT_MAX + 1 }, (_, index) => `issuer-${index}`);
    for (const [index, issuer] of issuers.slice(0, -1).entries()) {
        expect(S2sAttestationsSchema.parse(await identity.addAttestation(vouchAbout(before, issuer), {})).attestations).toHaveLength(index + 1);
    }
    expect(await identity.addAttestation(vouchAbout(before, issuers.at(-1)), {})).toEqual({
        refused: `this sandbox's identity already carries ${S2S_ATTESTATIONS_KEPT_MAX} attestations, as many as fit in its document: remove one first`,
        status: 409,
    });
    // A renewal from an issuer already held replaces its earlier one.
    const renewed = vouchAbout(before, `issuer-0`, START + 30 * DAY);
    const afterRenewal = S2sAttestationsSchema.parse(await identity.addAttestation(renewed, {}));
    expect(afterRenewal.attestations.map((row) => row.id).toSorted()).toEqual(
        [renewed, ...issuers.slice(1, -1).map((issuer) => vouchAbout(before, issuer))].map(attestationIdOf).toSorted(),
    );
    expect((await served()).attestations).toHaveLength(S2S_ATTESTATIONS_KEPT_MAX);

    // One rotation keeps them: the new document's prev names the key they were made for. A second leaves them behind.
    await call(`POST`, `/s2s/me/rotate`);
    const rotated = await served();
    expect(rotated.attestations).toHaveLength(S2S_ATTESTATIONS_KEPT_MAX);
    expect(verifyIdentity(rotated)).toEqual({ ok: true });
    await call(`POST`, `/s2s/me/rotate`);
    expect(Object.keys(await served())).not.toContain(`attestations`);
    const listed = S2sAttestationsSchema.parse((await call(`GET`, `/s2s/me/attestations`)).body);
    expect(listed.attestations.map((row) => [row.verified, row.published])).toEqual(Array.from({ length: S2S_ATTESTATIONS_KEPT_MAX }, () => [false, false]));
    expect(listed.attestations[0]?.problem).toBe(`it names key ${before.fingerprint}, which is neither this sandbox's key nor the one before it: its issuer has to vouch again`);
});
