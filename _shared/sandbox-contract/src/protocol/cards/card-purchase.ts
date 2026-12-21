import { z } from "zod";

/* ONE CARD PURCHASE, AS EVERY TIER SPELLS IT (2026-12-21). The agent buys from an ordinary merchant with a card made for
 * that one purchase: a Stripe Issuing virtual card (EU, UK and US, wherever the platform's Stripe account issues), or a
 * card from the owner's own Link wallet (Link's agent spend requests, for Link customers in the US and Canada). The owner
 * approves each one on the platform (protocol/wallet/wallet-approval.ts, subject `card`); the platform makes the card; the daemon
 * keeps its number as secrets that only a sandbox browser page on the merchant's host may receive. Amounts are integers in
 * the currency's minor unit, as Stripe and Link count them; the decimal spelling is display only. */

export const CARD_RAILS = ["issuing", "link"] as const;
export const CardRailSchema = z.enum(CARD_RAILS).describe("Which card rail: issuing (a Stripe Issuing virtual card), link (the owner's Link wallet).");
export type CardRail = z.infer<typeof CardRailSchema>;

// ISO 4217, lowercase as Stripe and Link spell it. Any three letters parse; which a rail takes is the platform's to say.
export const CurrencySchema = z
    .string()
    .regex(/^[A-Za-z]{3}$/)
    .transform((code) => code.toLowerCase())
    .describe("ISO 4217 currency code, e.g. usd, eur, gbp.");

// The most one card purchase may be, in minor units: Stripe's own ceiling on an amount (99,999,999).
export const CARD_AMOUNT_MAX_MINOR = 99_999_999;
export const AmountMinorSchema = z.number().int().positive().max(CARD_AMOUNT_MAX_MINOR);

// ISO 4217 minor-unit exponents that are not 2. Everything else has cents.
const ZERO_DECIMAL = new Set(["bif", "clp", "djf", "gnf", "isk", "jpy", "kmf", "krw", "pyg", "rwf", "ugx", "uyi", "vnd", "vuv", "xaf", "xof", "xpf"]);
const THREE_DECIMAL = new Set(["bhd", "iqd", "jod", "kwd", "lyd", "omr", "tnd"]);

/** How many decimal places `currency` has (ISO 4217). */
export const currencyExponent = (currency: string): number => {
    const code = currency.toLowerCase();
    return ZERO_DECIMAL.has(code) ? 0 : THREE_DECIMAL.has(code) ? 3 : 2;
};

/**
 * A decimal amount as minor units, or why it is not one: `"23.40"` EUR is 2340, `"500"` JPY is 500. More decimals than the
 * currency has is refused rather than rounded, so a price is never read as other than it was written.
 */
export const decimalToMinor = (amount: string, currency: string): { readonly minor: number } | { readonly refusal: string } => {
    const exponent = currencyExponent(currency);
    const match = /^(\d{1,12})(?:\.(\d+))?$/.exec(amount.trim());
    if (match === null) {
        return { refusal: `"${amount.slice(0, 40)}" is not an amount: write it like 23.40` };
    }
    const [, whole = "0", fraction = ""] = match;
    if (fraction.length > exponent) {
        return {
            refusal:
                exponent === 0
                    ? `${currency.toUpperCase()} has no minor unit: write the amount without decimals`
                    : `${currency.toUpperCase()} has ${exponent} decimals: "${amount.slice(0, 40)}" has more`,
        };
    }
    const minor = Number(whole) * 10 ** exponent + Number(fraction.padEnd(exponent, "0") || "0");
    if (!Number.isSafeInteger(minor) || minor <= 0) {
        return { refusal: "the amount must be more than zero" };
    }
    if (minor > CARD_AMOUNT_MAX_MINOR) {
        return { refusal: `the amount is over the most one card purchase may be` };
    }
    return { minor };
};

/** Minor units as the decimal a person reads: 2340 EUR is "23.40", 500 JPY is "500". */
export const minorToDecimal = (minor: number, currency: string): string => {
    const exponent = currencyExponent(currency);
    if (exponent === 0) {
        return String(minor);
    }
    const digits = String(minor).padStart(exponent + 1, "0");
    return `${digits.slice(0, -exponent)}.${digits.slice(-exponent)}`;
};

/** An amount with its currency as a card shows it: "23.40 EUR". */
export const formatMoney = (minor: number, currency: string): string => `${minorToDecimal(minor, currency)} ${currency.toUpperCase()}`;

// The most the platform's buffer over an approved amount may be configured to: the buffer exists for FX and rounding, and
// a card that may take a fifth more than the owner approved is no longer the purchase they approved.
export const CARD_BUFFER_PERCENT_MAX = 20;

/** What a card for `amountMinor` may take in all: the approved amount plus `bufferPercent`, rounded up to the minor unit. */
export const cardLimitMinor = (amountMinor: number, bufferPercent: number): number =>
    amountMinor + Math.ceil((amountMinor * Math.min(Math.max(bufferPercent, 0), CARD_BUFFER_PERCENT_MAX)) / 100);

/**
 * The merchant's host from what the agent named, or why it cannot be a card's merchant: https only (a card number sent
 * over plain http is anyone's), no user or password in the URL, a host name rather than an address. Lowercased, one
 * trailing dot dropped, as wallet-approval.ts spells a host.
 */
export const merchantHostOf = (merchantUrl: string): { readonly host: string; readonly origin: string } | { readonly refusal: string } => {
    let url: URL;
    try {
        url = new URL(merchantUrl);
    } catch {
        return { refusal: `not a URL: ${merchantUrl.slice(0, 200)}` };
    }
    if (url.protocol !== "https:") {
        return { refusal: "a card is only ever bound to an https merchant: a card number sent over plain http could be read by anyone on the way" };
    }
    if (url.username !== "" || url.password !== "") {
        return { refusal: "the merchant's URL carries a user name or password: name the shop's own address" };
    }
    const host = url.hostname.toLowerCase().replace(/\.$/, "");
    if (host === "" || host.startsWith("[") || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || !host.includes(".")) {
        return { refusal: `${url.hostname} is not a shop's host name: name the merchant's own https address` };
    }
    return { host, origin: `https://${host}${url.port === "" ? "" : `:${url.port}`}` };
};

/* Where a card's details may go: a sandbox browser page whose own address is on the merchant's host (or one of its
 * subdomains, as a shop's checkout is often `checkout.shop.com` for `shop.com`), over https. Nothing else: no command, no
 * script, no window, no other site. */
export const cardPageAllowed = (merchantHost: string, pageUrl: string): boolean => {
    // A page whose address does not parse is no merchant's.
    const url = URL.parse(pageUrl);
    if (url === null) {
        return false;
    }
    const host = url.hostname.toLowerCase().replace(/\.$/, "");
    return url.protocol === "https:" && (host === merchantHost || host.endsWith(`.${merchantHost}`));
};

// The fields a card's details are kept under, the suffix of each secret's name (CARD_<id>_NUMBER and so on).
export const CARD_SECRET_FIELDS = ["NUMBER", "CVC", "EXP", "EXP_MONTH", "EXP_YEAR", "NAME"] as const;
export type CardSecretField = (typeof CARD_SECRET_FIELDS)[number];

/* A CARD NUMBER IN TEXT. Anything shaped like a payment card's number (13 to 19 digits, single spaces or dashes allowed
 * between them, as a form or a request body formats it) whose first digit is a card network's (2 to 6) and whose Luhn
 * check passes. The leading digit keeps epoch-millisecond timestamps (which start with 1) and the Luhn check most other
 * long numbers out; a stray order number that passes both is masked too, which costs a debugging line, never a card. */
const CARD_NUMBER_IN_TEXT = /(?<![\d-])[2-6](?:[ -]?\d){12,18}(?![\d])/g;

export const luhnValid = (digits: string): boolean => {
    let sum = 0;
    for (let index = 0; index < digits.length; index++) {
        let digit = Number(digits[digits.length - 1 - index]);
        if (index % 2 === 1) {
            digit *= 2;
            if (digit > 9) {
                digit -= 9;
            }
        }
        sum += digit;
    }
    return sum % 10 === 0;
};

/** The text with every card-number-shaped run masked: `***` and, where `keepLast4`, its last four digits. Pure. */
export const maskCardNumbers = (text: string, keepLast4 = false): string =>
    text.replace(CARD_NUMBER_IN_TEXT, (run) => {
        const digits = run.replaceAll(/[ -]/g, "");
        if (digits.length < 13 || digits.length > 19 || !luhnValid(digits) || /[ -]{2}/.test(run)) {
            return run;
        }
        return keepLast4 ? `***${digits.slice(-4)}` : "***";
    });

// A card detail's secret name, as card-secrets.ts names them: what makes typing it lock the page (card-entry-lock.ts).
const CARD_SECRET_NAME = /^CARD_[A-Z0-9]+_(?:NUMBER|CVC|EXP|EXP_MONTH|EXP_YEAR|NAME)$/;
export const isCardSecretName = (name: string): boolean => CARD_SECRET_NAME.test(name);
