import type { Role } from "./curves.js";
import type { Change, Style } from "./declarations.js";

// THE PAGE'S VARIABLES. `--panel: #fff` says nothing of what the colour is for: one rule fills a card with it and another
// writes with it. So the variable is left as the page wrote it, and beside each place it is given a value, that value is
// given again in the dark under a name for each use the page makes of it. The cascade then does with the second name what it
// does with the first, in every theme class, media query and element that sets it.

export interface Setting {
    readonly style: Style;
    readonly value: string;
    readonly priority: string;
}

const nameFor = (name: string, role: Role): string => `--intentic-${role}${name.slice(1)}`;

export class Variables {
    private readonly settings = new Map<string, Setting[]>();
    private readonly roles = new Map<string, Set<Role>>();

    constructor(
        /** What a value is in a role, or undefined where it holds no colour. */
        private readonly inRole: (value: string, role: Role) => string | undefined,
        private readonly put: (style: Style, change: Change) => void,
    ) {}

    /** The page gives `name` a value in `style`. */
    set(name: string, setting: Setting): void {
        const settings = this.settings.get(name) ?? [];
        settings.push(setting);
        this.settings.set(name, settings);
        for (const role of this.roles.get(name) ?? []) {
            this.give(name, role, setting);
        }
    }

    /** The name of the variable's colour for a use of it, and whether the page has been seen to set it: it may yet, in a
     *  stylesheet still on its way. */
    use(name: string, role: Role): { readonly name: string; readonly isSet: boolean } {
        const settings = this.settings.get(name) ?? [];
        const roles = this.roles.get(name) ?? new Set();
        if (!roles.has(role)) {
            // First, so that a variable set from itself further down comes back here and ends.
            this.roles.set(name, roles.add(role));
            settings.forEach((setting) => this.give(name, role, setting));
        }
        return { name: nameFor(name, role), isSet: settings.length > 0 };
    }

    private give(name: string, role: Role, { style, value, priority }: Setting): void {
        // A value with no colour in it (`none`, `inherit`, a width) is the same in the dark.
        this.put(style, { property: nameFor(name, role), value: this.inRole(value, role) ?? value, priority });
    }
}
