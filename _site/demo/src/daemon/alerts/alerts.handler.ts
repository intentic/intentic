import { type Alert, isOpenAlert } from "@intentic/sandbox-contract/schemas/alerts";
import { refuse } from "@intentic/contract-serve";
import type { Doors } from "../doors";
import { listeners } from "../board/roster";
import { chatAlert, type DemoAlert, launchAlert, priceAlert, richAlert } from "./scripts";

// An alert, raised a moment into the visit when the address asks for one with `?alert=`:
//   now     one reply with a quarter of an hour on it; sending it posts it
//   soon    the same with half a minute, so the clock's end can be looked at
//   two     a second one behind it, about a thing nobody wrote
//   rich    a long post with a picture, quoting another
//   chat    a customer's message rather than a post
//   fails   the reply does not go out, so what the card hands back can be looked at
//   missed  three whose time ran out before the visit, for what a reader who was away finds
// No other visit raises one: an interruption nobody asked for is no way to meet the product.

type Script = `now` | `soon` | `two` | `rich` | `chat` | `fails` | `missed`;
const SCRIPTS: readonly Script[] = [`now`, `soon`, `two`, `rich`, `chat`, `fails`, `missed`];

const asked = new URL(window.location.href).searchParams.get(`alert`);
const script = SCRIPTS.find((candidate) => candidate === asked);

const RAISED_AFTER_MS = 2_500;
const CARRIED_OUT_AFTER_MS = 2_500;
const SECOND = 1_000;

let alerts: readonly Alert[] = [];

const push = (): void => {
    for (const listener of listeners) {
        listener({ kind: `runtimeChanged`, domains: [`alerts`] });
    }
};
const change = (id: string, next: Partial<Alert>): void => {
    alerts = alerts.map((alert) => (alert.id === id ? { ...alert, ...next } : alert));
    push();
};
const raise = (alert: DemoAlert, seconds: number): void => {
    const raisedAt = Date.now();
    alerts = [...alerts, { ...alert, state: `open`, raisedAt, expiresAt: raisedAt + seconds * SECOND }];
    push();
    // A hold moves its end, so each lapse looks again at when that is.
    const lapse = (): void => {
        const standing = alerts.find((candidate) => candidate.id === alert.id);
        if (standing === undefined || !isOpenAlert(standing)) {
            return;
        }
        const left = standing.expiresAt - Date.now();
        if (left > 0) {
            setTimeout(lapse, left);
        } else {
            change(alert.id, { state: `lapsed`, missed: true });
        }
    };
    setTimeout(lapse, seconds * SECOND);
};

const QUARTER_HOUR = 15 * 60;
const ranOut = (alert: DemoAlert, minutesAgo: number, outcome?: Alert[`outcome`]): Alert => {
    const raisedAt = Date.now() - minutesAgo * 60 * SECOND;
    return { ...alert, state: `lapsed`, missed: true, raisedAt, expiresAt: raisedAt + QUARTER_HOUR * SECOND, ...(outcome === undefined ? {} : { outcome }) };
};
if (script === `missed`) {
    const at = Date.now();
    alerts = [
        ranOut(launchAlert(at), 40),
        ranOut(chatAlert(at), 95, { ok: true, words: `The first reply was sent`, at }),
        ranOut(priceAlert(at), 310, { ok: false, words: `The price had moved again`, at }),
    ];
} else if (script !== undefined) {
    setTimeout(() => {
        const at = Date.now() - 70 * SECOND;
        raise((script === `chat` ? chatAlert : script === `rich` ? richAlert : launchAlert)(at), script === `soon` ? 30 : QUARTER_HOUR);
        if (script === `two`) {
            raise(priceAlert(at), 20 * 60);
        }
    }, RAISED_AFTER_MS);
}

export const alertsDoors = {
    list: () => ({
        alerts: [...alerts].sort(
            (left, right) =>
                Number(isOpenAlert(right)) - Number(isOpenAlert(left)) || (isOpenAlert(left) ? left.expiresAt - right.expiresAt : right.raisedAt - left.raisedAt),
        ),
        now: Date.now(),
    }),
    answer: ({ id, answer }) => {
        const alert = alerts.find((candidate) => candidate.id === id);
        if (alert === undefined) {
            return refuse(`This visit raised no alert.`);
        }
        if (answer.kind === `seen`) {
            change(id, { missed: false });
            return { ...alert, missed: false };
        }
        if (!isOpenAlert(alert)) {
            return refuse(`Its time ran out.`, 409);
        }
        if (answer.kind === `hold`) {
            const held = { ...alert, expiresAt: Math.max(alert.expiresAt, Date.now() + 120 * SECOND) };
            change(id, held);
            return held;
        }
        if (answer.kind === `skip`) {
            change(id, { state: `skipped` });
            return { ...alert, state: `skipped` as const };
        }
        const answered = { ...alert, state: `answered` as const, answer: { choice: answer.choice, text: answer.text, at: Date.now() } };
        change(id, answered);
        setTimeout(
            () =>
                change(id, {
                    outcome:
                        script === `fails`
                            ? { ok: false, words: `X did not take the reply`, at: Date.now() }
                            : { ok: true, words: `Reply posted`, url: `https://x.com/`, at: Date.now() },
                }),
            CARRIED_OUT_AFTER_MS,
        );
        return answered;
    },
} satisfies Doors<`alerts`>;
