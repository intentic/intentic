import type { NoticeModel } from "@intentic/ui/async";
import type { OperationFailure, RunOptions } from "./operationRun";

// A KEY THAT CARRIES ITS RUN'S TYPES. A ledger key is a string any caller may spell, and a string says nothing of what a
// run under it holds: two callers once filed one result and a list under one key, and the reader of the list threw on
// the other's result. A family is declared once, with the value, failure and progress every run under it has and the
// parameters its keys are built from, and every starter and reader names its keys through it, so they cannot disagree:
//
//     export const LAND = operationKey<LandResult>()((id: string) => `agents/${id}/land`);
//     useOperation(LAND(id))           // an OperationView<LandResult>
//     runOperation(LAND(id), { ... })  // whose task must answer a LandResult
//
// The empty first call is only there so the types can be written while the parameters are inferred. A plain string key
// still works everywhere a typed one does.
//
// A family whose work goes on in the sandbox can also say how to find that work again (`reattach`): after a reload,
// and when the window that was following it closes. The ledger calls it (operations.ts `startOperationReattach`) and
// files what it follows as runs under the family's keys, so the reader sees the work going wherever they look.

declare const RUN_TYPES: unique symbol;

interface RunTypes<T, F, P> {
    readonly value: T;
    readonly failure: F;
    readonly progress: P;
}

/** One key of a family: the ledger's name for one subject, carrying the types of every run filed under it. */
export interface OperationKey<T = unknown, F extends OperationFailure = NoticeModel, P = string> {
    readonly key: string;
    /** Never present: it only makes a key for one run's types unassignable to a key for another's. */
    readonly [RUN_TYPES]?: (run: RunTypes<T, F, P>) => RunTypes<T, F, P>;
}

/** A ledger key as callers hold it: typed by its family, or a plain string from before families. */
export type AnyOperationKey<T = unknown, F extends OperationFailure = NoticeModel, P = string> = string | OperationKey<T, F, P>;

/** What a family's `reattach` is handed: which sandbox to look in, and how to file the work it finds going there. */
export interface ReattachContext<T, F extends OperationFailure, P, A extends readonly unknown[]> {
    /** The sandbox to ask. Aim every call there (`sandboxScopeOf`): the one on screen can change while the look is out. */
    readonly sandboxId: string;
    /** Aborted when the look is called off (the sandbox left the screen). Runs already filed keep going. */
    readonly signal: AbortSignal;
    /**
     * Files the work found under the family's key for `args`, as a run whose task follows it to its end. Where a run under
     * that key already goes, in this window or another, the work is not followed twice: the run going answers for it.
     * Files and returns at once; the run ends by itself.
     */
    readonly follow: (args: A, options: RunOptions<T, F, P>) => void;
}

export interface OperationFamilyOptions<T, F extends OperationFailure, P, A extends readonly unknown[]> {
    /**
     * Asks the sandbox which of this family's work is still going, and follows each piece (`follow`). Called once per
     * sandbox the reader is on (after a reload too), and again in the window that takes over a closed window's runs.
     */
    readonly reattach?: (found: ReattachContext<T, F, P, A>) => Promise<void>;
}

/** A family of keys: one subject's key for each set of parameters. */
export type OperationFamily<T, F extends OperationFailure, P, A extends readonly unknown[]> = (...args: A) => OperationKey<T, F, P>;

/** A family's `reattach` with its types erased, as the ledger calls it. */
export interface ReattachLook {
    readonly sandboxId: string;
    readonly signal: AbortSignal;
    readonly follow: <T, F extends OperationFailure, P>(key: OperationKey<T, F, P>, options: RunOptions<T, F, P>) => void;
}

// Every family that declared how to find its work again, in declaration order. Families are declared at module scope,
// once per window, and never retire.
const looks: ((look: ReattachLook) => Promise<void>)[] = [];

/** Declares a family of keys whose runs hold a `T`, fail with an `F` and report a `P`. See the top of this file. */
export const operationKey =
    <T, F extends OperationFailure = NoticeModel, P = string>() =>
    <A extends readonly unknown[]>(path: (...args: A) => string, declared: OperationFamilyOptions<T, F, P, A> = {}): OperationFamily<T, F, P, A> => {
        const family = (...args: A): OperationKey<T, F, P> => ({ key: path(...args) });
        const { reattach } = declared;
        if (reattach !== undefined) {
            looks.push((look) => reattach({ sandboxId: look.sandboxId, signal: look.signal, follow: (args, options) => look.follow(family(...args), options) }));
        }
        return family;
    };

/** The families' looks for their work, for the ledger to call. */
export const reattachLooks = (): readonly ((look: ReattachLook) => Promise<void>)[] => looks;

const isTyped = <T, F extends OperationFailure, P>(key: AnyOperationKey<T, F, P>): key is OperationKey<T, F, P> => typeof key !== `string`;

/** The string a key files under, typed or not. */
export const keyText = <T, F extends OperationFailure, P>(key: AnyOperationKey<T, F, P>): string => (isTyped(key) ? key.key : key);
