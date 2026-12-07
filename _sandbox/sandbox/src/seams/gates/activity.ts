// A condition that comes and goes, told as it changes: what a watch that matters only while it holds follows, instead of
// running on its own clock whether or not anything it guards can happen (the loop watchdog's pace, the thread pool's
// probe, the memory budget's sampler; bootstrap/activity/daemon-activity.ts says what each follows). while-holds.ts beside
// it is the same for a condition asked again at each event rather than told.

export interface Activity {
    readonly active: () => boolean;
    // Hears each change of `active`, once it stands; answers the unsubscribe.
    readonly onChange: (listener: () => void) => () => void;
}

export interface ActivityCell extends Activity {
    // Tells the listeners only when the value changed.
    readonly set: (active: boolean) => void;
}

/** A condition its owner sets. */
export const activityCell = (initial = false): ActivityCell => {
    let value = initial;
    const listeners = new Set<() => void>();
    return {
        active: () => value,
        onChange: (listener) => {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        set: (active) => {
            if (active === value) {
                return;
            }
            value = active;
            for (const listener of listeners) {
                listener();
            }
        },
    };
};

/** Holds while any of `activities` does; told only when that answer changes, not on every change under it. */
export const anyActive = (...activities: readonly Activity[]): Activity => {
    const active = (): boolean => activities.some((activity) => activity.active());
    return {
        active,
        onChange: (listener) => {
            let was = active();
            const heard = (): void => {
                const now = active();
                if (now !== was) {
                    was = now;
                    listener();
                }
            };
            const stops = activities.map((activity) => activity.onChange(heard));
            return () => {
                for (const stop of stops) {
                    stop();
                }
            };
        },
    };
};

/** Runs what `start` starts while `activity` holds: from now if it does, until it stops holding, and again from the next
 * time it does. Answers the unsubscribe, which stops it too. */
export const whileActive = (activity: Activity, start: () => () => void): (() => void) => {
    let stop: (() => void) | undefined;
    const follow = (): void => {
        if (activity.active()) {
            stop ??= start();
            return;
        }
        stop?.();
        stop = undefined;
    };
    const unsubscribe = activity.onChange(follow);
    follow();
    return () => {
        unsubscribe();
        stop?.();
        stop = undefined;
    };
};
