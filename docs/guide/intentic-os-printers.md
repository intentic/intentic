# Print from Intentic OS

Add a printer once, then print on it from any page, file or agent. Scanners have [their own page](intentic-os-scanners.md).

## Add your printer

- **On a USB cable:** plug it in. It adds itself.
- **On your network:** open **System settings ▸ Printers and scanners** and press **Add** beside it. Not listed? Type the address its own screen shows.

Most printers made since 2012 need no driver: what works with AirPrint works here. Many older ones from Brother, Canon, Epson, HP and Samsung have a driver on board. One that needs its maker's own program, such as the HP LaserJet P1102, cannot be used, and the list says so.

**If it asks who you are**, as many at work do, type the name and password you have for it. When they change, what you print waits until you press **Sign in**. Printers that a Windows PC shares, or that want a code for each page, do not work.

## Print

- **A page or file:** press **Ctrl+P**, or choose **Print…** in the browser's menu. **Save as PDF** is in the list of printers.
- **An agent:** ask the one that looks after the PC to print a PDF, picture or text. You sign in yourself.
- **An app in a sandbox:** save a PDF there and print that.
- **A terminal:** `ic os printers print <file>`.

## When nothing comes out

**System settings ▸ Printers and scanners** says what each printer waits for.

| It says | What to do |
| --- | --- |
| Off or out of reach | Switch it on. What you printed waits for it, also over a restart |
| Out of paper, or stuck | Look after the printer. It goes on by itself |
| The file needs a password | Save a copy of the PDF without one, and print that |
| Damaged, or a kind it can't read | Open the file, save it as a PDF and print that |

A printer that got a new address is found again by itself. If it stays away, remove it and add it again.

## Good to know

- Nobody on your network can print through the PC.
- What you printed is deleted from the PC as soon as it is on paper.
- The part that prints runs only while there is something to print, under an account of its own. Only it can read the password you gave.
