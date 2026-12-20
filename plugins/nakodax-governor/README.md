# NakodaX Governor for Claude Code

Keeps Claude Code work within your organization's rules. Governor checks each prompt against the regulations and policies your organization sets, scans tool calls and Claude's replies for personal data and secrets, and keeps a record of every check as evidence. Monitor mode: nothing is blocked or delayed.

You need a Governor account ([app.governorai.studio](https://app.governorai.studio)), as a member or an admin of your organization. Needs Node 18 or later.

## Install

From Claude's plugin directory, `/plugin install nakodax-governor@claude-plugins-official`. From NakodaX's own marketplace:

```
/plugin marketplace add nakodax/claude-code-plugins
/plugin install nakodax-governor@nakodax
```

Then start a Claude Code session. The first time, your browser opens Governor's sign-in page. Sign in, choose the app that keeps the records (ideally a Claude Code agent) and click **Allow**. Governor issues an API key for that app, in your name, and recording starts with the next prompt. Prompts typed before you click Allow are never sent.

## What the plugin sends, and where

Everything goes to one address, `https://api.governorai.studio`. The API key is sent with each call. Nothing is sent anywhere else.

| When | What is sent | Governor endpoint |
|---|---|---|
| You submit a prompt | The prompt text, the Claude session id and a prompt id | `/v3/evaluate` |
| Claude runs a tool | The tool's input and the tool's result (for example file contents, command output, database results), with the tool name and session id. Calls to Governor's own tools are left out: Governor records those itself | `/v3/scan` |
| Claude finishes a reply | The reply text and session id | `/v3/scan` |
| A session starts | A check that the saved key still works; no text is sent and nothing is recorded | `/v3/context/check` |
| A session starts | Prompts typed since you clicked Allow, from the last 30 days, that were not recorded earlier (Governor was unreachable, or the plugin was off), read from Claude Code's saved transcripts | `/v3/evaluate` |

Each call is kept in the audit record of the Governor app you connected, where that app's administrators can see it. Secrets found in the text are masked before the record is stored. Tell the people whose Claude Code work is recorded.

Choose an app in **monitor mode**, as a new Claude Code agent is. This version only records and never stops a prompt, so in an app in action mode a record can say BLOCK for a prompt that Claude received.

## What the plugin reads and writes on your computer

- **Reads** the hook input Claude Code passes to each hook (the prompt, the tool call, the reply), and, at session start, Claude Code's session transcripts (`~/.claude/projects`) to find prompts that were not recorded.
- **Writes** only to `~/.governor/claude-code`: a log of errors (no prompt text), lists of hashes of what was already sent, so nothing is sent twice, and `credentials.json`, the key the sign-in issued, readable by you only.
- **Sign-in**: before the first sign-in, a session start opens your browser at Governor's sign-in page and listens on `127.0.0.1`, on a random port, only until Governor sends the browser back with a one-time code. The key is fetched with that code and never appears in a URL, a log or the conversation.
- Reads no other files. Reads no credentials from the environment: the key comes from the sign-in. Runs no installs and changes no Claude Code settings.

## Governor tools

The plugin also adds Governor's connector, `https://api.governorai.studio/mcp`, with two read-only tools Claude may call when it chooses: **check_message** (checks text against the rules of your Governor app) and **scan_text** (finds personal data and secrets). They sign in with your Governor account, not the API key: run `/mcp`, choose the Governor server, then **Authenticate**, and pick the app that keeps the records. Only the text Claude passes to a tool is sent.

## Stop or remove

- Stop recording: in Governor, Profile, **Connected apps**, Disconnect. The key stops working at once, and the plugin deletes its copy. The next session opens the sign-in page again; to stop for good, uninstall the plugin. Prompts typed between disconnecting and signing in again are never sent.
- Turn the plugin off: `/plugin disable` with the plugin name, or remove it with `/plugin uninstall`.
- Records already made stay in Governor until deleted on request.

## Links

- Privacy Policy: [governorai.studio/privacy](https://governorai.studio/privacy)
- Terms of Service: [governorai.studio/terms](https://governorai.studio/terms)
- Setup guide: [governorai.studio/connect-claude](https://governorai.studio/connect-claude)
- Support: [support@governorai.studio](mailto:support@governorai.studio)

MIT licence.
