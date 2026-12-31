# Evil Claude

An unofficial Mac app for [Claude Code](https://claude.com/claude-code), modelled on the Claude desktop app, with extras: a Master tab that recaps your chats and routes requests, chats that start other chats you can talk to, send later, tags, a chat cleanup page, API cost per chat, auto-continue after a usage limit, and Clawd on the message box.

**Not made by, endorsed by or affiliated with Anthropic.** Claude, Claude Code, the Claude logo and Clawd belong to Anthropic.

## Install

Needs an Apple silicon Mac and Claude Code installed and signed in.

1. Download the `.dmg` from [Releases](../../releases) and drag **Evil Claude** to Applications.
2. The app isn't notarized by Apple, so macOS blocks it the first time. Open **System Settings › Privacy & Security** and click **Open Anyway**.

It runs your own Claude Code and reads your chats from `~/.claude`. Usage counts against your own account.

## Build from source

Needs Node and the Xcode command line tools.

```sh
npm install
npm test
npm run package   # builds dist/Evil Claude-darwin-arm64/Evil Claude.app
```

## Credits

Clawd's animations come from [busy-clawd](https://github.com/samyin999/busy-clawd) by samyin999 (MIT, see `src/renderer/src/clawd/busy-clawd/LICENSE`).
