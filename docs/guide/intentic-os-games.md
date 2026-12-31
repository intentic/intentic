# Play games on Intentic OS

Set up Intentic OS for games when they should run faster than the work beside them, or need a controller.

Every option here starts off, because each one costs other work something. Keep games in a sandbox of their own: the options apply to a whole sandbox, so a build inside the game's sandbox still competes with it.

## Let the game go first

In **System settings ▸ Games**, set **Sandbox priority**:

- **Full-screen windows** puts a sandbox first while its window fills the screen. Only trusted sandboxes can go full screen: `ic os trust <sandbox>`.
- **The window in front** does it for windowed apps too.

Other sandboxes may slow down until you leave the game.

## Options for full screen

| Option | Brings | Takes |
| --- | --- | --- |
| Full power | The PC's fastest profile, while plugged in | Louder and warmer |
| NVIDIA Dynamic Boost | Spare processor power for a laptop's GPU | Less for the processor |
| Suspend the split-lock penalty | Speed in some older games | May slow other work |
| Close games that hang the GPU | The program the driver blames is ended | Unsaved progress |

A laptop whose second graphics card is busy runs at full power without the switch.

## Screens, sound and Bluetooth

- **Displays** has variable refresh and tearing for each screen. Turn variable refresh off if the screen flickers. Tearing changes nothing on some laptops with two graphics cards, because the chip behind the screen cannot do it.
- **Surround sound**, in **System settings ▸ Sound**, gives a game all its channels, on headphones or a TV or receiver with surround. Start the game again after turning it on.
- **Keep HDMI audio awake** helps when a TV cuts off the first sound after a pause.
- **Shorter Bluetooth LE intervals** may reduce controller lag. **Disable Bluetooth ERTM** may stop a controller from disconnecting.

The HDMI and Bluetooth options affect the whole PC. Restart after changing them.

## Connect a controller

As the owner, run `ic os devices allow <sandbox> --controllers`, then recreate the sandbox once. Controllers you plug in later appear by themselves. `ic os devices deny <sandbox> --controllers` takes them away at once. The sandbox does not get your keyboard or mouse.
