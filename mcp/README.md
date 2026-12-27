# CANDEF leads: MCP server

Lets any AI app that speaks the [Model Context Protocol](https://modelcontextprotocol.io) search CANDEF's leads: companies in Canadian federal grants and contracts data with a defence, security or space link. The server only reads, needs no key, and uses the same data file and the same ranking code as the [Leads page](https://sabiqhassan.github.io/candef/leads).

**Every result is an unverified lead from public government data**, not a CANDEF record. Each one lists the government rows behind it with a link to the government's own page.

## Tools

| Tool           | What it does                                                                                                                                                |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `search_leads` | Searches by words, topic, province, department, programme, contract category, first appearance, first-time grant recipients or total value. Up to 25 leads. |
| `get_lead`     | One company by its key, with every government row stored for it (at most ten).                                                                              |

## Use it

After `npm ci` in this repository, for example in Claude Code:

```
claude mcp add candef-leads -- npx tsx <path to this repository>/mcp/server.ts
```

In an app with a JSON settings file:

```json
{
  "mcpServers": {
    "candef-leads": {
      "command": "npx",
      "args": ["tsx", "<path to this repository>/mcp/server.ts"]
    }
  }
}
```

Then ask, for example: "Which drone companies in BC or Alberta got their first federal grant in 2026?"

The server reads the public site's data. Set `CANDEF_LEADS` to a folder or web address to read other files, such as `public/data/research` after a local build.
