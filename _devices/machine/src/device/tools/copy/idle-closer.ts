/* WHAT NOBODY CAME BACK TO CLOSE (2026-12-22). A copy or a push is open in this process alone: a file handle, and up to
   2 GB of bytes beside it. The sandbox that opened one may never say another word (its link dropped, it was stopped),
   and both were looked over only when the next one came, so the last one stayed open until this agent ended. One timer,
   set for whichever has been left longest and only while something is open, drops each that nobody touched in
   `idleMs`. */
export const idleCloser = (
    open: ReadonlyMap<string, { readonly touched: number }>,
    idleMs: number,
    drop: (id: string) => Promise<void>,
): (() => void) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const round = async (): Promise<void> => {
        timer = undefined;
        const now = Date.now();
        const left = [...open].filter(([, { touched }]) => now - touched >= idleMs);
        // One that will not go has said so to nobody who listens, and must not keep the others.
        await Promise.allSettled(left.map(async ([id]) => await drop(id)));
        arm();
    };
    // Called after something is opened; a timer already running finds it on its round.
    const arm = (): void => {
        if (timer !== undefined || open.size === 0) {
            return;
        }
        const longest = Math.min(...[...open.values()].map(({ touched }) => touched));
        timer = setTimeout(() => void round(), Math.max(longest + idleMs - Date.now(), 0) + 1);
        timer.unref();
    };
    return arm;
};
