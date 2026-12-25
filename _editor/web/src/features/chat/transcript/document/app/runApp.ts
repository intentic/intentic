import { within } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import { parseJsonOr } from "@intentic/base/json";
import {
    type AppAsk,
    type AppEvent,
    type AppNeed,
    type AppScreen,
    AppScreenSchema,
    coveredBy,
    needKey,
} from "@intentic/sandbox-contract/text/document-app";
import { documentFaults } from "@intentic/sandbox-contract/text/typed-document";
import { createWorkerCall, type WorkerCall } from "@intentic/ui/worker-call";
import { z } from "zod";
import type { ModuleCall } from "./moduleRun";

// ONE APP, RUNNING: what its reader does goes to its module one event at a time, the screen it answers with is drawn, and
// what it asks for is done where its reader allowed that thing, and answered as an event of its own.

/** Long enough for any screen; a module past it is not coming back. */
const ANSWER_WITHIN_MS = 5_000;
/** The first call waits for the worker's own code too, over whatever line its reader is on. */
const START_WITHIN_MS = 60_000;
/** What an app may ask for on one press or entry, so one that asks again at each answer stops by itself. */
const ASKS_PER_PRESS = 64;

type Happened<Event = AppEvent> = Event extends AppEvent ? Omit<Event, "now"> : never;
export type ControlValue = Extract<AppEvent, { readonly event: "change" }>["value"];
/** How an ask came out: what was read, or why nothing was done. */
export type Done = { readonly text: string } | { readonly why: Extract<AppEvent, { readonly event: "refused" }>["why"] };

export type AppEngine = WorkerCall<ModuleCall, string>;
export const appEngine = (): AppEngine =>
    createWorkerCall<ModuleCall, string>(
        async () => new Worker(new URL(`./appWorker.ts`, import.meta.url), { type: `module`, name: `document-app` }),
        // Never on the page in the worker's place: a module that does not come back would take the whole app with it.
        () => {
            throw new Error(`Its worker ended.`);
        },
        { final: () => true },
    );

export interface AppRun {
    readonly press: (id: string) => void;
    readonly change: (id: string, value: ControlValue) => void;
    readonly stop: () => void;
}

interface AppHost {
    /** As it is filed, in base64. */
    readonly module: string;
    readonly allowed: readonly AppNeed[];
    /** What it kept the last time (`AppScreen.keep`). */
    readonly kept: string | undefined;
    readonly engine: AppEngine;
    readonly does: (ask: AppAsk, signal: AbortSignal) => Promise<Done>;
    /** Draws a screen; `isLast` where nothing its reader did is still waiting to be answered. */
    readonly draws: (screen: AppScreen, isLast: boolean) => void;
    /** It stopped, and will not go on: why, in words its writer can act on. */
    readonly fails: (why: string) => void;
}

const screenOf = (said: string): AppScreen => {
    const read = AppScreenSchema.safeParse(parseJsonOr(said, undefined));
    if (!read.success) {
        throw new Error(`Its answer is not a screen: ${z.prettifyError(read.error)}`);
    }
    const faults = documentFaults(read.data);
    if (faults.length > 0) {
        throw new Error(faults.join(` `));
    }
    return read.data;
};

export const runApp = ({ module, allowed, kept, engine, does, draws, fails }: AppHost): AppRun => {
    const waiting: Happened[] = [{ event: `start`, allowed, kept: kept ?? null }];
    const leaving = new AbortController();
    /** The last thing asked of each file and site: two asks of one are done in the order they were made. */
    const doing = new Map<string, Promise<Done>>();
    let asksLeft = ASKS_PER_PRESS;
    let isStarted = false;
    let isWorking = false;

    const stop = (): void => {
        leaving.abort();
        engine.close();
    };
    const isOver = (): boolean => leaving.signal.aborted;

    const told = async (call: ModuleCall): Promise<string> => {
        const ms = `module` in call ? START_WITHIN_MS : ANSWER_WITHIN_MS;
        const said = await within(engine(call), ms, undefined);
        if (said === undefined) {
            throw new Error(`It took more than ${ms / 1000} seconds to answer.`);
        }
        return said;
    };

    const answer = async (ask: AppAsk): Promise<void> => {
        const need = coveredBy(ask, allowed);
        let done: Done = { why: `not-allowed` };
        if (need !== undefined) {
            const key = needKey(need);
            const before = doing.get(key);
            const next = (async () => {
                await before;
                return does(ask, leaving.signal);
            })();
            doing.set(key, next);
            done = await next;
        }
        happened(`text` in done ? { event: `answer`, id: ask.id, text: done.text } : { event: `refused`, id: ask.id, why: done.why });
    };

    const work = async (): Promise<void> => {
        if (isWorking) {
            return;
        }
        isWorking = true;
        try {
            if (!isStarted) {
                await told({ module });
                isStarted = true;
            }
            for (let next = waiting.shift(); next !== undefined; next = waiting.shift()) {
                const said = await told({ event: JSON.stringify({ now: Date.now(), ...next }) });
                if (isOver()) {
                    return;
                }
                const screen = screenOf(said);
                const asks = screen.asks ?? [];
                asksLeft -= asks.length;
                if (asksLeft < 0) {
                    throw new Error(`It asked for more than ${ASKS_PER_PRESS} things on one press.`);
                }
                draws(screen, waiting.length === 0);
                for (const ask of asks) {
                    void answer(ask);
                }
            }
        } catch (error) {
            if (!isOver()) {
                stop();
                fails(errorMessage(error));
            }
        } finally {
            isWorking = false;
        }
    };

    const happened = (event: Happened): void => {
        if (isOver()) {
            return;
        }
        // An entry typed on before the last was answered: only where it stands now is worth an answer.
        const last = waiting.at(-1);
        if (event.event === `change` && last?.event === `change` && last.id === event.id) {
            waiting.pop();
        }
        waiting.push(event);
        void work();
    };
    const pressed = (event: Happened): void => {
        asksLeft = ASKS_PER_PRESS;
        happened(event);
    };

    void work();
    return {
        press: (id) => pressed({ event: `press`, id }),
        change: (id, value) => pressed({ event: `change`, id, value }),
        stop,
    };
};
