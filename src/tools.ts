/**
 * MCP tool definitions for the Grist MCP server.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { GristClient } from "./grist-client.js";
import { formatDocumentSchema, TableSchema } from "./schema-format.js";

/** Helper: resolve doc ID from args or env default. */
function resolveDocId(argDocId?: string): string {
  const docId = argDocId || process.env.GRIST_DOC_ID;
  if (!docId) {
    throw new Error(
      "No document ID provided. Either pass doc_id or set the GRIST_DOC_ID environment variable."
    );
  }
  return docId;
}

/** Helper: format tool result as text content. */
function text(content: string) {
  return { content: [{ type: "text" as const, text: content }] };
}

/** Helper: format tool result as JSON content. */
function json(data: unknown) {
  return text(JSON.stringify(data, null, 2));
}

/** Build the full document schema (used by describe_document tool and schema resource). */
export async function buildDocumentSchema(client: GristClient, docId: string): Promise<TableSchema[]> {
  const tables = await client.listTables(docId);
  const schemas: TableSchema[] = [];
  for (const table of tables) {
    if (table.id.startsWith("_grist")) { continue; }
    const columns = await client.listColumns(docId, table.id);
    schemas.push({ tableId: table.id, columns });
  }
  return schemas;
}

export function registerTools(server: McpServer, client: GristClient): void {
  // ─── Document Tools ───────────────────────────────────────────────

  server.tool(
    "list_documents",
    "List all workspaces and documents accessible to the current user. " +
    "Use org_id=0 for the user's personal org.",
    {
      org_id: z.union([z.number(), z.string()]).default(0)
        .describe("Organization ID or 'current'. Defaults to 0 (personal org)."),
    },
    async ({ org_id }) => {
      const workspaces = await client.listWorkspaces(org_id);
      return json(workspaces);
    }
  );

  server.tool(
    "create_document",
    "Create a new empty Grist document in a workspace.",
    {
      workspace_id: z.number().describe("Workspace ID to create the document in"),
      name: z.string().describe("Name for the new document"),
    },
    async ({ workspace_id, name }) => {
      const docId = await client.createDocument(workspace_id, name);
      return text(`Document created with ID: ${docId}`);
    }
  );

  server.tool(
    "describe_document",
    "Get the full schema of a Grist document — all tables, columns, and their types — " +
    "formatted as Python class definitions. This is the best way to understand a document's structure.",
    {
      doc_id: z.string().optional().describe("Document ID (uses GRIST_DOC_ID env var if not set)"),
    },
    async ({ doc_id }) => {
      const docId = resolveDocId(doc_id);
      const schemas = await buildDocumentSchema(client, docId);
      const formatted = formatDocumentSchema(schemas);
      return text(formatted);
    }
  );

  // ─── Schema Tools ─────────────────────────────────────────────────

  server.tool(
    "create_tables",
    "Create one or more new tables with typed columns. Grist will automatically create " +
    "associated views and pages. Column types: Text, Numeric, Int, Bool, Date, DateTime, " +
    "Choice, ChoiceList, Ref:<TableId>, RefList:<TableId>.",
    {
      doc_id: z.string().optional().describe("Document ID"),
      tables: z.array(z.object({
        id: z.string().optional().describe("Table name (auto-generated if omitted)"),
        columns: z.array(z.object({
          id: z.string().describe("Column name"),
          fields: z.object({
            type: z.string().optional()
              .describe("Column type: Text, Numeric, Int, Bool, Date, DateTime, Choice, ChoiceList, Ref:<Table>, RefList:<Table>"),
            label: z.string().optional().describe("Display label for the column"),
            isFormula: z.boolean().optional().describe("Whether this is a formula column"),
            formula: z.string().optional().describe("Python formula (use $col_name to access columns)"),
            description: z.string().optional().describe("Column description"),
            widgetOptions: z.string().optional()
              .describe('JSON string of widget options, e.g. \'{"choices":["A","B","C"]}\' for Choice columns'),
          }).optional(),
        })).describe("Column definitions"),
      })).describe("Tables to create"),
    },
    async ({ doc_id, tables }) => {
      const docId = resolveDocId(doc_id);
      const result = await client.createTables(docId, tables);
      return json(result);
    }
  );

  server.tool(
    "add_columns",
    "Add new columns to an existing table.",
    {
      doc_id: z.string().optional().describe("Document ID"),
      table_id: z.string().describe("Table to add columns to"),
      columns: z.array(z.object({
        id: z.string().optional().describe("Column name"),
        fields: z.object({
          type: z.string().optional().describe("Column type"),
          label: z.string().optional().describe("Display label"),
          isFormula: z.boolean().optional(),
          formula: z.string().optional().describe("Python formula"),
          description: z.string().optional(),
          widgetOptions: z.string().optional(),
        }).optional(),
      })).describe("Columns to add"),
    },
    async ({ doc_id, table_id, columns }) => {
      const docId = resolveDocId(doc_id);
      const result = await client.addColumns(docId, table_id, columns);
      return json(result);
    }
  );

  server.tool(
    "modify_columns",
    "Modify existing columns — change type, add/update formulas, rename, etc.",
    {
      doc_id: z.string().optional().describe("Document ID"),
      table_id: z.string().describe("Table containing the columns"),
      columns: z.array(z.object({
        id: z.string().describe("Column ID to modify"),
        fields: z.object({
          type: z.string().optional().describe("New column type"),
          label: z.string().optional().describe("New display label"),
          isFormula: z.boolean().optional(),
          formula: z.string().optional().describe("Python formula"),
          description: z.string().optional(),
          widgetOptions: z.string().optional(),
        }).optional(),
      })).describe("Column modifications"),
    },
    async ({ doc_id, table_id, columns }) => {
      const docId = resolveDocId(doc_id);
      await client.modifyColumns(docId, table_id, columns);
      return text(`Modified ${columns.length} column(s) in ${table_id}.`);
    }
  );

  server.tool(
    "delete_columns",
    "Delete a column from a table.",
    {
      doc_id: z.string().optional().describe("Document ID"),
      table_id: z.string().describe("Table containing the column"),
      col_id: z.string().describe("Column ID to delete"),
    },
    async ({ doc_id, table_id, col_id }) => {
      const docId = resolveDocId(doc_id);
      await client.deleteColumn(docId, table_id, col_id);
      return text(`Deleted column ${col_id} from ${table_id}.`);
    }
  );

  // ─── Data Tools ───────────────────────────────────────────────────

  server.tool(
    "get_records",
    "Read records from a table, with optional filtering, sorting, and limit.",
    {
      doc_id: z.string().optional().describe("Document ID"),
      table_id: z.string().describe("Table to read from"),
      sort: z.string().optional().describe("Comma-separated column names, prefix with - for descending (e.g. '-Date,Name')"),
      limit: z.number().optional().describe("Maximum number of records to return"),
      filter: z.record(z.array(z.union([z.string(), z.number(), z.boolean(), z.null()])))
        .optional()
        .describe("Filter object: {column_name: [allowed_values]}"),
    },
    async ({ doc_id, table_id, sort, limit, filter }) => {
      const docId = resolveDocId(doc_id);
      const records = await client.getRecords(docId, table_id, { sort, limit, filter });
      return json({ records });
    }
  );

  server.tool(
    "add_records",
    "Add new records (rows) to a table. Each record is an object mapping column names to values.",
    {
      doc_id: z.string().optional().describe("Document ID"),
      table_id: z.string().describe("Table to add records to"),
      records: z.array(z.object({
        fields: z.record(z.any()).describe("Column values for this record"),
      })).describe("Records to add"),
    },
    async ({ doc_id, table_id, records }) => {
      const docId = resolveDocId(doc_id);
      const result = await client.addRecords(docId, table_id, records);
      return json(result);
    }
  );

  server.tool(
    "update_records",
    "Update existing records by ID. Each record must include 'id' and 'fields' to update.",
    {
      doc_id: z.string().optional().describe("Document ID"),
      table_id: z.string().describe("Table containing the records"),
      records: z.array(z.object({
        id: z.number().describe("Row ID to update"),
        fields: z.record(z.any()).describe("Column values to update"),
      })).describe("Records to update"),
    },
    async ({ doc_id, table_id, records }) => {
      const docId = resolveDocId(doc_id);
      await client.updateRecords(docId, table_id, records);
      return text(`Updated ${records.length} record(s) in ${table_id}.`);
    }
  );

  server.tool(
    "delete_records",
    "Delete records from a table by their row IDs.",
    {
      doc_id: z.string().optional().describe("Document ID"),
      table_id: z.string().describe("Table to delete from"),
      record_ids: z.array(z.number()).describe("Row IDs to delete"),
    },
    async ({ doc_id, table_id, record_ids }) => {
      const docId = resolveDocId(doc_id);
      await client.deleteRecords(docId, table_id, record_ids);
      return text(`Deleted ${record_ids.length} record(s) from ${table_id}.`);
    }
  );

  // ─── Power Tools ──────────────────────────────────────────────────

  server.tool(
    "run_sql",
    "Execute a read-only SQL query against the document's SQLite database. " +
    "Useful for analysis, aggregation, and joins across tables.",
    {
      doc_id: z.string().optional().describe("Document ID"),
      sql: z.string().describe("SQL query (SELECT only)"),
      args: z.array(z.any()).optional().describe("Positional query parameters"),
    },
    async ({ doc_id, sql, args }) => {
      const docId = resolveDocId(doc_id);
      const result = await client.runSql(docId, sql, args);
      return json(result);
    }
  );

  server.tool(
    "apply_user_actions",
    "Apply raw Grist UserActions for operations not covered by other tools. " +
    "Actions are arrays like [\"AddTable\", \"Name\", [{id: \"Col\", type: \"Text\"}]]. " +
    "Use sparingly — prefer the higher-level tools when possible.",
    {
      doc_id: z.string().optional().describe("Document ID"),
      actions: z.array(z.array(z.any())).describe(
        'UserActions to apply. Examples: ' +
        '["RenameTable", "OldName", "NewName"], ' +
        '["RenameColumn", "Table", "OldCol", "NewCol"], ' +
        '["AddColumn", "Table", "Col", {"type": "Text"}]'
      ),
    },
    async ({ doc_id, actions }) => {
      const docId = resolveDocId(doc_id);
      const result = await client.applyUserActions(docId, actions);
      return json(result);
    }
  );
}
