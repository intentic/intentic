import type { Alert } from "@intentic/sandbox-contract/schemas/alerts";
import { ALERT_NEWS_MS, alertClock, alertNews, frontAlert } from "./alertDesk";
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
});

describe(`its clock`, () => {
    it(`counts whole seconds down to nothing, and turns late in its last fifth`, () => {
        expect(alertClock(alert(), 0)).toEqual({ text: `15:00`, leftMs: 15 * MINUTE, part: 1, late: false, over: false });
        expect(alertClock(alert(), 12 * MINUTE + 57_000)).toMatchObject({ text: `2:03`, late: true, over: false });
        expect(alertClock(alert(), 20 * MINUTE)).toEqual({ text: `0:00`, leftMs: 0, part: 0, late: true, over: true });
    });
});

describe(`what is news`, () => {
    it(`is an alert just raised, but not one already standing for a while when the page opened`, () => {
        expect(alertNews(undefined, [alert()], 1_000).raised.map(({ id }) => id)).toEqual([`one`]);
        expect(alertNews(undefined, [alert()], ALERT_NEWS_MS).raised).toEqual([]);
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
