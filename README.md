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

Click things, or use the keys. Right-click (or F6) shows what you can do with a message, server or friend. F4 lists all the shortcuts, F5 shows your notifications, F7 shows who's online, F8 shows who's in a call.

```
/file cat.mp4     send a file
/gif happy cat    send a GIF
/friend name      add a friend
/call             call this friend or group, or join if a call is already on
/join             join the call that's going on
```

It can also bump servers on DISBOARD: `discord-cli add`, then `discord-cli start`.

## Heads up

This uses your own account token, which is against Discord's rules. They can ban you for it. Never share your token or your `.env`.

When someone calls, it rings in the terminal and you can answer or decline. The talking itself happens in the browser, there's no sound in the terminal yet. Same for threads and forums.

## Build

```
npm install
npm run build
```
