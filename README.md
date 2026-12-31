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

Needs an Apple silicon Mac and Claude Code installed and signed in. These install to `~/Applications`, which needs no admin password. If you already have Evil Claude there, quit it and move it to the Trash first.

### Option 1: download the app

Paste into Terminal:

```sh
curl -fL -o /tmp/EvilClaude.dmg https://github.com/nkla0/evil-claude/releases/download/v0.1.0/Evil-Claude-0.1.0-arm64.dmg
hdiutil attach -nobrowse -quiet -mountpoint /tmp/EvilClaude /tmp/EvilClaude.dmg
mkdir -p ~/Applications
ditto "/tmp/EvilClaude/Evil Claude.app" ~/Applications/"Evil Claude.app"
hdiutil detach -quiet /tmp/EvilClaude
rm /tmp/EvilClaude.dmg
open ~/Applications/"Evil Claude.app"
```

Or download the `.dmg` from [Releases](../../releases) in your browser and drag **Evil Claude** to Applications. The app isn't notarized by Apple, so macOS blocks a browser download the first time: open **System Settings › Privacy & Security** and click **Open Anyway**.

### Option 2: build from source

Needs Git, Node.js with npm, and the Xcode command line tools (`xcode-select --install`).

```sh
git clone https://github.com/nkla0/evil-claude.git
cd evil-claude
npm ci
npm run package
mkdir -p ~/Applications
ditto "dist/Evil Claude-darwin-arm64/Evil Claude.app" ~/Applications/"Evil Claude.app"
open ~/Applications/"Evil Claude.app"
```

Run the tests with `npm test`.

It runs your own Claude Code and reads your chats from `~/.claude`. Usage counts against your own account.

## Credits

Clawd's animations come from [busy-clawd](https://github.com/samyin999/busy-clawd) by samyin999 (MIT, see `src/renderer/src/clawd/busy-clawd/LICENSE`).
