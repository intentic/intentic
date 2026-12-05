import { fromBase64, fromHex, type Hash, verifyInclusion } from "@intentic/network-protocol";
import { type Evidence, isHidden, sameSlot, signerOf } from "./close.js";
import { hashOf, type HsigPublicKey } from "./codec.js";
import { type HsigVerifier, verifyWitness } from "./signing.js";
import { batchHash, type BatchHeader, type Vote, voteLeaf, type VoteSignature, type WitnessSet } from "./witness.js";

/* CHECKING EVIDENCE (README, Accountability): each item is checked alone, against the set of the epoch it is about, and
   names the one witness it convicts. A close takes items about its own epoch and the one before, whose sets it holds. */

export type EvidenceCheck = { readonly ok: true; readonly witness: string; readonly epoch: number; readonly hash: string } | { readonly ok: false; readonly reason: string };

const keyIn = (set: WitnessSet | undefined, witness: string): HsigPublicKey | undefined => set?.members.find((member) => member.witness === witness)?.key;

// Whether a signed vote is the witness's: its batch is its own for the vote's ledger and epoch, the vote sits in it where
// it says, and the header's signature verifies.
export const signedVoteHolds = async (vote: Vote, part: VoteSignature, key: HsigPublicKey, verify: HsigVerifier): Promise<boolean> => {
    if (part.batch.witness !== part.witness || part.batch.epoch !== vote.epoch || part.batch.ledger !== vote.ledger) {
        return false;
    }
    const proof = part.proof.map((hash) => fromBase64(hash));
    const root = fromHex(part.batch.root);
    if (root === undefined || proof.some((hash) => hash?.length !== 32)) {
        return false;
    }
    const hashes = proof.filter((hash): hash is Hash => hash !== undefined);
    return verifyInclusion(part.index, part.batch.count, voteLeaf(vote), hashes, root) && (await verifyWitness(verify, key, "ledger.batch", part.batch, part.sig));
};

const headerHolds = async (header: BatchHeader, sig: { readonly hsig: string }, witness: string, ledger: string, key: HsigPublicKey, verify: HsigVerifier): Promise<boolean> =>
    header.witness === witness && header.ledger === ledger && (await verifyWitness(verify, key, "ledger.batch", header, sig));

// The epoch an item of evidence is about: a close takes items about its own epoch and the one before.
export const evidenceEpoch = (item: Evidence): number => {
    switch (item.kind) {
        case "double-vote":
            return item.first.vote.epoch;
        case "double-batch":
            return item.first.header.epoch;
        case "hidden-batch":
            return item.reveal.statement.epoch;
        case "double-close":
            return item.first.statement.epoch;
    }
};

/* What each kind of evidence claims, checked here and not only by its schema's refinement: a caller may hand in an item
   it never parsed (the type does not carry the refinement), and two copies of one honest statement must never convict. */
const conflicting = (item: Evidence): boolean => {
    switch (item.kind) {
        case "double-vote": {
            const [a, b] = [item.first.vote, item.second.vote];
            return a.epoch === b.epoch && a.account === b.account && a.height === b.height && a.entry !== b.entry;
        }
        case "double-batch":
            return item.first.header.epoch === item.second.header.epoch && item.first.header.number === item.second.header.number && batchHash(item.first.header) !== batchHash(item.second.header);
        case "hidden-batch":
            return true;
        case "double-close":
            return signerOf(item.second.statement) === item.witness && sameSlot(item.first.statement, item.second.statement) && hashOf(item.first.statement) !== hashOf(item.second.statement);
    }
};

const holds = async (item: Evidence, key: HsigPublicKey, verify: HsigVerifier): Promise<boolean> => {
    switch (item.kind) {
        case "double-vote": {
            const { first, second } = item;
            return (
                first.signature.witness === item.witness &&
                second.signature.witness === item.witness &&
                first.vote.ledger === item.ledger &&
                second.vote.ledger === item.ledger &&
                (await signedVoteHolds(first.vote, first.signature, key, verify)) &&
                (await signedVoteHolds(second.vote, second.signature, key, verify))
            );
        }
        case "double-batch":
            return (
                (await headerHolds(item.first.header, item.first.sig, item.witness, item.ledger, key, verify)) &&
                (await headerHolds(item.second.header, item.second.sig, item.witness, item.ledger, key, verify))
            );
        case "hidden-batch": {
            const reveal = item.reveal.statement;
            return (
                reveal.kind === "reveal" &&
                reveal.witness === item.witness &&
                reveal.ledger === item.ledger &&
                (await verifyWitness(verify, key, "ledger.close", reveal, item.reveal.sig)) &&
                (await headerHolds(item.batch.header, item.batch.sig, item.witness, item.ledger, key, verify)) &&
                isHidden(reveal, item.batch.header, batchHash(item.batch.header))
            );
        }
        case "double-close":
            return (
                signerOf(item.first.statement) === item.witness &&
                item.first.statement.ledger === item.ledger &&
                item.second.statement.ledger === item.ledger &&
                (await verifyWitness(verify, key, "ledger.close", item.first.statement, item.first.sig)) &&
                (await verifyWitness(verify, key, "ledger.close", item.second.statement, item.second.sig))
            );
    }
};

// Whether an item of evidence convicts its witness: about `ledger`, about an epoch `setOf` gives a set for, by a member of
// that set, and every signature in it that witness's.
export const checkEvidence = async (item: Evidence, ledger: string, setOf: (epoch: number) => WitnessSet | undefined, verify: HsigVerifier): Promise<EvidenceCheck> => {
    if (item.ledger !== ledger) {
        return { ok: false, reason: "the evidence is about another ledger" };
    }
    if (!conflicting(item)) {
        return { ok: false, reason: "the evidence's two statements do not conflict" };
    }
    const epoch = evidenceEpoch(item);
    const key = keyIn(setOf(epoch), item.witness);
    if (key === undefined) {
        return { ok: false, reason: `${item.witness} is not a witness of epoch ${epoch} in the sets this close holds` };
    }
    return (await holds(item, key, verify)) ? { ok: true, witness: item.witness, epoch, hash: hashOf(item) } : { ok: false, reason: "a statement in the evidence is not the witness's" };
};

// Double-vote evidence from two signed votes by one witness for different entries at one height of one account.
export const doubleVote = (ledger: string, first: { readonly vote: Vote; readonly signature: VoteSignature }, second: { readonly vote: Vote; readonly signature: VoteSignature }): Evidence => ({
    kind: "double-vote",
    ledger,
    witness: first.signature.witness,
    first: { vote: first.vote, signature: first.signature },
    second: { vote: second.vote, signature: second.signature },
});
