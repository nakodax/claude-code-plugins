# NakodaX plugins for Claude Code

## NakodaX Governor

Records each prompt typed in Claude Code in Governor's audit logs, and scans each tool call's input and result, and Claude's reply, for personal data and secrets. Monitor mode: it never blocks or delays anything. Prompts, tool data (file contents, command output, database results) and replies are sent to the Governor app chosen at sign-in, so let the developers using it know.

Needs Node 18 or later.

### Install

In Claude Code:

```
/plugin marketplace add nakodax/claude-code-plugins
/plugin install nakodax-governor@nakodax
```

Then start a Claude Code session. The first time, the browser opens the Governor sign-in page: sign in, choose the app that keeps the records (a new **Claude Code agent** is recommended) and click **Allow**. Recording starts with the next prompt.

### Update from an earlier version

Run `/plugin marketplace update nakodax`, then restart Claude Code. Since 0.4.0 an API key entered earlier is no longer used: sign in once when the browser opens. Since 0.5.0 the plugin reads no Claude Code transcripts, so a prompt missed while Governor was unreachable is not sent later.

### Install for a whole team

Add this to the project's `.claude/settings.json` (or to managed settings). Every developer who opens the project gets the plugin and signs in once.

```json
{
  "extraKnownMarketplaces": {
    "nakodax": { "source": { "source": "github", "repo": "nakodax/claude-code-plugins" } }
  },
  "enabledPlugins": { "nakodax-governor@nakodax": true }
}
```

### Nothing in the audit logs?

Read `~/.governor/claude-code/connector.log`. It names the session, the prompt id and the error type, never the prompt text.
