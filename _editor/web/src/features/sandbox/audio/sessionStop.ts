import { errorMessage } from "@intentic/base/errors";
import type { NoticeModel } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import { computed, type ComputedRef } from "vue";
import { useAudioApi } from "../../../models/sandbox/audio/audioApi";
import { useOperations } from "../../../workbench/operations/operations";

// A LISTENING OR WATCHING SESSION'S STOP, as every surface that offers it presses it: one ledger run per session under
// `<scope>/<id>` (`audio/stop/<id>`, `camera/stop/<id>`). The panel on the sandbox page, the computer's page and the
// session's own page each offer Stop; with two of them open, a press in one holds the other's button too, a second
// press anywhere is refused, and the daemon's refusal is said wherever a surface still reads it. The session leaving
// the list is the watch's to show (listeningWatch.ts, watchingWatch.ts), not this press's. The camera's Stop is
// camera/watchingStop.ts.

export interface SessionStop {
    /** The sessions whose stop is out, from any surface. */
    readonly stopping: ComputedRef<ReadonlySet<string>>;
    /** The daemon's refusal of the newest stop, in its own words, until another is pressed. */
    readonly failure: ComputedRef<string | undefined>;
    readonly stop: (id: string) => void;
}

/** The stops under `scope`, each one `call` for its session, said as `what` on the hub row while it runs. */
export const useSessionStops = <T>(scope: string, call: (id: string) => Promise<T>, what: () => string): SessionStop => {
    const runs = useOperations<T>(scope);
    const idOf = (key: string): string => key.slice(scope.length + 1);
    const stopping = computed<ReadonlySet<string>>(() => new Set(runs.all.value.filter((run) => run.state === `running`).map((run) => idOf(run.key))));
    const failure = computed(() => {
        const newest = runs.all.value.at(-1);
        return newest?.state === `failed` ? newest.failure?.title : undefined;
    });
    const stop = (id: string): void => {
        void runs.run(id, {
            what: what(),
            // The session leaving the list says it went; only a refusal is worth a receipt.
            quietWhen: () => true,
            failed: (error): NoticeModel => ({ tone: `danger`, title: errorMessage(error) }),
            task: () => call(id),
        });
    };
    return { stopping, failure, stop };
};

// A listening session's Stop, for anyone who sees the sandbox: one ledger run per session (`audio/stop/<id>`), and the
// daemon's refusal in its own words.
export const useSessionStop = (): SessionStop => {
    const api = useAudioApi();
    return useSessionStops(`audio/stop`, (id) => api.stop(id), () => t(`sandbox.listening.stopping`));
};
