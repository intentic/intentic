# Run a sandbox on your own machine with Docker

A sandbox on your own machine runs as one Docker container, so your files stay on that machine.

## Get Docker

| Machine | What to do |
| --- | --- |
| Windows | Nothing. intentic sets up [its own engine](intentic-os-parts.md#which-engine-runs-your-sandboxes) in WSL2. Docker Desktop is not needed. |
| Linux | The setup command offers to install Docker Engine. Or [install it yourself](https://docs.docker.com/engine/install/). |
| macOS | The setup command offers to install Docker Desktop. Or [install it yourself](https://docs.docker.com/desktop/setup/install/mac-install/). |

If the desktop app sent you here, install Docker, start it, and press **Check again**.

Windows needs version 10 21H2 or later, hardware virtualization, 7 GiB of memory and 5 GB of free disk.

## Create the sandbox

1. At [app.intentic.dev](https://app.intentic.dev), add a sandbox.
2. Open **More ways**, pick **A command for a server**, and press **Create sandbox**.
3. Run the command on that machine as yourself, without `sudo`:

```bash
curl -fsSL https://intentic.dev/setup/<SETUP_CODE> | sh
```

```powershell
irm https://intentic.dev/setup/<SETUP_CODE> | iex
```

The code lasts 30 minutes. The page opens the sandbox when it reports in.

To use Docker Compose, take the **Docker Compose** tab instead: paste its service into `docker-compose.yml`, run its first-time command once, then use `docker compose up -d`.

## Good to know

- Files are in the volumes `intentic-workspace-<slug>` and `intentic-history-<slug>`. The slug is the first part of the sandbox's address.
- `docker volume rm` or `docker compose down -v` deletes them permanently.
- The setup command caps memory at the engine's total less 3 GiB, never under 4 GiB.
- The sandbox connects out to intentic. You open no port on your router.
- Adding the **Docker** connection gives the sandbox the machine's full control, after you approve the rebuild.
- To take a sandbox off the machine, see [Remove intentic](uninstall.md).
