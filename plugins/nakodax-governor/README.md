# NakodaX Governor for Claude Code

Keeps Claude Code work within your organization's rules. Governor checks each prompt against the regulations and policies your organization sets, scans tool calls and Claude's replies for personal data and secrets, and keeps a record of every check as evidence. Monitor mode: nothing is blocked or delayed.

You need a Governor account ([app.governorai.studio](https://app.governorai.studio)) and the API key of a Governor app, ideally one created with the **Claude Code developer** profile. Needs Node 18 or later.

## Install

From Claude's plugin directory, `/plugin install nakodax-governor@claude-plugins-official`. From NakodaX's own marketplace:

```
/plugin marketplace add nakodax/claude-code-plugins
/plugin install nakodax-governor@nakodax
```

Claude Code asks for the Governor API key. To change it later, run `/plugin configure` with the same plugin name.

## What the plugin sends, and where

Everything goes to one address: the **Governor address** setting, `https://api.governorai.studio` unless you change it (only `https://`, or `http://localhost` for a Governor on your own machine). The API key is sent with each call. Nothing is sent anywhere else.

| When | What is sent | Governor endpoint |
|---|---|---|
| You submit a prompt | The prompt text, the Claude session id and a prompt id | `/v3/evaluate` |
| Claude runs a tool | The tool's input and the tool's result (for example file contents, command output, database results), with the tool name and session id | `/v3/scan` |
| Claude finishes a reply | The reply text and session id | `/v3/scan` |
| A session starts | Prompts from the last 30 days that were not recorded earlier (Governor was unreachable, or the plugin was off), read from Claude Code's saved transcripts | `/v3/evaluate` |

Each call is kept in the audit record of the Governor app whose key you entered, where that app's administrators can see it. Secrets found in the text are masked before the record is stored. Tell the people whose Claude Code work is recorded.

## What the plugin reads and writes on your computer

- **Reads** the hook input Claude Code passes to each hook (the prompt, the tool call, the reply), and, at session start, Claude Code's session transcripts (`~/.claude/projects`) to find prompts that were not recorded.
- **Writes** only to `~/.governor/claude-code`: a log of errors (no prompt text), and lists of hashes of what was already sent, so nothing is sent twice.
- Reads no other files. Reads no credentials from the environment: the API key comes only from the plugin settings. Runs no installs and changes no Claude Code settings.

## Governor tools

The plugin also adds Governor's connector, `https://api.governorai.studio/mcp`, with two read-only tools Claude may call when it chooses: **check_message** (checks text against the rules of your Governor app) and **scan_text** (finds personal data and secrets). They sign in with your Governor account, not the API key: run `/mcp`, choose the Governor server, then **Authenticate**, and pick the app that keeps the records. Only the text Claude passes to a tool is sent.

## Stop or remove

- Turn the plugin off: `/plugin disable` with the plugin name, or remove it with `/plugin uninstall`.
- End the tools' sign-in: in Governor, Profile, **Connected apps**, Disconnect.
- Records already made stay in Governor until deleted on request.

## Links

- Privacy Policy: [governorai.studio/privacy](https://governorai.studio/privacy)
- Terms of Service: [governorai.studio/terms](https://governorai.studio/terms)
- Setup guide: [governorai.studio/connect-claude](https://governorai.studio/connect-claude)
- Support: [support@governorai.studio](mailto:support@governorai.studio)

MIT licence.
