import { generateKeySet, generateRecoveryKey, normalizeDomain, recoveryKeyFromSecret, type S2sKeySetV2, txtRecordName, vouchFor } from "@intentic/sandbox-contract/s2s";
import { S2S_DOMAINS_MAX, type S2sIdentityPrevV2, type S2sMe } from "@intentic/sandbox-contract/schemas/s2s";
import { checkedRow, type DomainExpected, type DomainRow } from "./identity-domains.js";
import { currentKeySetOf, type StoredKeySet, storedOf, succeeded } from "./identity-keys.js";
import { domainExpected, type IdentityCore, type IdentityRefusal, type S2sIdentity, type S2sRotation } from "./s2s-identity.js";

// What changes this sandbox's identity: claiming, dropping and checking its own domains, rotating its key, and the
// recovery key that can vouch for a new one after the volume holding the old one was lost.

type DomainChanges = Pick<S2sIdentity, "claimDomain" | "removeDomain" | "checkDomain" | "checkDomains">;
type KeyChanges = Pick<S2sIdentity, "rotate" | "mintRecovery" | "recover" | "onRotated">;

const notFound = (domain: string): IdentityRefusal => ({ refused: `${domain} is not claimed here`, status: 404 });

export const domainChanges = (core: IdentityCore): DomainChanges => {
    const { deps, domainsFile } = core;

    const expected = async (): Promise<DomainExpected> => domainExpected((await core.keys()).current, deps.self().host);

    const check = async (row: DomainRow, against: DomainExpected): Promise<void> => {
        const checked = checkedRow(row, await deps.resolveTxt(txtRecordName(row.domain)), against, deps.now());
        await domainsFile.update((file) => ({ domains: file.domains.map((other) => (other.domain === checked.domain ? checked : other)) }));
    };

    return {
        claimDomain: async (raw) => {
            const domain = normalizeDomain(raw);
            if (domain === undefined) {
                return { refused: `"${raw.slice(0, 80)}" is no domain: give it as ops.example.com, without a port`, status: 400 };
            }
            const file = await domainsFile.read();
            if (!file.domains.some((row) => row.domain === domain) && file.domains.length >= S2S_DOMAINS_MAX) {
                return { refused: `this sandbox already claims ${S2S_DOMAINS_MAX} domains`, status: 409 };
            }
            await domainsFile.update((current) =>
                current.domains.some((row) => row.domain === domain) ? current : { domains: [...current.domains, { domain, claimedAt: deps.now() }] },
            );
            return core.me();
        },
        removeDomain: async (domain) => {
            if (!(await domainsFile.read()).domains.some((row) => row.domain === domain)) {
                return notFound(domain);
            }
            await domainsFile.update((current) => ({ domains: current.domains.filter((row) => row.domain !== domain) }));
            return core.me();
        },
        checkDomain: async (domain) => {
            const row = (await domainsFile.read()).domains.find((candidate) => candidate.domain === domain);
            if (row === undefined) {
                return notFound(domain);
            }
            await check(row, await expected());
            return core.me();
        },
        // With no domain claimed it reads no keys, so a sandbox that never needed its identity makes none for this.
        checkDomains: async () => {
            const { domains } = await domainsFile.read();
            if (domains.length === 0) {
                return;
            }
            const against = await expected();
            for (const row of domains) {
                await check(row, against);
            }
        },
    };
};

export const keyChanges = (core: IdentityCore): KeyChanges => {
    const { deps, keysFile, tell } = core;

    // The current set replaced by a fresh one that `vouch` speaks for, then the contacts told. Both read off the set the
    // write replaces: of two rotations at once, the second's key is vouched for by the first's, not by the key both began at.
    const succeed = async (by: S2sRotation["by"], vouch: (current: StoredKeySet, next: S2sKeySetV2, at: number) => S2sIdentityPrevV2): Promise<S2sMe> => {
        const at = deps.now();
        const made = (await core.keys()).current;
        const next = generateKeySet(deps.random);
        let previous = made.fingerprint;
        await keysFile.update((stored) => {
            const current = stored.current ?? made;
            previous = current.fingerprint;
            return succeeded(stored, storedOf(next, at, vouch(current, next, at)), at);
        });
        tell({ previous, document: await core.document(), by });
        return core.me();
    };

    return {
        rotate: () => succeed("key", (current, next, at) => vouchFor(deps.self().sandbox, next, { by: "key", keySet: currentKeySetOf(current) }, at)),
        // An hsig-root/1 key (`isrs2.`), replacing whatever recovery key was published, an s2s/1 one included.
        mintRecovery: async () => {
            await core.keys();
            const recovery = generateRecoveryKey(deps.random);
            await keysFile.update((stored) => ({ ...stored, recovery: { keys: recovery.public, fingerprint: recovery.fingerprint, createdAt: deps.now() } }));
            return { secret: recovery.secret, fingerprint: recovery.fingerprint };
        },
        // An `isrs2.` key, or an `isrs1.` one kept from before s2s/2, which recovers the sandbox it was made for all the same.
        recover: async (secret) => {
            const recovery = recoveryKeyFromSecret(secret);
            if (recovery === undefined) {
                return { refused: "that is no recovery key: one starts isrs2. (or isrs1., for one made before December 2026)", status: 400 };
            }
            const kept = (await keysFile.read()).recovery;
            if (kept !== undefined && kept.fingerprint !== recovery.fingerprint) {
                return { refused: `that recovery key is ${recovery.fingerprint}, not this sandbox's ${kept.fingerprint}`, status: 409 };
            }
            // A sandbox whose volume was lost has no record of it, so the pasted key is published again as its recovery key.
            const createdAt = kept?.createdAt ?? deps.now();
            await keysFile.update((stored) => ({ ...stored, recovery: { keys: recovery.public, fingerprint: recovery.fingerprint, createdAt } }));
            return succeed("recovery", (_current, next, at) => vouchFor(deps.self().sandbox, next, { by: "recovery", recovery }, at));
        },
        onRotated: core.onRotated,
    };
};
