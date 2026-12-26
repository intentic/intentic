# Connect your own computer

Let your sandbox's agents work on your Windows or Linux PC: run commands, handle files, see the screen and use its apps. Where this computer also runs a sandbox, it is a machine.

1. Open **Connections**, press **Add a connection**, and under **Your devices** pick **Windows PC** or **Linux PC**.
2. Give it a name. You and the agent use it to refer to the computer.
3. Under **Access**, choose what agents may do, then add it. A one-time command appears.
4. Run the command on that computer, in PowerShell or a terminal. In the desktop app, **Connect this computer** runs it for you.

| Access | Agents may |
| --- | --- |
| **Observe** | See the screen and read files |
| **Full control** | Everything, including deleting and running as administrator |
| **Custom** | Exactly the switches you set |

**Folders it may touch** takes one folder per line. Empty means your home folder.

## Sync a folder and ports

Open **Devices**, press **Add a device**, choose a folder and press **Enable desktop sync**. Run the command it gives you. The folder stays in step both ways, and the sandbox's ports appear on your `localhost`. An agent gets no other way into the computer, but what it changes or deletes in the folder changes on your side too.

To keep the sandbox's conversations and settings there as well, open **Sandbox ▸ Environment ▸ Advanced** and turn on **Copy on your computer**. It copies one way, about every ten minutes, and waits while the sandbox's disk is busy.

## Good to know

- Check the Access choice before adding: a new computer may open at **Full control**.
- The computer connects out to the sandbox and refuses what a switch leaves off. The sandbox sends it those switches, so a hacked sandbox could widen them.
- Watching its screen opens one network port on that computer.
- Sound, cameras and **Remote access** for people are separate switches, all off to start.
- **Revoke** cuts a computer off at once. To remove the agent, run this on it:

```sh
intentic-machine uninstall
```
