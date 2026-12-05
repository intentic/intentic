import { faultyMaxOf, quorumOf } from "./amounts.js";
import { type CloseCertificate, type CloseStatement, type CloseValue, closeValueId, type Evidence, proposerOf, sameSlot, type SignedClose, signerOf } from "./close.js";
import { hashOf } from "./codec.js";
import type { Params } from "./params.js";
import { totalOf, type WitnessSet } from "./witness.js";

/* AGREEING ON THE CLOSE (README, Agreeing on the close): Tendermint (Buchman, Kwon and Milosevic 2018, Algorithm 1),
   weighted, as a state machine a witness feeds with the signed statements it receives and the timeouts that fire. It
   answers with the statements to sign and send, the timeouts to schedule, a decision once precommits worth a quorum
   name one value, and double-close evidence for any witness that signed two statements in one slot. Validity is the
   host's: `valid(value)` says whether the witness has fetched every input the value lists and recomputed it byte for
   byte; a value it cannot check yet is not valid now, and `recheck` runs the rules again once it can. */

export type Step = "propose" | "prevote" | "precommit";
export type TimeoutKind = "propose" | "prevote" | "precommit";

export interface Oracle {
    // Whether the value is valid as far as this witness can tell now.
    readonly valid: (value: CloseValue) => boolean;
    // The value this witness proposes when it has no valid one: every committed reveal it has checked, if worth a quorum.
    readonly propose: () => CloseValue | undefined;
}

export interface AgreementOutput {
    readonly send: CloseStatement[];
    readonly timers: { readonly kind: TimeoutKind; readonly round: number; readonly afterMs: number }[];
    decided?: CloseCertificate;
    readonly evidence: Evidence[];
}

// One witness's prevote or precommit for one value in one round. A witness that signed two in one slot is counted for
// each, as the paper counts messages: its weight is faulty weight either way, and honest witnesses that saw different
// halves of its equivocation still reach the same tallies once they hold the same messages.
interface Tally {
    readonly witness: string;
    readonly value: string | null;
    readonly signed: SignedClose;
}

export interface AgreementState {
    readonly ledger: string;
    readonly epoch: number;
    readonly self: string;
    readonly set: WitnessSet;
    readonly params: Params;
    round: number;
    step: Step;
    lockedValue: CloseValue | undefined;
    lockedRound: number;
    validValue: CloseValue | undefined;
    validRound: number;
    decision: CloseCertificate | undefined;
    started: boolean;
    readonly proposals: Map<number, { readonly value: CloseValue; readonly validRound: number }>;
    readonly prevotes: Map<number, Map<string, Tally>>;
    readonly precommits: Map<number, Map<string, Tally>>;
    readonly slots: Map<string, SignedClose>;
    readonly fired: Set<string>;
}

export const newAgreement = (ledger: string, epoch: number, self: string, set: WitnessSet, params: Params): AgreementState => ({
    ledger,
    epoch,
    self,
    set,
    params,
    round: 0,
    step: "propose",
    lockedValue: undefined,
    lockedRound: -1,
    validValue: undefined,
    validRound: -1,
    decision: undefined,
    started: false,
    proposals: new Map(),
    prevotes: new Map(),
    precommits: new Map(),
    slots: new Map(),
    fired: new Set(),
});

const output = (): AgreementOutput => ({ send: [], timers: [], evidence: [] });
const weightOf = (state: AgreementState, witness: string): number => state.set.members.find((member) => member.witness === witness)?.weight ?? 0;
const quorum = (state: AgreementState): number => quorumOf(totalOf(state.set));
// More than the faulty weight can be: f + 1 in the paper.
const beyondFaulty = (state: AgreementState): number => faultyMaxOf(totalOf(state.set)) + 1;

const weightFor = (state: AgreementState, tallies: Map<number, Map<string, Tally>>, round: number, value: string | null | "any"): number => {
    const counted = new Set<string>();
    let total = 0;
    for (const tally of tallies.get(round)?.values() ?? []) {
        if ((value === "any" || tally.value === value) && !counted.has(tally.witness)) {
            counted.add(tally.witness);
            total += weightOf(state, tally.witness);
        }
    }
    return total;
};

const statement = (state: AgreementState, kind: "prevote" | "precommit", value: string | null): CloseStatement => ({
    v: 1,
    kind,
    ledger: state.ledger,
    epoch: state.epoch,
    round: state.round,
    witness: state.self,
    value,
});

const timeoutOf = (state: AgreementState, kind: TimeoutKind, round: number): number => {
    const base = kind === "propose" ? state.params.proposeMs : kind === "prevote" ? state.params.prevoteMs : state.params.precommitMs;
    return base + round * state.params.roundStepMs;
};

// StartRound(r): the proposer offers its valid value, or a new one; everyone else waits for it.
const startRound = (state: AgreementState, round: number, oracle: Oracle, out: AgreementOutput): void => {
    state.round = round;
    state.step = "propose";
    if (proposerOf(state.ledger, state.set, round) === state.self) {
        const value = state.validValue ?? oracle.propose();
        if (value !== undefined) {
            out.send.push({ v: 1, kind: "proposal", ledger: state.ledger, epoch: state.epoch, round, proposer: state.self, value, validRound: state.validRound });
        }
    }
    out.timers.push({ kind: "propose", round, afterMs: timeoutOf(state, "propose", round) });
};

const prevote = (state: AgreementState, value: string | null, out: AgreementOutput): void => {
    out.send.push(statement(state, "prevote", value));
    state.step = "prevote";
};
const precommit = (state: AgreementState, value: string | null, out: AgreementOutput): void => {
    out.send.push(statement(state, "precommit", value));
    state.step = "precommit";
};

// Lines 22 and 28: the round's proposal, prevoted if valid and not against this witness's lock.
const onProposal = (state: AgreementState, oracle: Oracle, out: AgreementOutput): boolean => {
    const proposal = state.proposals.get(state.round);
    if (state.step !== "propose" || proposal === undefined) {
        return false;
    }
    const id = closeValueId(proposal.value);
    const lockedId = state.lockedValue === undefined ? undefined : closeValueId(state.lockedValue);
    if (proposal.validRound === -1) {
        prevote(state, oracle.valid(proposal.value) && (state.lockedRound === -1 || lockedId === id) ? id : null, out);
        return true;
    }
    if (proposal.validRound < state.round && weightFor(state, state.prevotes, proposal.validRound, id) >= quorum(state)) {
        prevote(state, oracle.valid(proposal.value) && (state.lockedRound <= proposal.validRound || lockedId === id) ? id : null, out);
        return true;
    }
    return false;
};

// Line 36: a valid proposal with a polka in this round locks it (if still prevoting) and makes it the valid value.
const onPolka = (state: AgreementState, oracle: Oracle, out: AgreementOutput): boolean => {
    const proposal = state.proposals.get(state.round);
    const key = `polka:${String(state.round)}`;
    if (proposal === undefined || state.step === "propose" || state.fired.has(key)) {
        return false;
    }
    const id = closeValueId(proposal.value);
    if (weightFor(state, state.prevotes, state.round, id) < quorum(state) || !oracle.valid(proposal.value)) {
        return false;
    }
    state.fired.add(key);
    if (state.step === "prevote") {
        state.lockedValue = proposal.value;
        state.lockedRound = state.round;
        precommit(state, id, out);
    }
    state.validValue = proposal.value;
    state.validRound = state.round;
    return true;
};

// Lines 34, 44 and 47: timers on any quorum of prevotes or precommits, and a nil precommit on a quorum of nil prevotes.
const onQuorums = (state: AgreementState, out: AgreementOutput): boolean => {
    let moved = false;
    const prevoteKey = `prevotes:${String(state.round)}`;
    if (state.step === "prevote" && !state.fired.has(prevoteKey) && weightFor(state, state.prevotes, state.round, "any") >= quorum(state)) {
        state.fired.add(prevoteKey);
        out.timers.push({ kind: "prevote", round: state.round, afterMs: timeoutOf(state, "prevote", state.round) });
        moved = true;
    }
    if (state.step === "prevote" && weightFor(state, state.prevotes, state.round, null) >= quorum(state)) {
        precommit(state, null, out);
        moved = true;
    }
    const precommitKey = `precommits:${String(state.round)}`;
    if (!state.fired.has(precommitKey) && weightFor(state, state.precommits, state.round, "any") >= quorum(state)) {
        state.fired.add(precommitKey);
        out.timers.push({ kind: "precommit", round: state.round, afterMs: timeoutOf(state, "precommit", state.round) });
        moved = true;
    }
    return moved;
};

// Line 49: a proposal with precommits worth a quorum in its round, in any round, decides it.
const onDecision = (state: AgreementState, oracle: Oracle, out: AgreementOutput): boolean => {
    if (state.decision !== undefined) {
        return false;
    }
    for (const [round, proposal] of state.proposals) {
        const id = closeValueId(proposal.value);
        if (weightFor(state, state.precommits, round, id) >= quorum(state) && oracle.valid(proposal.value)) {
            const precommits = [...(state.precommits.get(round)?.values() ?? [])]
                .filter((tally) => tally.value === id)
                .map((tally) => ({ witness: tally.witness, sig: tally.signed.sig }))
                .toSorted((a, b) => (a.witness < b.witness ? -1 : 1));
            state.decision = { value: proposal.value, round, precommits };
            out.decided = state.decision;
            return true;
        }
    }
    return false;
};

// Line 55: messages worth more than the faulty weight from a later round move this witness there.
const onLaterRound = (state: AgreementState, oracle: Oracle, out: AgreementOutput): boolean => {
    const later = new Map<number, Set<string>>();
    for (const signed of state.slots.values()) {
        const { statement: said } = signed;
        if (said.kind !== "commit" && said.kind !== "reveal" && said.round > state.round) {
            const witnesses = later.get(said.round) ?? new Set<string>();
            witnesses.add(signerOf(said));
            later.set(said.round, witnesses);
        }
    }
    const round = [...later]
        .filter(([, witnesses]) => [...witnesses].reduce((sum, witness) => sum + weightOf(state, witness), 0) >= beyondFaulty(state))
        .map(([candidate]) => candidate)
        .toSorted((a, b) => a - b)[0];
    if (round === undefined) {
        return false;
    }
    startRound(state, round, oracle, out);
    return true;
};

// Runs every rule until none fires.
const progress = (state: AgreementState, oracle: Oracle, out: AgreementOutput): AgreementOutput => {
    if (!state.started) {
        return out;
    }
    for (let moved = state.decision === undefined; moved && state.decision === undefined; ) {
        moved = onDecision(state, oracle, out) || onProposal(state, oracle, out) || onPolka(state, oracle, out) || onQuorums(state, out) || onLaterRound(state, oracle, out);
    }
    return out;
};

// The witness starts round 0, `revealMs` after it revealed (README, Agreeing on the close).
export const startAgreement = (state: AgreementState, oracle: Oracle): AgreementOutput => {
    const out = output();
    if (!state.started) {
        state.started = true;
        startRound(state, 0, oracle, out);
    }
    return progress(state, oracle, out);
};

const slotOf = (said: CloseStatement): string => `${said.kind}:${signerOf(said)}:${said.kind === "commit" || said.kind === "reveal" ? -1 : said.round}`;

// A signed statement from a witness of the epoch, its signature already checked by the host. A second, different
// statement in a slot is double-close evidence; a prevote or precommit still counts for its value (see Tally).
export const receive = (state: AgreementState, signed: SignedClose, oracle: Oracle): AgreementOutput => {
    const out = output();
    const said = signed.statement;
    const signer = signerOf(said);
    if (said.ledger !== state.ledger || said.epoch !== state.epoch || weightOf(state, signer) === 0 || said.kind === "commit" || said.kind === "reveal") {
        return out;
    }
    const slot = slotOf(said);
    const earlier = state.slots.get(slot);
    if (earlier === undefined) {
        state.slots.set(slot, signed);
    } else if (earlier !== signed && sameSlot(earlier.statement, said) && hashOf(earlier.statement) !== hashOf(said)) {
        out.evidence.push({ kind: "double-close", ledger: state.ledger, witness: signer, first: earlier, second: signed });
    }
    if (said.kind === "proposal") {
        if (earlier === undefined && proposerOf(state.ledger, state.set, said.round) === signer) {
            state.proposals.set(said.round, { value: said.value, validRound: said.validRound });
        }
        return progress(state, oracle, out);
    }
    const tallies = said.kind === "prevote" ? state.prevotes : state.precommits;
    const round = tallies.get(said.round) ?? new Map<string, Tally>();
    const key = `${signer}\n${String(said.value)}`;
    if (!round.has(key)) {
        round.set(key, { witness: signer, value: said.value, signed });
        tallies.set(said.round, round);
    }
    return progress(state, oracle, out);
};

// A timeout the host scheduled fired.
export const timeout = (state: AgreementState, kind: TimeoutKind, round: number, oracle: Oracle): AgreementOutput => {
    const out = output();
    if (round === state.round && state.decision === undefined) {
        if (kind === "propose" && state.step === "propose") {
            prevote(state, null, out);
        } else if (kind === "prevote" && state.step === "prevote") {
            precommit(state, null, out);
        } else if (kind === "precommit") {
            startRound(state, round + 1, oracle, out);
        }
    }
    return progress(state, oracle, out);
};

// Validity may have changed (an input arrived): the rules run again.
export const recheck = (state: AgreementState, oracle: Oracle): AgreementOutput => progress(state, oracle, output());
