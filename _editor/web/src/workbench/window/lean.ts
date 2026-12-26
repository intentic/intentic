import { useDevice } from "@intentic/ui";

// A LEAN READ-AHEAD for a phone, a reader who asked to save data, or a slow link. The full plan reads a transcript and
// a diff for up to forty cards and a hundred and twenty workspace diffs, each validated on the main thread, over the
// phone's own connection and again after every reconnect: most of it for screens a phone opens one at a time, if at
// all. Lean keeps the few nearest, which are what a tap is likeliest to open next.

interface NetworkInformationLike {
    readonly saveData?: boolean;
    readonly effectiveType?: string;
}

// The Network Information API is Chromium's alone and newer than this app's DOM typings; elsewhere it is absent.
declare global {
    interface Navigator {
        readonly connection?: NetworkInformationLike;
    }
}

export const leanReadAhead = (screen: { readonly mobile: boolean; readonly coarse: boolean }, connection?: NetworkInformationLike): boolean =>
    screen.mobile || screen.coarse || connection?.saveData === true || [`slow-2g`, `2g`, `3g`].includes(connection?.effectiveType ?? ``);

/** The live answer, asked at each decision: a phone rotated to a tablet's width is still a phone. */
export const leanNow = (): boolean => {
    const { mobile, coarse } = useDevice();
    return leanReadAhead({ mobile: mobile.value, coarse: coarse.value }, navigator.connection);
};
