import type { CloseCertificate, Inputs, SignedClose } from "../close.js";
import type { OwnerEquivocationProof } from "../witness-node.js";
import type { CertifyRequest, ChainLink, Refusal, Vote, VoteSignature } from "../witness.js";

/* WHAT TRAVELS IN THE SIMULATION: the certify and lodge doors and their answers, owner-equivocation proofs between
   witnesses, close statements, reveals with their inputs, and the pulls a witness that missed something makes (inputs
   it lacks, the close certificate of an epoch it is still closing). Messages are objects passed by reference: the
   network delays, reorders and loses them, it never changes them. */

export type Msg =
    | { readonly kind: "certify"; readonly tag: string; readonly request: CertifyRequest }
    | { readonly kind: "voted"; readonly tag: string; readonly vote: Vote; readonly signature: VoteSignature }
    | { readonly kind: "refused"; readonly tag: string; readonly reason: Refusal; readonly epoch: number }
    | { readonly kind: "lodge"; readonly links: readonly ChainLink[] }
    | { readonly kind: "lodged"; readonly epoch: number; readonly accepted: readonly string[] }
    | { readonly kind: "equivocation"; readonly proof: OwnerEquivocationProof }
    | { readonly kind: "close"; readonly signed: SignedClose }
    | { readonly kind: "reveal"; readonly commit: SignedClose; readonly inputs: Inputs }
    | { readonly kind: "want"; readonly epoch: number; readonly witnesses: readonly string[] }
    | { readonly kind: "status"; readonly epoch: number }
    | { readonly kind: "decided"; readonly certificate: CloseCertificate };
