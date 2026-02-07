/**
 * MCP prompt definitions for the Grist MCP server.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

export function registerPrompts(server: McpServer): void {

  // ─── Create Application Prompt ────────────────────────────────────

  server.prompt(
    "create_application",
    "Guide for creating a complete Grist application from a use-case description.",
    { use_case: z.string().describe("Description of the application to build (e.g. 'CRM for a small business')") },
    ({ use_case }) => ({
      messages: [{
        role: "user",
        content: {
          type: "text",
          text: `You are building a Grist application for the following use case:

**${use_case}**

Follow these steps to create the application:

1. **Design the schema**: Think about what tables are needed, their columns, types, and relationships. Consider:
   - What entities exist? (e.g., Contacts, Companies, Deals for a CRM)
   - What are the relationships? (Use Ref/RefList columns for foreign keys)
   - What choice fields are needed? (Use Choice type with widgetOptions)
   - What formulas would be useful? (Computed columns, summaries, lookups)

2. **Create the tables**: Use the \`create_tables\` tool to create all tables at once with their columns. For reference columns (Ref/RefList), create the referenced table first, or create all tables with basic columns first and add references after.

3. **Add sample data**: Use \`add_records\` to populate each table with realistic sample data (5-10 rows per table). For Ref columns, use the row ID (integer) of the referenced record.

4. **Add formulas**: Use \`modify_columns\` to add any computed columns with Python formulas. Formulas use \`$column_name\` syntax to reference columns and \`Table.lookupRecords()\` for cross-table queries.

5. **Verify**: Use \`describe_document\` to review the final schema and \`get_records\` to verify the data looks correct.

Important Grist conventions:
- Column IDs should use underscores (e.g., \`First_Name\`), not spaces
- Reference columns store row IDs (integers), not display values
- Choice columns need widgetOptions: \`{"choices": ["Option1", "Option2"]}\`
- Formulas are Python: \`$Column\` accesses the current row, \`Table.lookupRecords(Col=val)\` for lookups
- Use \`SUM(Table.lookupRecords(Key=$id).Amount)\` for aggregation across tables

Start by designing the schema, then create everything.`,
        },
      }],
    })
  );

  // ─── Write Formula Prompt ─────────────────────────────────────────

  server.prompt(
    "write_formula",
    "Guide for writing a Grist formula for a specific column.",
    {
      doc_id: z.string().optional().describe("Document ID (uses GRIST_DOC_ID if not set)"),
      table: z.string().describe("Table the formula column belongs to"),
      column: z.string().describe("Column name for the formula"),
      description: z.string().describe("What the formula should compute"),
    },
    ({ doc_id, table, column, description }) => ({
      messages: [{
        role: "user",
        content: {
          type: "text",
          text: `Write a Grist formula for column \`${column}\` in table \`${table}\`${doc_id ? ` (document: ${doc_id})` : ""}.

**What it should do:** ${description}

Steps:
1. First, use \`describe_document\`${doc_id ? ` with doc_id="${doc_id}"` : ""} to see the full schema
2. Write the formula using Grist's Python formula syntax
3. Apply it using \`modify_columns\` on table \`${table}\`, setting column \`${column}\` with isFormula=true and the formula string

Grist formula reference:
- \`$Column_Name\` — access a column in the current row
- \`$Ref_Column.Field\` — follow a reference and access a field
- \`Table.lookupRecords(Column=value)\` — find records in another table
- \`Table.lookupOne(Column=value)\` — find one record
- \`SUM(Table.lookupRecords(Key=$id).Amount)\` — aggregate across tables
- \`len(Table.lookupRecords(Key=$id))\` — count related records
- Standard Python: \`datetime\`, \`math\`, string methods, list comprehensions
- \`CONTAINS(value)\` — for filtering ChoiceList/RefList columns
- Formulas are pure functions — no side effects, no modifying data`,
        },
      }],
    })
  );
}
