import { host } from "./host";

// The reads the Automations page makes as it opens, beside its list (attention.ts `automationsQuery`): each named once,
// for the page's own hooks and for the host to have in hand before the page is opened (extension.ts `warm`). Apart from
// those hooks, which the shell's first load has no use for.

export const blocksQuery = () => ({
    queryKey: host().sandbox.readKey(`blocks.list`),
    queryFn: () => host().sandbox.rpc.blocks.list(),
});

export const catalogQuery = () => ({
    queryKey: host().sandbox.readKey(`automations.catalog`),
    queryFn: () => host().sandbox.rpc.automations.catalog(),
});

export const rolesQuery = () => ({
    queryKey: host().sandbox.readKey(`roles.list`),
    queryFn: () => host().sandbox.rpc.roles.list(),
});

export const servicesQuery = () => ({
    queryKey: host().sandbox.readKey(`services.list`),
    queryFn: async () => {
        try { return await host().sandbox.rpc.services.list(); }
        // Older daemons and readers without service access offer no authority picker.
        catch { return { services: [] }; }
    },
});

export const profilesQuery = () => ({
    queryKey: host().sandbox.readKey(`accessProfiles.list`),
    queryFn: async () => {
        try { return await host().sandbox.rpc.accessProfiles.list(); }
        // Keep the service id and steward visible even when its profile cannot be read.
        catch { return { profiles: [] }; }
    },
});
