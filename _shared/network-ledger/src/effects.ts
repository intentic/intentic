import { formatRef, parseRef } from "@intentic/network-protocol";
import { type ChainEntry, isWitnessKey } from "./chain.js";
import { accountIn, putAccount, type Run } from "./close-run.js";
import { niDigest, personhoodAccountOf } from "./codec.js";
import { type AccountLeaf, attestationOf, candidateOf, countingHolder, founderOf, proposalOf, type TagLeaf, tagOf, voterOf } from "./ledger.js";
import { activationOf, type UpcomingLaw } from "./laws.js";
import { leafKeys } from "./state.js";

/* STEP 6, RECORDS' EFFECTS (README, Personhood, Witnesses, Governance), in the order step 3 applied them: attestations
   and revocations move tags between accounts, registrations make candidates, ballots and proposals make the tallies.
   An effect whose own rule fails here (an attestation naming a witness key or an account attested in another namespace,
   a ninth holder of a tag) is a no-op: the entry still took its height and paid its fee. */

const TAG_LINES_MAX = 8;
const PERSONS_MAX = 8;

// The entry an attestation is named by: `inp://<address>/<seq>/<leaf>` (a log entry), or its id.
const entryUriOf = (entry: ChainEntry): string => {
    const ref = parseRef(entry.account);
    return entry.proof.kind === "log" && ref?.kind === "author" ? formatRef({ kind: "entry", address: ref.address, seq: entry.proof.log.entry.seq, leaf: entry.id }) : entry.id;
};

interface TagName {
    readonly era: number;
    readonly ns: string;
    readonly tag: string;
}

// A tag leaf's lines changed: recount it, and move the tag between the accounts' `persons`.
const recount = (run: Run, name: TagName, before: TagLeaf | undefined, holders: TagLeaf["holders"]): void => {
    const counting = countingHolder(holders);
    run.state.set(leafKeys.tag(name.era, name.ns, name.tag), { kind: "tag", holders, counting });
    const previous = before?.counting ?? null;
    if (previous === counting) {
        return;
    }
    const same = (person: AccountLeaf["persons"][number]): boolean => person.era === name.era && person.ns === name.ns && person.tag === name.tag;
    if (previous !== null) {
        const leaf = accountIn(run.state, previous);
        putAccount(run, previous, { ...leaf, persons: leaf.persons.filter((person) => !same(person)) });
    }
    if (counting !== null) {
        const leaf = accountIn(run.state, counting);
        if (leaf.persons.length < PERSONS_MAX && !leaf.persons.some(same)) {
            putAccount(run, counting, { ...leaf, persons: [...leaf.persons, { era: name.era, ns: name.ns, tag: name.tag }] });
        }
    }
};

const attest = (run: Run, entry: ChainEntry): void => {
    const { record } = entry;
    if (record["@type"] !== "PersonhoodAttestation") {
        return;
    }
    const holder = personhoodAccountOf(record.holder);
    if (holder === undefined || isWitnessKey(run.state, record.holder) || accountIn(run.state, holder).persons.some((person) => person.ns !== record.ns)) {
        return;
    }
    const before = tagOf(run.state, record.era, record.ns, record.tag);
    const lines = before?.holders ?? [];
    const at = lines.findIndex((existing) => existing.verifier === entry.account && existing.account === holder);
    if (at < 0 && lines.length >= TAG_LINES_MAX) {
        return;
    }
    const replaced = lines[at];
    if (replaced !== undefined) {
        run.state.delete(leafKeys.attestation(replaced.attestation));
    }
    const uri = entryUriOf(entry);
    const line = { account: holder, attestation: uri, verifier: entry.account, assurance: record.assurance, notBefore: record.notBefore, notAfter: record.notAfter };
    const holders = at < 0 ? [...lines, line] : lines.map((existing, index) => (index === at ? line : existing));
    putAccount(run, holder, { ...accountIn(run.state, holder), key: record.holder });
    run.state.set(leafKeys.attestation(uri), { kind: "attestation", era: record.era, ns: record.ns, tag: record.tag, holder });
    recount(run, record, before, holders);
};

const revoke = (run: Run, entry: ChainEntry): void => {
    const { record } = entry;
    if (record["@type"] !== "PersonhoodRevocation") {
        return;
    }
    const uri = record.attestation["@id"];
    const index = attestationOf(run.state, uri);
    const before = index === undefined ? undefined : tagOf(run.state, index.era, index.ns, index.tag);
    if (index === undefined || before === undefined) {
        return;
    }
    const holders = before.holders.filter((line) => !(line.attestation === uri && line.verifier === entry.account));
    if (holders.length === before.holders.length) {
        return;
    }
    run.state.delete(leafKeys.attestation(uri));
    recount(run, index, before, holders);
};

const register = (run: Run, entry: ChainEntry): void => {
    const { record } = entry;
    if (record["@type"] !== "RegisterAction") {
        return;
    }
    const key = leafKeys.candidate(entry.account);
    const known = candidateOf(run.state, entry.account);
    if (record.actionStatus === "CompletedActionStatus") {
        if (known !== undefined) {
            run.state.set(key, { ...known, active: false });
        }
        return;
    }
    const score = known?.score ?? Math.floor(run.rules.params.scoreMax / 2);
    const candidate = { kind: "candidate" as const, key: record.witnessKey, operator: record.agent["@id"], active: true, score };
    run.state.set(key, known?.jailedUntil === undefined ? candidate : { ...candidate, jailedUntil: known.jailedUntil });
};

const ballot = (run: Run, entry: ChainEntry): void => {
    const { record } = entry;
    if (record["@type"] !== "VoteAction") {
        return;
    }
    const law = niDigest(record.object["@id"]);
    const proposal = law === undefined ? undefined : proposalOf(run.state, law);
    if (law === undefined || proposal === undefined) {
        return;
    }
    // One ballot per person: judged, like the ballot itself, in the state the epoch started from.
    const key = leafKeys.ballot(law, voterOf(run.S, entry.account, run.ctx.epoch));
    const earlier = run.state.get(key);
    const tally = { yes: proposal.yes, no: proposal.no, abstain: proposal.abstain };
    if (earlier?.kind === "ballot") {
        tally[earlier.option] -= 1;
    }
    tally[record.actionOption] += 1;
    run.state.set(leafKeys.proposal(law), { ...proposal, ...tally });
    run.state.set(key, { kind: "ballot", option: record.actionOption, epoch: run.ctx.epoch, account: entry.account });
};

// A proposal opens for votingEpochs; a founder's law, before handover, passes as it is applied.
const propose = (run: Run, entry: ChainEntry, passed: UpcomingLaw[]): void => {
    const { record } = entry;
    if (record["@type"] !== "Legislation") {
        return;
    }
    const e = run.ctx.epoch;
    const byFounder = founderOf(run.S, entry.account);
    run.state.set(leafKeys.proposal(entry.id), {
        kind: "proposal",
        proposer: entry.account,
        legislationType: record.legislationType,
        changes: record.changes,
        opens: e + 1,
        closes: e + run.rules.params.votingEpochs,
        yes: 0,
        no: 0,
        abstain: 0,
        electorate: 0,
        status: byFounder ? "passed" : "open",
    });
    if (byFounder) {
        passed.push({ activatesEpoch: activationOf(run, record.changes, record.legislationType), law: entry.id, legislationType: record.legislationType, changes: record.changes });
    }
};

// Step 6. Returns the laws founders passed by writing them.
export const applyEffects = (run: Run): UpcomingLaw[] => {
    const passed: UpcomingLaw[] = [];
    for (const { entry, valid } of run.applied) {
        if (!valid) {
            continue;
        }
        switch (entry.record["@type"]) {
            case "PersonhoodAttestation":
                attest(run, entry);
                break;
            case "PersonhoodRevocation":
                revoke(run, entry);
                break;
            case "RegisterAction":
                register(run, entry);
                break;
            case "VoteAction":
                ballot(run, entry);
                break;
            case "Legislation":
                propose(run, entry, passed);
                break;
            default:
                break;
        }
    }
    return passed;
};
