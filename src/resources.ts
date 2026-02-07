/**
 * MCP resource definitions for the Grist MCP server.
 */

import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { GristClient } from "./grist-client.js";
import { buildDocumentSchema } from "./tools.js";
import { formatDocumentSchema } from "./schema-format.js";

export function registerResources(server: McpServer, client: GristClient): void {

  // ─── Document Schema Resource ─────────────────────────────────────

  server.resource(
    "doc-schema",
    new ResourceTemplate("grist://docs/{docId}/schema", { list: undefined }),
    {
      description:
        "Full schema of a Grist document, formatted as Python class definitions. " +
        "Shows all tables, columns, and their types.",
      mimeType: "text/x-python",
    },
    async (uri, { docId }) => {
      const id = Array.isArray(docId) ? docId[0] : docId;
      const schemas = await buildDocumentSchema(client, id);
      const formatted = formatDocumentSchema(schemas);
      return {
        contents: [{
          uri: uri.href,
          mimeType: "text/x-python",
          text: formatted,
        }],
      };
    }
  );

  // ─── Column Types Reference Resource ──────────────────────────────

  server.resource(
    "column-types",
    "grist://column-types",
    {
      description: "Reference documentation for all Grist column types.",
      mimeType: "text/markdown",
    },
    async (uri) => ({
      contents: [{
        uri: uri.href,
        mimeType: "text/markdown",
        text: COLUMN_TYPES_REFERENCE,
      }],
    })
  );
}

const COLUMN_TYPES_REFERENCE = `# Grist Column Types Reference

## Basic Types

| Type | Description | Python Type | Example Values |
|------|-------------|-------------|----------------|
| \`Text\` | Plain text string | \`str\` | \`"Hello"\`, \`""\` |
| \`Numeric\` | Floating-point number | \`float\` | \`3.14\`, \`-100.5\` |
| \`Int\` | Integer number | \`int\` | \`42\`, \`0\`, \`-7\` |
| \`Bool\` | Boolean true/false | \`bool\` | \`True\`, \`False\` |

## Date/Time Types

| Type | Description | Python Type | API Value |
|------|-------------|-------------|-----------|
| \`Date\` | Date without time | \`datetime.date\` | Unix timestamp (seconds) |
| \`DateTime\` | Date with time | \`datetime.datetime\` | Unix timestamp (seconds) |

## Choice Types

| Type | Description | widgetOptions |
|------|-------------|---------------|
| \`Choice\` | Single selection from a list | \`{"choices": ["Option A", "Option B"]}\` |
| \`ChoiceList\` | Multiple selections | \`{"choices": ["Tag1", "Tag2", "Tag3"]}\` |

ChoiceList values are encoded as \`["L", "Tag1", "Tag2"]\` in the API.

## Reference Types

| Type | Description | Example |
|------|-------------|---------|
| \`Ref:TableId\` | Reference to a single row in another table | \`Ref:Companies\` — value is the row ID (integer) |
| \`RefList:TableId\` | Reference to multiple rows | \`RefList:Tags\` — value is \`["L", 1, 2, 3]\` |

## Special Types

| Type | Description |
|------|-------------|
| \`Attachments\` | File attachments |
| \`Any\` | Untyped — accepts any value |

## Widget Options

Widget options are stored as a JSON string. Common options:

\`\`\`json
// Choice/ChoiceList
{"choices": ["Active", "Inactive", "Pending"]}

// Numeric with currency
{"numMode": "currency", "currency": "USD"}

// Date format
{"dateFormat": "YYYY-MM-DD"}

// DateTime format
{"dateFormat": "YYYY-MM-DD", "timeFormat": "HH:mm:ss"}
\`\`\`

## Formula Columns

Formula columns use Python syntax with \`$column_name\` to reference other columns in the same row:

\`\`\`python
# Simple computed column
$First_Name + " " + $Last_Name

# Conditional
"Active" if $Balance > 0 else "Inactive"

# Lookup across tables
SUM(Orders.lookupRecords(Customer=$id).Amount)

# Date math
NOW() - $Created_Date
\`\`\`
`;
