// Quoters for embedding a value in a string another parser reads, kept here since providers, sandbox and cli all depend
// on this leaf package. Compose outward, one call per parser the value crosses; quoting only one layer turns a
// shell-safe statement into an injection, or the reverse.

// Characters that never need quoting in a POSIX word: flags, names, tags, NAME=value; else, single-quoted.
const PLAIN_WORD = /^[\w@%+=:,./-]+$/;

// One shell word: single quotes have no interior escapes at all, so the only thing to handle is the delimiter itself
// (close, escape, reopen: `'\''`).
export const shellQuote = (word: string): string => (PLAIN_WORD.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`);

// Every character PowerShell's tokenizer reads as a single quote: the ASCII one and the typographic ‘ ’ ‚ ‛. Any of
// them ends a single-quoted string, so doubling only `'` leaves three ways out of the literal.
const POWERSHELL_SINGLE_QUOTES = /['‘’‚‛]/g;

// One PowerShell single-quoted literal: nothing inside is expanded (no `$`, no backtick escapes), and a quote character
// written twice is one literal quote. Always quoted, since a bare word in PowerShell can still be an expression.
export const powershellQuote = (text: string): string => `'${text.replace(POWERSHELL_SINGLE_QUOTES, (quote) => quote + quote)}'`;

// A Postgres string literal: interior quotes doubled, the SQL-standard escape psql honours without depending on
// standard_conforming_strings. Backslashes are not escaped, since under the default setting one is one, not two.
export const sqlLiteral = (value: string): string => `'${value.replaceAll("'", "''")}'`;

// A quoted Postgres identifier (role, database), a different delimiter and doubling than sqlLiteral: a literal is a
// string, an identifier a column reference. Quoted so the call site states its own guarantee.
export const sqlIdentifier = (name: string): string => `"${name.replaceAll(`"`, `""`)}"`;

// Two incompatible .env dialects; pick by the reader, not the file extension:
// - envLine, for the common subset of util.parseEnv and `docker compose --env-file`: both strip single and double
//   delimiters, but Compose also interpolates dollars and has different backslash escapes. Values outside that subset
//   are refused rather than silently changed by one reader.
// - dockerEnvLine, for `docker run --env-file`: takes the line literally, quotes included, so it must not be quoted.
// Using the wrong one silently corrupts the value; it is not an error.

// Thrown when no representation round-trips through both readers; typed so a route can answer it as a refusal about
// the value rather than as a server fault.
export class UnquotableValueError extends Error {
    constructor(readonly key: string) {
        super(
            `${key} can't be stored safely: Docker Compose and Node would read this combination of quotes, dollar signs, and backslashes differently. Change one of those characters in the value.`,
        );
        this.name = "UnquotableValueError";
    }
}

// One `KEY=value` line in the readers' common subset. Single quotes are literal in both, except that Compose reads a
// trailing backslash as escaping the closing quote. Double quotes are the fallback for a single quote, but only without
// a double quote or backslash (the readers' escape rules differ) or a dollar (Compose interpolates it). Backticks are
// data, not a Compose delimiter. Single quotes come first: Compose interpolates `$` inside double quotes.
export const envLine = (key: string, value: string): string => {
    const single = !value.includes("'") && !value.endsWith("\\");
    const double = !/["$\\]/.test(value);
    const delimiter = single ? "'" : double ? '"' : undefined;
    if (delimiter === undefined) {
        throw new UnquotableValueError(key);
    }
    return `${key}=${delimiter}${value}${delimiter}\n`;
};

// One `KEY=value` line for `docker run --env-file`: the value is emitted raw, so quoting it here would store the quotes
// as part of the secret. A newline can't be held (it would start a new variable), so it throws.
export const dockerEnvLine = (key: string, value: string): string => {
    if (value.includes("\n")) {
        throw new Error(
            `cannot write ${key} to a docker --env-file: the value contains a newline, which that file's parser reads as the start of another variable`,
        );
    }
    return `${key}=${value}\n`;
};
