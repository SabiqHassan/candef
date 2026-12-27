/**
 * Starts the lead-search MCP server on standard input and output (mcp/README.md).
 * CANDEF_LEADS: a folder or web address with the leads files; default the public site.
 */
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { leadsServer, loadLeadsFrom } from "./leads";

const source = process.env.CANDEF_LEADS || "https://sabiqhassan.github.io/candef/data/research/";
await leadsServer(() => loadLeadsFrom(source)).connect(new StdioServerTransport());
