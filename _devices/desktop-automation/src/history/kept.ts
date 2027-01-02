import { z } from "zod";
import { Helper, HelperAnswerSchema, pictureIn } from "../linux/helper.js";
import type { Pixels } from "../png.js";
import type { Rect } from "../types.js";

/* WHAT `ic os past keep` KNOWS of the last five minutes of the screen (Intentic OS, where the owner turned it on). It keeps
   the pictures in its own memory and hands over those it is asked for; this side keeps none. Times come as how long ago. */

const SPEAKS = 1;

const MomentSchema = z.object({
    number: z.number(),
    // Milliseconds.
    ago: z.number(),
    screen: z.number(),
    // What changed, in the screen's pixels, and how much of the screen that is, of 1000.
    part: z.tuple([z.number(), z.number(), z.number(), z.number()]),
    share: z.number(),
    app: z.string(),
    title: z.string(),
    // After how long the screen looked there as it had before.
    lasted: z.number().optional(),
});
export type Moment = z.infer<typeof MomentSchema>;

const PastSchema = z.object({
    since: z.number(),
    size: z.number(),
    screens: z.array(z.object({ called: z.string(), x: z.number(), y: z.number(), width: z.number(), height: z.number() })),
    moments: z.array(MomentSchema),
    gaps: z.array(z.object({ screen: z.string(), why: z.string(), from: z.number(), end: z.number().optional() })),
});
/** What is kept, oldest first. */
export type Past = z.infer<typeof PastSchema>;

const AnswerSchema = HelperAnswerSchema.extend(PastSchema.partial().shape);

/** What a screen's last minutes are read through. */
export interface KeptScreen {
    readonly past: () => Promise<Past>;
    readonly picture: (moment: number, region?: Rect) => Promise<Pixels>;
}

/** The program that keeps them, from its start until `close`. */
export class Keeper implements KeptScreen {
    readonly #helper: Helper<z.infer<typeof AnswerSchema>>;

    constructor(command: readonly string[], env: NodeJS.ProcessEnv = process.env) {
        this.#helper = new Helper({ command, env, speaks: SPEAKS, answers: AnswerSchema, goesLast: true });
    }

    /** Starts it where it does not run: undefined once it does, or why it cannot. */
    async unavailable(): Promise<string | undefined> {
        return await this.#helper.unavailable();
    }

    close(): void {
        this.#helper.close();
    }

    async past(): Promise<Past> {
        return PastSchema.parse((await this.#helper.ask({ do: "moments" })).answer);
    }

    async picture(moment: number, region?: Rect): Promise<Pixels> {
        const part = region === undefined ? {} : { region: [region.x, region.y, region.width, region.height] };
        return pictureIn(await this.#helper.ask({ do: "picture", moment, ...part }));
    }
}
