import type { LocalFound } from "@intentic/web/local-host";

const NOW_S = Math.floor(Date.now() / 1000);

// What this computer's AI tools say (src-tauri/src/found.rs): on a first launch, Claude Code and Codex signed in, and
// the folders their histories and the editors name, one of them in a WSL distro and one with a sandbox already.
export const foundAt = (home: string): LocalFound => ({
    providers: [
        { provider: `claude`, tools: [`claude-code`], email: `ada@example.com`, plan: `max`, wsl: null },
        { provider: `codex`, tools: [`codex`, `hermes`], email: `ada@example.com`, plan: `plus`, wsl: `Ubuntu` },
    ],
    projects: [
        {
            path: `${home}\\code\\shop`,
            shown: `${home}\\code\\shop`,
            name: `shop`,
            sources: [`claude-code`, `vscode`],
            lastActive: NOW_S - 2 * 3600,
            wsl: null,
            git: true,
            sandbox: true,
        },
        {
            path: `\\\\wsl.localhost\\Ubuntu\\home\\ada\\api`,
            shown: `/home/ada/api`,
            name: `api`,
            sources: [`codex`, `claude-code`],
            lastActive: NOW_S - 5 * 3600,
            wsl: `Ubuntu`,
            git: true,
            sandbox: false,
        },
        {
            path: `${home}\\Documents\\thesis`,
            shown: `${home}\\Documents\\thesis`,
            name: `thesis`,
            sources: [`claude-code`],
            lastActive: NOW_S - 3 * 86_400,
            wsl: null,
            git: false,
            sandbox: false,
        },
        {
            path: `${home}\\IdeaProjects\\inventory`,
            shown: `${home}\\IdeaProjects\\inventory`,
            name: `inventory`,
            sources: [`jetbrains`],
            lastActive: NOW_S - 40 * 86_400,
            wsl: null,
            git: true,
            sandbox: false,
        },
    ],
});
