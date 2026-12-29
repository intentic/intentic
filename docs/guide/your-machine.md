# Connect your own computer

Let your sandbox's agents work on your Windows or Linux PC: run commands, handle files, see the screen and use its apps. Where this computer also runs a sandbox, it is a machine.

1. Open **Devices**, press **Add a device** and pick **Windows PC** or **Linux PC**. A one-time command appears.
2. Under **The agent may**, choose **Full control** or **Observe**.
3. Run the command on that computer, in PowerShell or a terminal. In the desktop app, **Connect this computer** runs it for you.

It connects by itself, under its own hostname.

| Access | Agents may |
| --- | --- |
| **Observe** | See the screen and read files |
| **Full control** | Everything, including deleting and running as administrator |

A PC with Intentic OS starts at **Observe**, whatever you chose: you are asked again once it is connected.

To set each switch yourself, edit the computer in **Connections** once it is connected. **Folders it may touch** takes one folder per line. Empty means your home folder.

## Use its files

Open the computer in **Devices** and press **Files**: search by name, look at a file, save it or press **Send to…**. The paperclip offers these files too, and `%` before a name in `Ctrl+P` finds them. Only people with **Full access** see them.

## Sync a folder and ports

Open the computer in **Devices**, and in its **⋯** menu press **Sync files here…**. Choose a folder and press **Start syncing**. The folder stays in step both ways, and the sandbox's ports appear on your `localhost`. An agent gets no other way into the computer, but what it changes or deletes in the folder changes on your side too.

To keep the sandbox's conversations and settings there as well, open **Sandbox ▸ Environment ▸ Advanced** and turn on **Copy on your computer**. It copies one way, about every ten minutes, and waits while the sandbox's disk is busy.

## Good to know

- Check what the agent may do before you run the command: a new computer may open at **Full control**.
- The computer connects out to the sandbox and refuses what a switch leaves off. The sandbox sends it those switches, so a hacked sandbox could widen them.
- Watching its screen opens one network port on that computer.
- Sound, cameras and **Remote access** for people are separate switches, all off to start.
- **Revoke** cuts a computer off at once. To remove the agent, run this on it:

```sh
intentic-machine uninstall
```
