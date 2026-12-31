import type { ExtensionSummary } from "@intentic/sandbox-contract/schemas/extension-updates";
import { opt } from "../opt.js";
import type { Placed } from "../processes/service-processes.js";

// Where the extension host runs one part of an extension and what it did about its faults, as the Extensions list says it.
// Today's host says none of it, and its rows carry none.

type Placement = Pick<NonNullable<ExtensionSummary["backend"]>, "runsIn" | "movedOut" | "switchedOff" | "uncaught">;

interface PlacedPart {
    readonly id?: string;
    readonly runsIn?: "pool" | "thread" | "process";
    readonly movedOut?: Placed | undefined;
    readonly off?: Placed | undefined;
    readonly strays?: { readonly count: number; readonly at: number; readonly message: string };
}

const said = ({ at, why }: Placed) => ({ at: new Date(at).toISOString(), why });

export const placementOf = ({ runsIn, movedOut, off, strays }: PlacedPart): Placement => ({
    ...opt("runsIn", runsIn),
    ...opt("movedOut", movedOut === undefined ? undefined : said(movedOut)),
    ...opt("switchedOff", off === undefined ? undefined : said(off)),
    ...opt("uncaught", strays === undefined ? undefined : { ...strays, at: new Date(strays.at).toISOString() }),
});
