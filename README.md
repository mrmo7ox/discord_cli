# discord_cli

Discord in the terminal. I wanted my servers and DMs in there, with pictures and GIFs.

## Install

Grab the file for your system from [Releases](../../releases), unpack it and run it. Nothing else to install.

On Mac, the first time: `xattr -d com.apple.quarantine discord-cli`

From source:

```
npm start
```

## Use

Paste your token once and you're in. Or put `DISCORD_TOKEN=...` in a `.env` file next to the program.

Click things, or use the keys. Right-click (or F6) shows what you can do with a message, server or friend. F4 lists all the shortcuts, F5 shows your notifications, F7 shows who's online, F8 shows who's in a call. F9 calls, joins and opens everything about the call you're in.

```
/file cat.mp4     send a file
/gif happy cat    send a GIF
/friend name      add a friend
/call             call this friend or group, or join if a call is already on
/join             join the call that's going on
/mute  /deafen    microphone or sound on and off
/hangup           leave the call
/share            share your screen, or stop
/watch name       watch someone's screen or camera
/volume name 50   make someone louder or quieter
/sound            microphone, speakers, noise removal, push to talk
/search words     find messages (also from:name and in:here)
/pins  /threads   pinned messages, threads of a channel
```

It can also bump servers on DISBOARD: `discord-cli add`, then `discord-cli start`.

## Heads up

This uses your own account token, which is against Discord's rules. They can ban you for it. Never share your token or your `.env`.

Calls work right in the terminal, with Discord's encryption. Use headphones, there's no echo removal. `discord-cli sound` shows which microphone and speakers it will use. On Linux you need `libasound2` and `libpulse0`.

## Screens and cameras

These need [ffmpeg](https://ffmpeg.org/download.html): `winget install ffmpeg` on Windows, `brew install ffmpeg` on Mac, `sudo apt install ffmpeg` on Linux.

Screens are drawn with coloured blocks, so the bigger the window the better. Use + and - to zoom and the arrows to move around. Small text won't be readable.

The people watching you see a normal 720p picture, without the computer's sound. On Mac, allow screen recording for your terminal first. On Linux it only works on X11. You can't send your own camera yet.

Right-click a voice room, a group or a person to join and watch their screen, or to share yours. If a share doesn't show up, `video.log` in the `.discord-cli` folder of your home says how many packets got lost. It has no names, messages or token in it.

## Build

```
npm install
npm run build
```
