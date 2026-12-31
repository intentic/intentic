# Remove intentic from a machine

One command takes intentic off a machine, after showing what it found and asking what should happen to your sandboxes.

1. Run it as yourself. On Windows you can also use **Settings ▸ Apps ▸ Intentic ▸ Uninstall**.

```bash
curl -fsSL https://intentic.dev/uninstall | sh
```

```powershell
irm https://intentic.dev/uninstall | iex
```

2. Pick one:

| Choice | What happens |
| --- | --- |
| **Remove everything** (preselected) | Sandboxes are deleted permanently, with saved passwords and all of intentic. |
| **Keep my sandboxes** | The desktop app, folder sync and caches go. Sandboxes keep running. |

3. To remove everything when there are sandboxes, confirm it. In a terminal, type how many there are.

To remove just one sandbox and keep intentic:

```bash
curl -fsSL https://intentic.dev/remove | sh
```

`ic sandbox restore <name>` brings it back within 7 days.

## Scripts

```bash
ic uninstall --dry-run                      # list only
ic uninstall --keep-sandboxes --yes
ic uninstall --delete-data --confirm <count>
```

`<count>` is the number `--dry-run` reports.

## Good to know

- A run that nobody can answer never deletes your data unless you pass `--delete-data`.
- Docker Desktop, WSL, your `docker` group membership, synced files and `~/intentic/local` always stay.
- Sandboxes intentic hosts and your account are not touched.
