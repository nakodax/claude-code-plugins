# NakodaX plugins for Claude Code

## NakodaX Governor

Records each prompt typed in Claude Code in Governor's audit logs, and scans each tool call's input and result, and Claude's reply, for personal data and secrets. Monitor mode: it never blocks or delays anything. Prompts, tool data (file contents, command output, database results) and replies are sent to the Governor app whose key is entered, so let the developers using it know.

Needs Node 18 or later.

### Install

In Claude Code:

```
/plugin marketplace add nakodax/claude-code-plugins
/plugin install nakodax-governor@nakodax
```

Claude Code asks for the Governor API key. Use the key of an app created with the **Claude Code developer** profile.

### Install for a whole team

Add this to the project's `.claude/settings.json` (or to managed settings). Every developer who opens the project gets the plugin, and Claude Code asks each one for the key.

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
