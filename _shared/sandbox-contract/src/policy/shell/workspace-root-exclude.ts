// The name of the folder a command run at the workspace root should step over, handed to it in its environment: every
// automation guard gets the reference shelf's (automations/watch/watch-condition.ts), and the maintenance extension's
// probes get it at the workspace root only, since inside one repository a `refs/` directory is ordinary project content.
export const WORKSPACE_ROOT_EXCLUDE_ENV = `INTENTIC_WORKSPACE_ROOT_EXCLUDE`;
