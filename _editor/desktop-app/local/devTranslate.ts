import type { InvokeArgs } from "@tauri-apps/api/core";
import type { LocalBrowserTranslate, LocalBrowserTranslation } from "@intentic/web/local-host";

/* A PAGE PUT INTO THE READER'S LANGUAGE, STOOD IN FOR ON A DEV SERVER (src-tauri/src/browser/translate.rs): with `?translate`
   every site is in German, which has to be fetched first; `?translate=here` has it here, with something said of other languages;
   `?translate=fails` never gets it, and `?translate=long` stops half way. Nothing is translated: both pages are written here. */

const asked = new URLSearchParams(location.search).get(`translate`);
const isHere = asked === `here` || asked === `long`;
const SIZES: Readonly<Record<string, number>> = { de: 26_700_000, pl: 25_100_000, fr: 27_300_000, uk: 24_800_000 };

let from: string | null = `de`;
let to = `en`;
let choices: LocalBrowserTranslation[`choices`] = isHere ? { fr: `never`, uk: `always` } : {};
let kept = isHere ? 71_400_000 : 0;
let had: readonly string[] = isHere ? [`de`, `uk`, `en`] : [`en`];
let on = new Set<number>();
let came: number | null = null;
let failed: NonNullable<LocalBrowserTranslation[`page`]>[`failed`] = null;

const missing = (): number => [from ?? `en`, to].reduce((sum, one) => sum + (had.includes(one) ? 0 : (SIZES[one] ?? 25_000_000)), 0);

/** What the bar says of tab `id`, whether it shows a site or not. */
export const translationOf = (id: number | null, isSite: boolean): LocalBrowserTranslation | undefined => {
    if (asked === null) {
        return undefined;
    }
    const isOn = id !== null && on.has(id);
    const can = from !== null && from !== to;
    const page = {
        from,
        read: from === `en`,
        on: isOn,
        offered: can && !isOn && choices[from ?? ``] !== `never`,
        can,
        fetch: missing(),
        came: isOn ? came : null,
        failed,
    };
    return { page: isSite ? page : null, to, choices, kept };
};

/** Fetches what is missing in two seconds. */
const fetchFor = (id: number, tell: () => void): void => {
    const size = missing();
    came = 0;
    const steps = setInterval(() => {
        came = Math.min(size, (came ?? 0) + size / 20);
        const isOver = came >= size || !on.has(id) || (asked === `fails` && came > size / 3);
        if (isOver) {
            clearInterval(steps);
            if (came >= size) {
                had = [...had, from ?? ``, to];
                kept += size * 1.4;
            } else {
                failed = on.has(id) ? `network` : null;
                on = new Set();
            }
            came = null;
        }
        tell();
    }, 100);
};

const does = (act: LocalBrowserTranslate, front: number | null, tell: () => void): void => {
    failed = null;
    switch (act.does) {
        case `on`:
            on = new Set([...on, act.id]);
            failed = asked === `long` ? `long` : null;
            if (missing() > 0) {
                fetchFor(act.id, tell);
            }
            break;
        case `off`:
            on = new Set([...on].filter((id) => id !== act.id));
            break;
        case `from`:
            from = act.language;
            break;
        case `to`:
            to = act.language;
            break;
        case `choose`: {
            const { [act.language]: _, ...others } = choices;
            choices = act.choice === `offer` ? others : { ...others, [act.language]: act.choice };
            if (act.choice === `always` && front !== null && act.language === from && !on.has(front)) {
                does({ does: `on`, id: front }, front, tell);
            }
            break;
        }
        case `forget`:
            [had, kept, on] = [[`en`], 0, new Set()];
            choices = Object.fromEntries(Object.entries(choices).filter(([, choice]) => choice === `never`));
            break;
    }
    tell();
};

export const translateVerbs = (args: InvokeArgs | undefined, front: number | null, tell: () => void): Readonly<Record<string, () => unknown>> => ({
    browser_translation: () => ({
        from: [`be`, `cs`, `de`, `en`, `es`, `fr`, `it`, `ja`, `nb`, `nl`, `pl`, `pt`, `uk`, `zh-Hans`, `zh-Hant`],
        to: [`cs`, `de`, `en`, `es`, `fr`, `it`, `ja`, `nb`, `nl`, `pl`, `pt`, `uk`, `zh-Hant`],
    }),
    // SAFETY: the dev server's own call, made by src/browser/browserHost.ts with exactly this field.
    browser_translate: () => does((args as { readonly act: LocalBrowserTranslate }).act, front, tell),
    browser_translated: () => undefined,
});

const GERMAN = [
    `Die Stadt baut das alte Kraftwerk um`,
    `Der Stadtrat will das stillgelegte Kraftwerk am Fluss in ein Museum verwandeln. Im Frühjahr soll es öffnen.`,
    `Seit dreißig Jahren stehen die Turbinen still. Wer heute durch die Halle geht, hört nur noch Tauben und den Regen auf dem Glasdach.`,
    `„Wir reißen nichts ab, was noch steht“, sagt die Architektin. Neu sind nur die Treppen, der Aufzug und das Licht.`,
];
const ENGLISH = [
    `The city is rebuilding the old power station`,
    `The city council wants to turn the disused power station on the river into a museum. It is due to open in the spring.`,
    `The turbines have been standing still for thirty years. Anyone who walks through the hall today hears only pigeons and the rain on the glass roof.`,
    `“We are not tearing down anything that is still standing,” says the architect. Only the stairs, the lift and the light are new.`,
];

/** The page of tab `id`, while sites are in German. */
export const translatedHtml = (id: number): string | undefined => {
    if (asked === null) {
        return undefined;
    }
    const isOn = on.has(id) && came === null;
    const [title, ...paragraphs] = isOn ? ENGLISH : GERMAN;
    const rest = asked === `long` ? GERMAN.slice(1) : paragraphs;
    return `<!doctype html><html lang="${isOn ? to : `de`}"><body style="margin:0;font:17px/1.6 Georgia,serif;background:#fffdf8;color:#222"><article style="max-width:640px;margin:0 auto;padding:56px 24px"><h1 style="font-size:34px;line-height:1.2">${title}</h1>${[...paragraphs, ...rest, ...rest].map((words) => `<p>${words}</p>`).join(``)}</article></body></html>`;
};
