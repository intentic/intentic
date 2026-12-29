import { fileURLToPath } from "node:url";

// The native helpers (native/build.sh), where they were built: the image builds them, a checkout only if someone ran the
// script. Whoever asks for one has the TypeScript it stands in for to fall back to, so an image without them, an addon this
// node refuses, or another CPU family costs speed and nothing else.

/** What native/intentic_accel.c offers; its header says what each answers. */
interface NativeAccel {
    readonly abi: number;
    readonly setIoPriority: (pid: number, ioClass: number, data: number) => boolean;
    // address, port and inode of one listening socket after another.
    readonly listeningSockets: () => readonly (string | number)[] | undefined;
    // inode, pid and descriptor of one held socket after another.
    readonly findSocketHolders: (inodes: readonly string[]) => Promise<readonly (string | number)[]>;
}

// The addon a daemon finds can be older than the daemon (a dev sandbox mounts its own dist over an image's); one that
// speaks another version is left alone.
const ABI = 1;

/** A program or library of native/build, whether or not it was built. */
export const nativeBuilt = (name: string): string => fileURLToPath(new URL(`../../native/build/${name}`, import.meta.url));

const load = (): NativeAccel | undefined => {
    if (process.platform !== "linux") {
        return undefined;
    }
    const loading: { exports: Partial<NativeAccel> } = { exports: {} };
    try {
        // Not `require`: the bundled daemon (bundle-daemon.mjs) takes no module with a path only known at run time.
        process.dlopen(loading, nativeBuilt("intentic_accel.node"));
    } catch {
        return undefined; // not built here, or built for another libc or CPU
    }
    // SAFETY: the version says which functions the addon has.
    return loading.exports.abi === ABI ? (loading.exports as NativeAccel) : undefined;
};

let loaded: { readonly accel: NativeAccel | undefined } | undefined;

/** The addon, loaded at the first ask; undefined where there is none. */
export const nativeAccel = (): NativeAccel | undefined => (loaded ??= { accel: load() }).accel;
