// WHAT A COMPUTER PAIRED FOR PORTS ALONE MAY ASK SSHD FOR, judged from the command it sent. Mutagen mirrors a port by
// running its helper here (`.mutagen/agents/<version>/mutagen-agent forwarder`), and a setup first proves the path with
// `true`. Those two are the whole list: a shell, a command, a copy and the helper's own install are none of a mirror's
// business. Nothing here runs what it reads: the helper itself is never started either, the daemon answers in its place
// (forwarder.ts). No imports, since sshd starts the program that asks this once per port (mirror-shell.ts).

export type MirrorRequest =
    { readonly kind: "probe" } | { readonly kind: "forward"; readonly version: string } | { readonly kind: "refused"; readonly why: string };

const FORWARDER = /^\.mutagen\/agents\/([^\s/]+)\/mutagen-agent forwarder(?: --log-level=[a-z]+)?$/;

// Read in Mutagen's source: what a forward says over its connection is the same from 0.14 to 0.18, each version
// differing only in the number it opens with, and a client hangs up on any number but its own.
const OLDEST_MINOR = 14;
const NEWEST_MINOR = 18;

// The three numbers of a version this sandbox answers, or undefined for one it does not.
export const servedVersion = (version: string): readonly [number, number, number] | undefined => {
    const [, major, minor, patch] = /^(\d{1,4})\.(\d{1,4})\.(\d{1,4})$/.exec(version)?.map(Number) ?? [];
    return major === 0 && minor !== undefined && patch !== undefined && minor >= OLDEST_MINOR && minor <= NEWEST_MINOR
        ? [major, minor, patch]
        : undefined;
};

export const mirrorRequest = (command: string | undefined): MirrorRequest => {
    if (command === "true") {
        return { kind: "probe" };
    }
    const version = FORWARDER.exec(command ?? "")?.[1];
    if (version === undefined) {
        return {
            kind: "refused",
            why: "this computer is paired with this sandbox for its ports alone, so it gets no shell, command or file here. To sync files too, somebody who maintains the sandbox pairs it again with file sync.",
        };
    }
    if (servedVersion(version) === undefined) {
        return {
            kind: "refused",
            why: `this computer mirrors ports with Mutagen ${version}, which this sandbox does not serve. Update the Intentic agent on this computer, and the sandbox if that does not help.`,
        };
    }
    return { kind: "forward", version };
};
