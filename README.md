# Evil Claude

An unofficial Mac app for [Claude Code](https://claude.com/claude-code), modelled on the Claude desktop app.

**The goal:** a better way to use Claude Code through a chat interface than the Code tab of the desktop app: the same comfort, but lighter, easier on tokens, and with tools for running many chats at once.

**Not made by, endorsed by or affiliated with Anthropic.** Claude, Claude Code, the Claude logo and Clawd belong to Anthropic.

## How it gets there

### Fewer tokens per chat

The app runs your own Claude Code and adds very little on top. It doesn't load your claude.ai connectors or the desktop app's extra built-in tools, so each request carries fewer tool definitions.

First request of a new chat, on the author's Mac (median, Claude Code 2.1.355 or later):

| Model | Desktop app | Evil Claude |
| --- | --- | --- |
| Opus 5.6 | 66.8k tokens (21 chats) | 29.4k tokens (11 chats) |
| Sonnet 5.6 | 67.4k tokens (40 chats) | 29.0k tokens (20 chats) |

That is one setup, not a controlled benchmark: the chats had different prompts, and your plugins, skills and MCP servers will change both numbers. Much of it is cached input, so the saving in cost or usage limit is smaller than the saving in tokens. The tools that let a chat start other chats were added after these measurements and add a little.

**The trade-off:** you don't get claude.ai connectors, or the desktop app's built-in browser and computer use.

It also helps you spend less over a long chat:

- **Trim old tool output** cuts long results from earlier in a chat, without using tokens to do it.
- **Continue in a new chat** carries a summary over to a fresh one.
- **Auto-compact threshold** is yours to set.
- **Optional tools** (task checklist, file sending) can be switched off.

### Lighter

- About 260 MB on disk, against about 720 MB for the desktop app.
- Claude processes for idle chats are closed to free memory, and start again when you send a message.

### Knowing what you use

API-price cost per chat and per reply, a warning when you're on pace to hit a limit, and automatic continuing after one resets.

### A better chat interface for many chats

- **Master tab:** recaps your chats, shows what needs you, and sends a request to the right chat.
- **Chats you can talk to:** one chat can start others, which sit under it in the sidebar.
- **Send later, tags, a project file browser and chat cleanup.**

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
