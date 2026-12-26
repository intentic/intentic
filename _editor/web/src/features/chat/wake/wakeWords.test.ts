import de from "../../../app/i18n/locales/de.json";
import en from "../../../app/i18n/locales/en.json";
import es from "../../../app/i18n/locales/es.json";
import fr from "../../../app/i18n/locales/fr.json";
import pl from "../../../app/i18n/locales/pl.json";
import { cardWord } from "../../../models/voice/wakeWord";

// The card teaches what may be said to it by its own buttons and one quoted phrase, so in every language those are words it
// answers to: a label reworded into one the card does not know would teach a reader to say something that joins the request.
const quoted = (line: string): string => /[“„«]\s*(?:\{word\},\s*)?([^”“»]+?)\s*[”“»]/u.exec(line)?.[1] ?? ``;

test.each(Object.entries({ de, en, es, fr, pl }))(`in %s every label and quoted phrase is one the card answers to`, (_, catalog) => {
    const { send, cancel, toNew, line } = catalog.chat.wake;
    expect({
        send: cardWord(send),
        cancel: cardWord(cancel),
        toNew: cardWord(toNew),
        more: cardWord(quoted(line.more)),
        byName: cardWord(quoted(line.byName)),
    }).toEqual({ send: `send`, cancel: `cancel`, toNew: `instead`, more: `send`, byName: `send` });
});
