import type { PhoneSummary } from "@intentic/sandbox-contract/schemas/phone";
import type { PhoneRulesState, PhoneSignalRow } from "@intentic/sandbox-contract/schemas/phone-rules";
import { demoMode, demoTier } from "../../mode";
import { DEMO_USER } from "../../world/account";

// PHONES THAT HOLD RULES, one for each way a phone can stand: holding them under management with a request waiting, asked to be
// managed and not answered, holding them only as far as Android lets an app, switched off, silent, unable to,
// managed over agents that run commands, and connected with none. Served whole by `?mode=full`, where every state is there to be looked at. A reader who carries a
// phone and manages none (`?as=home`, `?as=guest`) has the first of them in any mode; for anybody else no other mode has a
// phone until one is paired.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const start = Date.now();

/** Every phone rests on this: held as told, heard from a few minutes ago, no rule and nothing asked. */
export const blankPhoneRules = (phone: string): PhoneRulesState => ({
    phone,
    config: { managed: false, rules: [], report: { usage: false, apps: false }, agent: { minutesPerDay: 0, tighten: false } },
    organisation: [],
    exceptions: [],
    closures: [],
    asks: [],
    revision: 1,
    givenToday: 0,
    held: { revision: 1, management: `none`, enforcement: `basic`, watching: true },
    supported: true,
    heardAt: Date.now() - 4 * MINUTE,
    manages: true,
});

const YOUTUBE = `com.google.android.youtube`;
const TIKTOK = `com.zhiliaoapp.musically`;
const INSTAGRAM = `com.instagram.android`;
const MAPS = `com.google.android.apps.maps`;
const WHATSAPP = `com.whatsapp`;
const ROBLOX = `com.roblox.client`;

const holding = (carrier: string): PhoneRulesState => ({
    ...blankPhoneRules(`galaxy-s24`),
    manager: `Dana`,
    config: {
        user: carrier,
        managed: true,
        rules: [
            { id: `videos`, kind: `limit`, enabled: true, apps: { only: [YOUTUBE, TIKTOK, INSTAGRAM] }, act: `stop`, minutes: 60 },
            {
                id: `night`,
                kind: `hours`,
                name: `Night`,
                enabled: true,
                apps: { except: [MAPS, WHATSAPP] },
                act: `stop`,
                from: `21:30`,
                to: `07:00`,
                days: [0, 1, 2, 3, 4],
            },
            { id: `feeds`, kind: `streak`, enabled: true, apps: { only: [TIKTOK, INSTAGRAM] }, act: `stop`, minutes: 10, rest: 15 },
            { id: `games`, kind: `block`, enabled: false, apps: { only: [ROBLOX] }, act: `stop` },
        ],
        report: { usage: true, apps: true, notices: { apps: { only: [WHATSAPP] }, phrases: [`send me the code`, `gift card`] } },
        agent: { minutesPerDay: 30, tighten: true },
    },
    exceptions: [{ id: `x1`, rule: `feeds`, from: start - 6 * MINUTE, until: start + 19 * MINUTE, by: `agent`, why: `One more video of the match` }],
    closures: [
        {
            id: `c1`,
            apps: { only: [INSTAGRAM, TIKTOK] },
            from: start + 5 * MINUTE,
            until: start + 65 * MINUTE,
            by: `agent`,
            why: `Two hours of reels since lunch`,
            instead: { label: `Pick the drawing back up`, url: `https://example.com/draw` },
        },
    ],
    asks: [{ id: `a1`, rule: `videos`, minutes: 40, why: `The final runs until ten`, at: start - 12 * MINUTE, by: carrier }],
    revision: 7,
    givenToday: 10,
    held: { revision: 7, management: `accepted`, enforcement: `managed`, watching: true },
});

const everyState = (): PhoneRulesState[] => [
    {
        ...holding(`noa@acme.dev`),
        organisation: [
            {
                id: `org:shop`,
                kind: `block`,
                name: `No installs from the store`,
                enabled: true,
                apps: { only: [`com.android.vending`] },
                act: `stop`,
            },
        ],
    },
    {
        ...blankPhoneRules(`moto-g84`),
        manager: `Dana`,
        config: {
            user: `noa@acme.dev`,
            managed: true,
            rules: [{ id: `chat`, kind: `limit`, enabled: true, apps: { only: [`com.discord`] }, act: `remind`, minutes: 90, days: [1, 2, 3, 4, 5] }],
            report: { usage: false, apps: false },
            agent: { minutesPerDay: 0, tighten: false },
        },
        revision: 2,
        held: { revision: 2, management: `pending`, enforcement: `basic`, watching: true },
    },
    {
        ...blankPhoneRules(`fairphone-5`),
        config: {
            managed: false,
            rules: [
                {
                    id: `feeds`,
                    kind: `streak`,
                    enabled: true,
                    apps: { only: [`com.reddit.frontpage`, `com.twitter.android`] },
                    act: `stop`,
                    minutes: 15,
                    rest: 30,
                },
                { id: `mail`, kind: `hours`, enabled: true, apps: { only: [`com.google.android.gm`] }, act: `report`, from: `22:00`, to: `06:00` },
            ],
            report: { usage: true, apps: false },
            agent: { minutesPerDay: 60, tighten: false },
        },
    },
    {
        ...blankPhoneRules(`redmi-note`),
        manager: `Dana`,
        config: {
            user: `noa@acme.dev`,
            managed: true,
            rules: [{ id: `video`, kind: `block`, enabled: true, apps: { only: [YOUTUBE] }, act: `stop` }],
            report: { usage: false, apps: false },
            agent: { minutesPerDay: 0, tighten: false },
        },
        revision: 4,
        held: { revision: 3, management: `accepted`, enforcement: `managed`, watching: true },
        heardAt: start - 3 * DAY,
    },
    // Let go this morning, while the phone was away.
    {
        ...blankPhoneRules(`pixel-8`),
        config: {
            user: `noa@acme.dev`,
            managed: false,
            rules: [{ id: `shorts`, kind: `limit`, enabled: true, apps: { only: [YOUTUBE] }, act: `stop`, minutes: 45 }],
            report: { usage: true, apps: false },
            agent: { minutesPerDay: 0, tighten: false },
        },
        revision: 6,
        held: { revision: 5, management: `accepted`, enforcement: `managed`, watching: true },
        heardAt: start - 5 * HOUR,
    },
    {
        ...blankPhoneRules(`xperia-10`),
        config: {
            user: `jo@acme.dev`,
            managed: false,
            rules: [{ id: `video`, kind: `limit`, enabled: true, apps: { only: [YOUTUBE] }, act: `stop`, minutes: 45 }],
            report: { usage: false, apps: false },
            agent: { minutesPerDay: 0, tighten: false },
        },
        held: { revision: 1, management: `none`, enforcement: `none`, watching: false },
    },
    {
        // Jo's agents run commands, so this one is said to be exposed (daemon/machine/phoneRules.handler.ts).
        ...blankPhoneRules(`galaxy-a16`),
        manager: `Dana`,
        config: {
            user: `jo@acme.dev`,
            managed: true,
            rules: [{ id: `feeds`, kind: `streak`, enabled: true, apps: { only: [INSTAGRAM] }, act: `stop`, minutes: 10, rest: 20 }],
            report: { usage: false, apps: false },
            agent: { minutesPerDay: 0, tighten: false },
        },
        held: { revision: 1, management: `accepted`, enforcement: `managed`, watching: true },
    },
    { ...blankPhoneRules(`oneplus-12`), supported: false },
    blankPhoneRules(`pixel-9a`),
];

/** The rules each phone starts with, as this reader is answered about them. */
export const phoneRulesAtStart = (): PhoneRulesState[] =>
    demoTier === `guest` ? [{ ...holding(DEMO_USER.email), manages: false }] : demoMode.id === `full` ? everyState() : [];

// Each phone at a place of its own on the board: full, charging, nearly empty; asleep, paused, and one nothing can
// wake.
interface DemoPhone {
    readonly device: string;
    readonly build: `direct` | `play`;
    readonly level: number;
    readonly charging?: true;
    readonly paused?: true;
    readonly wake?: PhoneSummary[`wake`];
}
const DEVICES: Readonly<Record<string, DemoPhone>> = {
    "galaxy-s24": { device: `Samsung Galaxy S24`, build: `direct`, level: 64 },
    "moto-g84": { device: `Motorola moto g84`, build: `direct`, level: 82, charging: true },
    "fairphone-5": { device: `Fairphone 5`, build: `direct`, level: 9 },
    "redmi-note": { device: `Xiaomi Redmi Note 13`, build: `direct`, level: 37, wake: `none` },
    "pixel-8": { device: `Google Pixel 8`, build: `direct`, level: 100, charging: true },
    "xperia-10": { device: `Sony Xperia 10 VI`, build: `direct`, level: 91 },
    "galaxy-a16": { device: `Samsung Galaxy A16`, build: `direct`, level: 48, paused: true },
    "oneplus-12": { device: `OnePlus 12`, build: `play`, level: 23 },
    "pixel-9a": { device: `Google Pixel 9a`, build: `direct`, level: 76 },
};

/** The same phones as the roster lists them, for the Devices board and what a page says of the phone itself. */
export const ruledPhones = (): PhoneSummary[] =>
    phoneRulesAtStart().map(({ phone, heardAt, held }) => ({
        id: phone,
        platform: `android`,
        online: heardAt !== undefined && start - heardAt < HOUR,
        paired: true,
        version: `1.402.0`,
        lastSeen: heardAt ?? start,
        facts: {
            device: DEVICES[phone]?.device ?? phone,
            android: `16`,
            sdk: 36,
            build: DEVICES[phone]?.build ?? `direct`,
            paused: DEVICES[phone]?.paused === true,
            access: { accessibility: held?.watching === true, notifications: true, screenCapture: `accessibility` },
            folders: [],
            apps: [
                { package: YOUTUBE, label: `YouTube`, mode: `read` },
                { package: `com.google.android.gm`, label: `Gmail`, mode: `read` },
                { package: WHATSAPP, label: `WhatsApp`, mode: `act` },
            ],
            battery: { level: DEVICES[phone]?.level ?? 64, charging: DEVICES[phone]?.charging === true },
            wake: { fcm: `fcm-demo-${phone}` },
            ...(held === undefined ? {} : { rules: held }),
        },
        wake: DEVICES[phone]?.wake ?? `ready`,
    }));

const day = (at: number): number => start - at * DAY;

const usage = (video: number, chat: number, social: number, maps: number): PhoneSignalRow[`usage`] => [
    { package: YOUTUBE, label: `YouTube`, minutes: video },
    { package: WHATSAPP, label: `WhatsApp`, minutes: chat },
    { package: TIKTOK, label: `TikTok`, minutes: social },
    { package: INSTAGRAM, label: `Instagram`, minutes: Math.round(social * 0.6) },
    { package: MAPS, label: `Google Maps`, minutes: maps },
];

// Newest first, as the daemon answers them; the older days repeat an ordinary one, so the log runs past one page.
const history = (): Omit<PhoneSignalRow, `key` | `seq`>[] => [
    { at: start - 12 * MINUTE, kind: `time_asked`, rule: `videos`, minutes: 40, text: `The final runs until ten` },
    { at: start - 14 * MINUTE, kind: `rule_met`, rule: `videos`, ruleKind: `limit`, act: `stop`, package: YOUTUBE, label: `YouTube`, minutes: 60 },
    { at: start - 50 * MINUTE, kind: `rule_met`, rule: `feeds`, ruleKind: `streak`, act: `stop`, package: TIKTOK, label: `TikTok`, minutes: 10 },
    {
        at: start - 2 * HOUR,
        kind: `notice_matched`,
        package: WHATSAPP,
        label: `WhatsApp`,
        title: `Unknown number`,
        phrase: `gift card`,
        text: `…buy a gift card and send me the code today…`,
    },
    { at: day(1) + HOUR, kind: `day_usage`, usage: usage(58, 41, 24, 12) },
    { at: day(1), kind: `app_installed`, package: `com.duolingo`, label: `Duolingo` },
    { at: day(1) - 3 * HOUR, kind: `access_restored`, what: `watching` },
    { at: day(1) - 4 * HOUR, kind: `access_lost`, what: `watching` },
    { at: day(2) + HOUR, kind: `day_usage`, usage: usage(72, 35, 40, 0) },
    { at: day(2), kind: `app_removed`, package: ROBLOX, label: `Roblox` },
    ...Array.from({ length: 56 }, (_unused, index): Omit<PhoneSignalRow, `key` | `seq`> => {
        const at = day(3 + Math.floor(index / 4)) - (index % 4) * 2 * HOUR;
        return index % 4 === 0
            ? { at: at + HOUR, kind: `day_usage`, usage: usage(40 + (index % 20), 30, 20 + (index % 9), 5) }
            : {
                  at,
                  kind: `rule_met`,
                  rule: `feeds`,
                  ruleKind: `streak`,
                  act: `stop`,
                  package: index % 2 === 0 ? INSTAGRAM : TIKTOK,
                  label: index % 2 === 0 ? `Instagram` : `TikTok`,
              };
    }),
    { at: day(18), kind: `management`, what: `accepted` },
];

/** What a phone reported, newest first; the ones with nothing to tell keep an empty log. */
export const phoneSignals = (phone: string): PhoneSignalRow[] => {
    if (phone === `redmi-note`) {
        return [
            { key: `r2`, seq: 2, at: start - 2 * DAY, kind: `phone_silent` },
            { key: `r1`, seq: 1, at: start - 5 * DAY, kind: `management`, what: `accepted` },
        ];
    }
    if (phone !== `galaxy-s24`) {
        return [];
    }
    const said = history().sort((left, right) => right.at - left.at);
    return said.map((signal, index) => ({ ...signal, seq: said.length - index, key: `g${said.length - index}` }));
};
