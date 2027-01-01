/** A pure-JS hot path measured in instructions: `setup` is counted in both runs and cancels, `work` is what is judged. */
export interface Scenario {
    /** One line naming the production path this stands for and the input it is fed. */
    readonly what: string;
    /** Root-relative production units (`package/src/file.ts#unit`) whose measured work this scenario stands for. */
    readonly covers: readonly string[];
    /** Imports and builds the input; the returned function is the measured work, and its result is kept alive. */
    readonly setup: () => Promise<Work> | Work;
}

/** Throws when its result is wrong. The JSON-serializable result is also compared across revisions by `--base`. */
export type Work = () => unknown;
