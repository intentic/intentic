import { langFor } from "@intentic/code-read";
import { LANGS, type ShikiLang } from "@intentic/code-read/langs";

const isShipped = (named: string): named is ShikiLang => Object.hasOwn(LANGS, named);

/** The grammar for what a site calls a block of code's language: its own name (`javascript`), or its files' (`js`). */
export const shikiLangOf = (named: string | undefined): ShikiLang | undefined =>
    named === undefined ? undefined : isShipped(named) ? named : langFor(named, named);
