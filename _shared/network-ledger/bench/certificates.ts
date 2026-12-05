import { cpus, totalmem } from "node:os";
import { canonicalBytes, toBase64, toHex } from "@intentic/network-protocol";
import { hsigKeyPairFromSeed, hsigPublicFromBytes, hsigPublicToBytes, hsigSigFromBytes, hsigSign, hsigSigToBytes, hsigVerify, type HsigKeyPair } from "@intentic/sandbox-contract/crypto";
import { quorumOf, WEIGHT_TOTAL } from "../src/amounts.js";
import { fromBase64Url, type HsigPublicKey, type HsigSig, toBase64Url } from "../src/codec.js";
import { cachingVerifier, EXTENSION_SUITE_DOMAIN, type HsigVerifier, witnessMessage } from "../src/signing.js";
import { type BatchHeader, batchHash, type Certificate, checkCertificate, type CompactCertificate, inclusionProofs, type Vote, voteLeaf, type WitnessSet } from "../src/witness.js";

/* WHAT A CERTIFICATE COSTS WITH THE REAL SIGNATURES (README, Benchmark): hsig/1 (Ed25519 + ML-DSA-87) from
   @intentic/sandbox-contract. For 7, 21 and 64 equal witnesses and batches of 1, 100 and 1,000 votes: a witness's cost
   to sign one batch (tree, proofs and one hsig/1 signature), a verifier's cost to check one certificate alone (one
   hsig/1 verification per signer) and a batch of them with a verifier that remembers headers, and the bytes of a
   certificate in full and in compact form. Run: pnpm --filter @intentic/network-ledger bench. */

const LEDGER = "ni:///sha-256;AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

const keyOf = (keys: HsigKeyPair): HsigPublicKey => ({ hsig: toBase64Url(hsigPublicToBytes(keys.public)) });

const verifier: HsigVerifier = (domain, message, key, sig) => {
    const publicKey = hsigPublicFromBytes("hsig/1", fromBase64Url(key.hsig) ?? new Uint8Array());
    const signature = hsigSigFromBytes("hsig/1", fromBase64Url(sig.hsig) ?? new Uint8Array());
    return publicKey !== undefined && signature !== undefined && hsigVerify("hsig/1", domain, message, signature, publicKey);
};

const sign = (keys: HsigKeyPair, header: BatchHeader): HsigSig => ({ hsig: toBase64Url(hsigSigToBytes(hsigSign(EXTENSION_SUITE_DOMAIN, witnessMessage("ledger.batch", header), keys))) });

const median = (samples: readonly number[]): number => samples.toSorted((a, b) => a - b)[Math.floor(samples.length / 2)] ?? 0;
const time = async (run: () => Promise<void> | void, repeat: number): Promise<number> => {
    const samples: number[] = [];
    for (let at = 0; at < repeat; at++) {
        const started = performance.now();
        await run();
        samples.push(performance.now() - started);
    }
    return median(samples);
};

const votesOf = (count: number): Vote[] =>
    Array.from({ length: count }, (_, at) => ({ v: 1, kind: "vote", ledger: LEDGER, epoch: 7, account: `ph:${at.toString(16).padStart(64, "0")}`, height: 1 + (at % 5), entry: (at + 1).toString(16).padStart(64, "f") }));

interface Signed {
    readonly header: BatchHeader;
    readonly sig: HsigSig;
    readonly proofs: string[][];
}

// One witness's batch over `votes`: the tree and every vote's inclusion proof in one pass, the header, one signature.
const signBatchOf = (keys: HsigKeyPair, witness: string, votes: readonly Vote[]): Signed => {
    const { root, proofs } = inclusionProofs(votes.map((vote) => voteLeaf(vote)));
    const header: BatchHeader = { v: 1, kind: "batch", ledger: LEDGER, epoch: 7, witness, number: 0, count: votes.length, root: toHex(root) };
    return { header, sig: sign(keys, header), proofs: proofs.map((proof) => proof.map((hash) => toBase64(hash))) };
};

// The certificate of vote `index`: every signer's signature with its proof, in witness order.
const certificateOf = (votes: readonly Vote[], signed: readonly Signed[], index: number): Certificate => {
    const vote = votes[index];
    if (vote === undefined) {
        throw new Error(`no vote ${String(index)}`);
    }
    const signatures = signed.map((item) => ({ witness: item.header.witness, batch: item.header, sig: item.sig, index, proof: item.proofs[index] ?? [] }));
    return { vote, signatures: signatures.toSorted((a, b) => (a.witness < b.witness ? -1 : 1)) };
};

const main = async (): Promise<void> => {
    const keys = Array.from({ length: 64 }, (_, at) => hsigKeyPairFromSeed("hsig/1", new Uint8Array(64).fill(at + 1)));
    const rows: string[] = [];
    const sizes: string[] = [];
    const signRows: string[] = [];
    for (const batch of [1, 100, 1000]) {
        const votes = votesOf(batch);
        const first = keys[0];
        if (first !== undefined) {
            const ms = await time(() => {
                signBatchOf(first, "inp://w0.bench", votes);
            }, batch === 1000 ? 5 : 15);
            signRows.push(`| ${batch.toLocaleString("en")} | ${ms.toFixed(2)} | ${(ms / batch).toFixed(3)} |`);
        }
    }
    for (const witnesses of [7, 21, 64]) {
        const share = Math.floor(WEIGHT_TOTAL / witnesses);
        const set: WitnessSet = {
            epoch: 7,
            members: keys.slice(0, witnesses).map((pair, at) => ({ witness: `inp://w${String(at)}.bench`, weight: share + (at < WEIGHT_TOTAL - share * witnesses ? 1 : 0), key: keyOf(pair) })),
        };
        let weight = 0;
        const signers = set.members.filter((member) => {
            const take = weight < quorumOf(WEIGHT_TOTAL);
            weight += take ? member.weight : 0;
            return take;
        });
        for (const batch of [1, 100, 1000]) {
            const votes = votesOf(batch);
            const signed = signers.map((member) => signBatchOf(keys[set.members.indexOf(member)] ?? keys[0] ?? hsigKeyPairFromSeed("hsig/1", new Uint8Array(64)), member.witness, votes));
            const one = certificateOf(votes, signed, 0);
            const alone = await time(async () => {
                if (!(await checkCertificate(one, set, verifier)).ok) {
                    throw new Error("the certificate does not verify");
                }
            }, 3);
            const all = await time(async () => {
                const cached = cachingVerifier(verifier);
                for (let index = 0; index < batch; index++) {
                    if (!(await checkCertificate(certificateOf(votes, signed, index), set, cached)).ok) {
                        throw new Error("a certificate does not verify");
                    }
                }
            }, 1);
            const compact: CompactCertificate = { vote: one.vote, signatures: one.signatures.map((part) => ({ witness: part.witness, batch: batchHash(part.batch), index: part.index, proof: part.proof })) };
            const headers = signed.reduce((sum, item) => sum + canonicalBytes({ header: item.header, sig: item.sig }).length, 0);
            rows.push(`| ${witnesses} | ${signers.length} | ${batch.toLocaleString("en")} | ${alone.toFixed(1)} | ${all.toFixed(0)} | ${(all / batch).toFixed(2)} |`);
            sizes.push(
                `| ${witnesses} | ${signers.length} | ${batch.toLocaleString("en")} | ${canonicalBytes(one).length.toLocaleString("en")} | ${canonicalBytes(compact).length.toLocaleString("en")} | ${Math.round(canonicalBytes(compact).length + headers / batch).toLocaleString("en")} |`,
            );
        }
    }
    const cpu = cpus()[0]?.model ?? "unknown";
    const utcDay = new Date().toISOString().slice(0, 10);
    process.stdout.write(
        [
            `Machine: ${cpu}, ${String(cpus().length)} threads, ${String(Math.round(totalmem() / 1024 ** 3))} GiB, ${process.platform}; Bun ${process.versions.bun ?? "?"}; ${utcDay} UTC`,
            "",
            "| Batch | Sign one batch (ms) | Per entry (ms) |",
            "| ---: | ---: | ---: |",
            ...signRows,
            "",
            "| Witnesses | Signers | Batch | Verify one certificate (ms) | Verify the batch's certificates (ms) | Per entry (ms) |",
            "| ---: | ---: | ---: | ---: | ---: | ---: |",
            ...rows,
            "",
            "| Witnesses | Signers | Batch | Certificate (bytes) | Compact (bytes) | Compact + headers per entry (bytes) |",
            "| ---: | ---: | ---: | ---: | ---: | ---: |",
            ...sizes,
            "",
        ].join("\n"),
    );
};

await main();
