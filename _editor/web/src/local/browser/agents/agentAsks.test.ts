import { t } from "@intentic/ui/i18n";
import type { LocalBrowserAsk, LocalBrowserDeed } from "../../../app/environments/localHost";
import { answersOf, askWords } from "./agentAsks";

const from = { id: 1, name: `Mine`, host: `sandbox-1.sbx.test` } as const;
const deed = (parts: LocalBrowserDeed): LocalBrowserAsk => ({
    ...from,
    kind: `deed`,
    site: `https://shop.test`,
    about: `https://shop.test/cart`,
    deed: parts,
});
const script = { name: `Sizes`, version: `1`, description: ``, sites: [`https://a.test`, `http://b.test:8080`] };

// The reader gives a yes to these words, and a page or an agent wrote what is quoted in them: nothing left out, and
// nothing so long it hides the answers.
it.each<[string, LocalBrowserAsk, object]>([
    [
        `a site`,
        { ...from, kind: `site`, site: `https://github.com`, why: `To read\n the log.` },
        { question: `Mine asks to use github.com`, said: `To read the log.` },
    ],
    [`a press`, deed({ kind: `click`, what: `Pay €20` }), { question: `Mine asks to click “Pay €20”`, said: `shop.test/cart` }],
    [
        `typing that sends`,
        deed({ kind: `type`, what: `Amount`, text: `20`, submit: true }),
        { question: `Mine asks to type “20” into “Amount” and press Enter` },
    ],
    [`a long name`, deed({ kind: `click`, what: `x`.repeat(400) }), { question: `Mine asks to click “${`x`.repeat(119)}…”` }],
    [`what this page has no words for`, deed({ kind: `drag` }), { question: `Mine asks to go on` }],
    [
        `scripts for a while`,
        deed({ kind: `try`, text: `15` }),
        { question: `Mine asks to try scripts here for 15 minutes`, means: expect.any(String) },
    ],
    [
        `every site a script changes`,
        { ...from, kind: `script`, script, update: false },
        { means: expect.stringContaining(`a.test, http://b.test:8080`) },
    ],
])(`says %s`, (_what, ask, words) => {
    expect(askWords(ask, t)).toMatchObject(words);
});

it(`offers reading apart from acting for a site alone, and No first`, () => {
    const answers = (ask: LocalBrowserAsk): readonly string[] => answersOf(ask, t).map(({ answer }) => answer);
    expect(answers({ ...from, kind: `site`, site: `https://a.test`, why: `` })).toEqual([`no`, `read`, `act`]);
    expect(answers(deed({ kind: `secret` }))).toEqual([`no`, `yes`]);
});
