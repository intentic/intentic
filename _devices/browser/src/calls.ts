import { oneLine } from "@intentic/base/one-line";

// WHAT OF AN AGENT'S CALL A PERSON IS SHOWN AFTERWARDS, in the list of what agents did in their browser: the one thing in
// its arguments worth reading back, and never what was typed, a script's source, a ticket or an address's query. Each
// browser words its own sentence around it: the extension in its popup (_devices/webext, background/activity.ts), Intentic
// Browser in its Agents card, in the person's language.

type Args = Readonly<Record<string, unknown>>;

export const textOf = (value: unknown): string => (typeof value === "string" ? value : "");

/** An address as a person would say it: host and path, no scheme, no query. */
export const placeOf = (url: string): string => {
    try {
        const parsed = new URL(url.includes("://") ? url : `https://${url}`);
        return oneLine(`${parsed.host}${parsed.pathname === "/" ? "" : parsed.pathname}`, 60);
        // allow(silent-catch): what does not parse is shown as it was given
    } catch {
        return oneLine(url, 60);
    }
};

/** Whether an address is the page's own (blob:, data:), and means nothing read out. */
export const madeByPage = (url: string): boolean => /^(?:blob|data):/iu.test(url);

/** The last part of a sandbox path: the file's name, which is what the person is asked about too. */
export const fileNameOf = (path: unknown): string => oneLine(textOf(path).split("/").pop() ?? "", 60);

/** A script's @name, read as the header is (user-scripts/header.ts), and nothing more of the source. */
export const scriptNameOf = (source: unknown): string => oneLine(/^[ \t]*\/\/[ \t]*@name[ \t]+(\S.*)$/m.exec(textOf(source))?.[1] ?? "", 60);

const listOf = (values: unknown): string => oneLine(Array.isArray(values) ? values.map(String).join(", ") : "", 40);

const DETAILS: Readonly<Record<string, (args: Args) => string>> = {
    open: ({ url }) => placeOf(textOf(url)),
    select_option: ({ values }) => listOf(values),
    key: ({ key }) => oneLine(textOf(key), 40),
    wait_for: ({ text, textGone }) => oneLine(textOf(text) || textOf(textGone), 40),
    ask_access: ({ origin }) => placeOf(textOf(origin)),
    connect_site: ({ account }) => oneLine(textOf(account), 60),
    lend_site: ({ account }) => oneLine(textOf(account), 60),
    save_media: ({ url }) => (madeByPage(textOf(url)) ? "" : placeOf(textOf(url))),
    upload_file: ({ path }) => fileNameOf(path),
    script_install: ({ source }) => scriptNameOf(source),
    script_update: ({ source }) => scriptNameOf(source),
    chatgpt_send: ({ prompt }) => oneLine(textOf(prompt), 60),
};

/** That one thing for a call of `tool`, or "" where there is none to show. */
export const detailOf = (tool: string, args: Args): string => DETAILS[tool]?.(args) ?? "";
