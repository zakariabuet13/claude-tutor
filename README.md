# Tutor app

A local web app with a lesson pane and a live teacher agent side by side. The teacher is the `claude` CLI in headless stream-json mode, so it runs on your Claude subscription login: the app strips `ANTHROPIC_API_KEY` / `ANTHROPIC_AUTH_TOKEN` from the child environment and never passes `--bare`. Each session's `system/init` event is checked: anything other than `apiKeySource: none` shows a warning in the chat.

Lessons are authored by the `/tutor` skill (`~/.claude/skills/tutor/`), or from the dashboard's **Create next lesson** button.

## Run

```sh
npm install
npm link                      # installs the `tutor` command
tutor D:\Learning\cybersecurity            # or: cd into a workspace and run `tutor`
tutor --detach                # background; log in .tutor/server.log
tutor --port 5000 --no-open
tutor --lan                   # also reachable from phones etc. on your network
npm test
```

One instance per workspace: running `tutor` again just opens the browser on the running one. Without `--lan` the server listens on `127.0.0.1` only (default port 4317, falls back to a free one).

## LAN access (`--lan`)

`tutor --lan` also listens on your network and prints links like `http://192.168.1.20:4317/app/?key=…`. Open one on the other device once; it stores the key in a cookie (30 days) and drops it from the address bar. This PC needs no key on `127.0.0.1`. If the tutor is already running without `--lan`, stop it first.

Security:

- Plain HTTP: traffic, including the key, is readable on the network. Trusted home network only; never port-forward it.
- Anyone with the link can drive the tutor: spend your subscription's usage, and have it read and write files in the workspace.
- Revoke: delete `<workspace>/.tutor/lan-key` and restart. A new key is generated.

Windows firewall (admin PowerShell; the network must be set to **Private**):

```powershell
New-NetFirewallRule -DisplayName "Tutor app" -Direction Inbound -Protocol TCP -LocalPort 4317 -Action Allow -Profile Private -RemoteAddress LocalSubnet
```

The rule covers port 4317 only; if that was busy and another port was picked, free it and restart.

## Layout

| Path | Role |
| --- | --- |
| `bin/tutor.js` | CLI: single-instance check, `--detach`, opens the browser |
| `server/index.js` | HTTP (UI, workspace files, vendor libs), WebSocket bridge, internal tool API |
| `server/lan.js` | `--lan`: accepted Host names, access key and cookie |
| `server/chats.js` | One `claude` process per active chat (max 3 live), transcripts, event queueing, resume |
| `server/claude-session.js` | Spawns `claude -p --input-format stream-json …`, parses events, interrupt |
| `server/mcp-tutor.js` | MCP server (stdio, spawned by claude) exposing `show_section`, `show_widget`, `record_evidence`, `set_mastery`, `schedule_review`, `get_progress` |
| `server/context.js` | Context preamble for new sessions (mission, notes, glossary, learning records, progress, lesson text) |
| `server/progress.js` | `.tutor/progress.json` store + SM-2 spaced repetition |
| `server/lessons.js` | Lesson discovery, `lesson-meta` parsing, `lessons/` watcher |
| `server/events.js` | Widget events → `[event] …` lines; decides react-now vs batch |
| `public/` | UI (vanilla ES modules, no build) |
| `widgets/` | Widget library + lesson stylesheet; copied into `<workspace>/assets/tutor/` on start so lessons also work from `file://` |

## Per-workspace state (`<workspace>/.tutor/`)

`progress.json` (objectives, evidence, review schedule), `sessions.json` (chat → claude session id for `--resume`), `settings.json` (model, effort, auto-react), `chats/<chatId>.jsonl` (transcripts; **New chat** archives them), `server.json`, `server.log`, `lan-key` (with `--lan`; the key also appears in `server.json` and `server.log`).

Chat ids: a lesson id, `_general` (dashboard), `_review`, `_author`.

## Notes

- The tutor's tools: `Read, Write, Edit, Glob, Grep, WebSearch, WebFetch` + the tutor MCP. No shell. File writes are auto-accepted inside the workspace only.
- The persona and authoring prompts are composed from the skill files at each session start, so editing `TUTOR-PERSONA.md` applies to the next new chat (resumed sessions keep their recorded system prompt; use **New chat**).
- Sessions also appear in Claude Code's `/resume` list for the workspace, named `tutor: <chatId>`.
- Lesson-first: in lesson chats the lesson pane leads. The tutor steps in only on a wrong answer, submitted work, or a question; it re-explains that one concept, verifies with a question or two, then hands back to the lesson. It walks section by section only when asked (**Teach me this**). The rule is appended to the persona by `server/index.js` (new chats) and repeated on each triggered event by `server/events.js` (also reaches resumed chats).
- Chat side: the ⇆ button in the header moves the chat to the left or right of the lesson (saved per browser).
- Theme: the ◐/☀/☾ button in the header cycles Auto (follows the OS) → Light → Dark. It is saved per browser and applied to the app, the lesson pane, chat widgets, code highlighting and Mermaid diagrams. Lessons opened standalone follow the OS.
- Usage-limit errors show a banner with the reset time; the header meter shows the 5-hour and weekly windows from the CLI's rate-limit events.
