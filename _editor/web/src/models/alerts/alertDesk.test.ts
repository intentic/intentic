import type { Alert } from "@intentic/sandbox-contract/schemas/alerts";
import { alertNews, frontAlert, missedAlerts } from "./alertDesk";
import { alertEdited, alertFolded, alertTouched, alertWords, foldAlert, goToAlert, keepAlertDrafts, pickAlertChoice, writeAlertWords } from "./alertDrafts";

const MINUTE = 60_000;
const alert = (over: Partial<Alert> = {}): Alert => ({
    id: `one`,
    title: `theo posted on X`,
    action: `Reply`,
    otherwise: `Nothing is sent`,
    choices: [
        { id: `a`, text: `first` },
        { id: `b`, text: `second` },
    ],
    state: `open`,
    raisedAt: 0,
    expiresAt: 15 * MINUTE,
    ...over,
});
const SENT = { text: `first`, at: 1 };
const FAILED = alert({ id: `failed`, state: `answered`, answer: SENT, outcome: { ok: false, words: `X did not take it`, at: 2 } });

describe(`the alert in front`, () => {
    it(`is what still waits on a hand, then what is being sent, then what failed until it is put away`, () => {
        const sending = alert({ id: `sending`, state: `answered`, answer: SENT });
        const none: ReadonlySet<string> = new Set();
        expect(frontAlert([FAILED, sending, alert()], none)?.id).toBe(`one`);
        expect(frontAlert([FAILED, sending], none)?.id).toBe(`sending`);
        expect(frontAlert([FAILED], none)?.id).toBe(`failed`);
        expect(frontAlert([FAILED, alert({ state: `skipped` })], new Set([`failed`]))).toBeUndefined();
    });

    it(`is none for those that ran out unseen, which stand together until they are put away`, () => {
        const ran = [alert({ id: `later`, state: `lapsed`, missed: true }), alert({ id: `earlier`, state: `lapsed`, missed: true })];
        const all = [...ran, alert({ id: `seen`, state: `lapsed` })];
        expect(frontAlert(all, new Set())).toBeUndefined();
        expect(missedAlerts(all, new Set())).toEqual(ran);
        expect(missedAlerts(all, new Set([`later`])).map(({ id }) => id)).toEqual([`earlier`]);
    });
});

describe(`what is news`, () => {
    it(`is an alert just raised, but not one already standing for a while when the page opened`, () => {
        expect(alertNews(undefined, [alert()], 1_000).raised.map(({ id }) => id)).toEqual([`one`]);
        expect(alertNews(undefined, [alert()], MINUTE).raised).toEqual([]);
        expect(alertNews([alert()], [alert()], 1_000).raised).toEqual([]);
    });

    it(`is an ending and an outcome this page saw come`, () => {
        const lapsed = alert({ state: `lapsed` });
        const posted = alert({ state: `lapsed`, outcome: { ok: true, words: `Reply posted`, at: 3 } });
        expect(alertNews([alert()], [lapsed], 1_000).ended).toEqual([lapsed]);
        expect(alertNews([lapsed], [posted], 1_000)).toEqual({ raised: [], ended: [], settled: [posted] });
        expect(alertNews(undefined, [posted], 1_000).settled).toEqual([]);
    });
});

describe(`what was typed`, () => {
    afterEach(() => keepAlertDrafts(new Set()));

    it(`stays with its choice while another is looked at, and with the card while it is folded`, () => {
        const one = alert();
        expect(alertWords(one)).toBe(`first`);
        expect(alertTouched(one)).toBe(false);
        writeAlertWords(one, `first, mine`);
        pickAlertChoice(one, `b`);
        expect([alertWords(one), alertWords(one, `a`)]).toEqual([`second`, `first, mine`]);
        expect(alertEdited(one)).toBe(false);
        pickAlertChoice(one, `a`);
        foldAlert(one, true);
        goToAlert(one);
        expect([alertFolded(one), alertWords(one), alertEdited(one), alertTouched(one)]).toEqual([false, `first, mine`, true, true]);
    });

    it(`goes with the alert`, () => {
        writeAlertWords(alert(), `mine`);
        keepAlertDrafts(new Set([`another`]));
        expect(alertWords(alert())).toBe(`first`);
    });
});
