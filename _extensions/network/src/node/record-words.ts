import type { NetworkRecord } from "@intentic/network-protocol";
import { z } from "zod";

/* WHAT index/search FINDS OF A RECORD: the words a node files for it (node-store.ts keeps them beside the record's edges). */

export interface Words {
    readonly text: string;
    readonly type: string;
    readonly lang?: string | undefined;
}

// The words a record carries, for index/search: every text field the profiles name, and its keywords.
// A record of a type without a profile may hold anything in these fields: only strings are words.
const Text = z.string();
const Keywords = z.array(z.unknown());
export const wordsOf = (record: NetworkRecord): Words | undefined => {
    const fields = [`headline`, `name`, `alternateName`, `abstract`, `text`, `articleBody`, `description`].map((field) => record[field]);
    const keywords = Keywords.safeParse(record[`keywords`]).data ?? [];
    const text = [...fields, ...keywords].flatMap((value) => Text.safeParse(value).data ?? []).filter((value) => value.trim() !== ``).join(`\n`);
    return text === `` ? undefined : { text, type: record[`@type`], lang: Text.safeParse(record[`inLanguage`]).data };
};
