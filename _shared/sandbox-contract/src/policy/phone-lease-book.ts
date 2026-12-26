// WHOSE TURN IT IS AT A PHONE (2026-12-26), the rules one book keeps: lent to one holder at a time, the others in line in
// the order they came, a hold that ends once its holder has gone quiet or its share of a phone others wait for is over,
// never in the middle of a call. Two keep one: each sandbox for its own conversations (the sandbox's
// hosts/android/phone-leases.ts), and the computer's daemon for the sandboxes linked to it (@intentic/machine,
// device/sandbox-rounds/room-ledger/phone-leases.ts), so a phone two sandboxes reach is lent by the same rules at both.
// Pure: the caller says what time it is.

/** The phone a call is for: the computer it is attached to, and its serial, absent for a call that names none (the only one attached). */
export interface PhoneNamed {
    readonly machine: string;
    readonly serial: string | undefined;
}

export interface PhoneHolderAsk extends PhoneNamed {
    readonly holder: string;
    /** The longest this call may keep the phone busy, which the lease outlasts. */
    readonly busyMs: number;
}

// How long a phone stays lent after its holder's last call ended at the latest. 9 in 10 of the audit's gaps between two
// phone calls of one conversation were under 2 minutes; one that builds for longer takes the phone again when it is back.
export const IDLE_MS = 3 * 60_000;
/** How long one holder keeps a phone others are waiting for. */
export const SHARED_MS = 15 * 60_000;
/** How long one call waits in line before it answers who has the phone. */
export const WAIT_MS = 2 * 60_000;
/** How long a place in line outlasts the call that waited in it. */
export const PLACE_MS = 2 * 60_000;

export interface PhoneLease extends PhoneNamed {
    readonly holder: string;
    readonly since: number;
    // When its last call is over at the latest.
    readonly busyUntil: number;
}

interface Place extends PhoneNamed {
    readonly holder: string;
    // Infinity while a call of its waits.
    readonly until: number;
}

// A call that names no serial is about the only phone attached, so it is about whichever one is lent there.
export const samePhone = (a: PhoneNamed, b: PhoneNamed): boolean =>
    a.machine === b.machine && (a.serial === undefined || b.serial === undefined || a.serial === b.serial);

export interface PhoneBook {
    /** Lends the phone if it is the caller's to have at `at`: theirs already with its share left, or free with nobody before them. `ended` when the caller's own hold had to end for whoever waits. */
    readonly lend: (ask: PhoneHolderAsk, at: number) => { readonly lent: boolean; readonly ended: boolean };
    /** Keeps the caller's place in line until `until`; one not in line yet goes last, or first where `first` (it had the phone a moment ago). */
    readonly place: (ask: PhoneHolderAsk, until: number, first?: boolean) => void;
    readonly placed: (ask: PhoneHolderAsk) => boolean;
    /** Gives up the caller's place in line for the phone the ask names. */
    readonly leave: (ask: PhoneHolderAsk) => void;
    /** The places in line for a phone, in order. */
    readonly line: (phone: PhoneNamed) => readonly { readonly holder: string; readonly until: number }[];
    readonly holderOf: (phone: PhoneNamed) => PhoneLease | undefined;
    /** When a hold ends: its holder has gone quiet, or its share of a phone others wait for is over. */
    readonly endOf: (lease: PhoneLease) => number;
    /** Ends the holder's hold on the phone the ask names, keeping nothing of it. */
    readonly giveBack: (ask: PhoneHolderAsk) => void;
    /** Gives back every phone the holder holds and every place in line it has: the phones it held, and whether anything changed. */
    readonly release: (holder: string) => { readonly held: readonly PhoneNamed[]; readonly changed: boolean };
    /** Whether anybody holds the phone or waits for it, as of `at`. */
    readonly wanted: (phone: PhoneNamed, at: number) => boolean;
}

export const createPhoneBook = (): PhoneBook => {
    let leases: readonly PhoneLease[] = [];
    // In order: whoever came first is lent the phone first.
    let line: readonly Place[] = [];
    const inLine = (phone: PhoneNamed): readonly Place[] => line.filter((place) => samePhone(place, phone));
    const placeOf = (ask: PhoneHolderAsk): Place | undefined => inLine(ask).find((place) => place.holder === ask.holder);
    const wanted = (lease: PhoneLease): boolean => inLine(lease).some((place) => place.holder !== lease.holder);
    const endOf = (lease: PhoneLease): number => {
        const quiet = lease.busyUntil + IDLE_MS;
        return wanted(lease) ? Math.min(quiet, Math.max(lease.since + SHARED_MS, lease.busyUntil)) : quiet;
    };

    return {
        lend: (ask, at) => {
            line = line.filter((place) => place.until > at);
            leases = leases.filter((lease) => endOf(lease) > at);
            const own = leases.find((lease) => samePhone(lease, ask) && lease.holder === ask.holder);
            const { machine, holder } = ask;
            const busyUntil = at + ask.busyMs;
            if (own !== undefined && !(wanted(own) && at >= own.since + SHARED_MS)) {
                leases = leases.map((lease) =>
                    lease === own ? { ...own, serial: own.serial ?? ask.serial, busyUntil: Math.max(own.busyUntil, busyUntil) } : lease,
                );
                return { lent: true, ended: false };
            }
            if (own !== undefined) {
                leases = leases.filter((lease) => lease !== own);
            }
            const ended = own !== undefined;
            const first = inLine(ask)[0];
            if (leases.some((lease) => samePhone(lease, ask)) || (first !== undefined && first.holder !== holder)) {
                return { lent: false, ended };
            }
            line = line.filter((place) => !(samePhone(place, ask) && place.holder === holder));
            leases = [...leases, { machine, serial: ask.serial, holder, since: at, busyUntil }];
            return { lent: true, ended };
        },
        place: (ask, until, first = false) => {
            const { machine, serial, holder } = ask;
            const place = { machine, serial, holder, until };
            const held = placeOf(ask);
            if (held !== undefined) {
                line = line.map((each) => (each === held ? place : each));
                return;
            }
            line = first ? [place, ...line] : [...line, place];
        },
        placed: (ask) => placeOf(ask) !== undefined,
        leave: (ask) => {
            line = line.filter((place) => !(samePhone(place, ask) && place.holder === ask.holder));
        },
        line: (phone) => inLine(phone).map(({ holder, until }) => ({ holder, until })),
        holderOf: (phone) => leases.find((lease) => samePhone(lease, phone)),
        endOf,
        giveBack: (ask) => {
            leases = leases.filter((lease) => !(samePhone(lease, ask) && lease.holder === ask.holder));
        },
        release: (holder) => {
            const before = leases.length + line.length;
            const held = leases.filter((lease) => lease.holder === holder).map(({ machine, serial }) => ({ machine, serial }));
            leases = leases.filter((lease) => lease.holder !== holder);
            line = line.filter((place) => place.holder !== holder);
            return { held, changed: leases.length + line.length !== before };
        },
        wanted: (phone, at) => leases.some((lease) => samePhone(lease, phone) && endOf(lease) > at) || line.some((place) => samePhone(place, phone) && place.until > at),
    };
};
