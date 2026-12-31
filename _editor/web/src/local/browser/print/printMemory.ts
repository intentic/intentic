import { parseJsonWith } from "@intentic/base/json";
import { z } from "zod";
import { storedValue, storeJson } from "../../../app/storage/browserStorage";

/* HOW THE PERSON PRINTED LAST ON EACH PRINTER, on this computer: its colour, its sides and its paper are as they left them. */

const KEY = `intentic.printing`;

const PrintsSchema = z.object({ color: z.boolean().optional(), both: z.boolean().optional(), paper: z.string().optional() });
export type PrintsKept = z.infer<typeof PrintsSchema>;
const MemorySchema = z.record(z.string(), PrintsSchema);

const read = (): Readonly<Record<string, PrintsKept>> => {
    const raw = storedValue(KEY);
    return raw === undefined ? {} : (parseJsonWith(raw, MemorySchema) ?? {});
};

export const usePrintMemory = () => {
    const kept = read();
    return {
        of: (printer: string): PrintsKept => kept[printer] ?? {},
        keep: (printer: string, how: PrintsKept): void => void storeJson(KEY, { ...read(), [printer]: how }),
    };
};
