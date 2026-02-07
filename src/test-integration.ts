/**
 * Integration test for grist-mcp server.
 *
 * Usage:
 *   GRIST_API_URL=http://localhost:8484 GRIST_API_KEY=your-key npx tsx test-integration.ts
 *
 * Or after build:
 *   GRIST_API_URL=http://localhost:8484 GRIST_API_KEY=your-key node dist/test-integration.js
 */

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));

let passed = 0;
let failed = 0;

function assert(label: string, condition: boolean, detail?: string) {
  if (condition) {
    console.log(`  PASS: ${label}`);
    passed++;
  } else {
    console.log(`  FAIL: ${label}${detail ? ` (${detail})` : ""}`);
    failed++;
  }
}

function assertContains(label: string, text: string, needle: string) {
  assert(label, text.includes(needle), `expected "${needle}" in: ${text.slice(0, 120)}`);
}

async function callTool(client: Client, name: string, args: Record<string, unknown> = {}): Promise<string> {
  const result = await client.callTool({ name, arguments: args });
  const texts = (result.content as Array<{ type: string; text: string }>)
    .filter(c => c.type === "text")
    .map(c => c.text);
  const text = texts.join("\n");
  if (result.isError) {
    throw new Error(`Tool ${name} returned error: ${text}`);
  }
  return text;
}

async function main() {
  const apiUrl = process.env.GRIST_API_URL;
  const apiKey = process.env.GRIST_API_KEY;
  if (!apiUrl || !apiKey) {
    console.error("Set GRIST_API_URL and GRIST_API_KEY environment variables.");
    process.exit(1);
  }

  // Start the MCP server as a child process
  const serverPath = join(__dirname, "index.js");
  const transport = new StdioClientTransport({
    command: "node",
    args: [serverPath],
    env: { ...process.env, GRIST_API_URL: apiUrl, GRIST_API_KEY: apiKey } as Record<string, string>,
  });

  const client = new Client({ name: "test-client", version: "1.0.0" });
  await client.connect(transport);

  console.log("=== Grist MCP Server Integration Tests ===");
  console.log(`Server: ${apiUrl}`);
  console.log("");

  // ─── Test 1: list tools ───────────────────────────────────────────
  console.log("Test 1: list tools");
  const toolsResult = await client.listTools();
  const toolNames = toolsResult.tools.map(t => t.name);
  assert("has 19 tools", toolNames.length === 19, `got ${toolNames.length}`);
  assert("has create_tables", toolNames.includes("create_tables"));
  assert("has create_page", toolNames.includes("create_page"));
  assert("has describe_document", toolNames.includes("describe_document"));

  // ─── Test 2: list resources ───────────────────────────────────────
  console.log("\nTest 2: list resources");
  const resourcesResult = await client.listResourceTemplates();
  assert("has resource templates", resourcesResult.resourceTemplates.length >= 1);

  // ─── Test 3: list prompts ────────────────────────────────────────
  console.log("\nTest 3: list prompts");
  const promptsResult = await client.listPrompts();
  const promptNames = promptsResult.prompts.map(p => p.name);
  assert("has create_application prompt", promptNames.includes("create_application"));
  assert("has write_formula prompt", promptNames.includes("write_formula"));

  // ─── Test 4: list_documents ───────────────────────────────────────
  console.log("\nTest 4: list_documents");
  const docsText = await callTool(client, "list_documents", { org_id: 0 });
  const workspaces = JSON.parse(docsText);
  assert("returns workspace array", Array.isArray(workspaces) && workspaces.length > 0);
  const wsId = workspaces[0].id as number;
  console.log(`  Workspace ID: ${wsId}`);

  // ─── Test 5: create_document ──────────────────────────────────────
  console.log("\nTest 5: create_document");
  const createDocText = await callTool(client, "create_document", {
    workspace_id: wsId,
    name: "MCP Integration Test",
  });
  assertContains("returns doc ID", createDocText, "Document created with ID:");
  const docId = createDocText.split(": ")[1].trim();
  console.log(`  Document ID: ${docId}`);

  // ─── Test 6: create_tables ────────────────────────────────────────
  console.log("\nTest 6: create_tables");
  const createTablesText = await callTool(client, "create_tables", {
    doc_id: docId,
    tables: [
      {
        id: "Companies",
        columns: [
          { id: "Name", fields: { type: "Text" } },
          { id: "Industry", fields: { type: "Choice", widgetOptions: '{"choices": ["Tech", "Finance", "Healthcare"]}' } },
        ],
      },
      {
        id: "Contacts",
        columns: [
          { id: "Full_Name", fields: { type: "Text" } },
          { id: "Email", fields: { type: "Text" } },
          { id: "Company", fields: { type: "Ref:Companies" } },
        ],
      },
    ],
  });
  const tablesResult = JSON.parse(createTablesText);
  assert("Companies table created", tablesResult.tables?.[0]?.id === "Companies",
    `got: ${tablesResult.tables?.[0]?.id}`);
  assert("Contacts table created", tablesResult.tables?.[1]?.id === "Contacts",
    `got: ${tablesResult.tables?.[1]?.id}`);

  // ─── Test 7: describe_document ────────────────────────────────────
  console.log("\nTest 7: describe_document");
  const schemaText = await callTool(client, "describe_document", { doc_id: docId });
  assertContains("schema has Companies class", schemaText, "class Companies:");
  assertContains("schema has Contacts class", schemaText, "class Contacts:");
  assertContains("schema has Name: str", schemaText, "Name: str");
  assertContains("schema has Company: Companies (Ref)", schemaText, "Company: Companies");
  assertContains("schema has Industry as Literal", schemaText, "Literal");

  // ─── Test 8: add_records ──────────────────────────────────────────
  console.log("\nTest 8: add_records");
  await callTool(client, "add_records", {
    doc_id: docId,
    table_id: "Companies",
    records: [
      { fields: { Name: "Acme Corp", Industry: "Tech" } },
      { fields: { Name: "Global Bank", Industry: "Finance" } },
      { fields: { Name: "MedCo", Industry: "Healthcare" } },
    ],
  });
  assert("added companies without error", true);

  await callTool(client, "add_records", {
    doc_id: docId,
    table_id: "Contacts",
    records: [
      { fields: { Full_Name: "Alice Smith", Email: "alice@acme.com", Company: 1 } },
      { fields: { Full_Name: "Bob Jones", Email: "bob@globalbank.com", Company: 2 } },
      { fields: { Full_Name: "Carol Lee", Email: "carol@acme.com", Company: 1 } },
    ],
  });
  assert("added contacts without error", true);

  // ─── Test 9: get_records ──────────────────────────────────────────
  console.log("\nTest 9: get_records");
  const companiesText = await callTool(client, "get_records", {
    doc_id: docId,
    table_id: "Companies",
  });
  assertContains("Companies has Acme Corp", companiesText, "Acme Corp");
  assertContains("Companies has Global Bank", companiesText, "Global Bank");

  // With filter
  const filteredText = await callTool(client, "get_records", {
    doc_id: docId,
    table_id: "Contacts",
    filter: { Company: [1] },
  });
  assertContains("filtered to Acme contacts (Alice)", filteredText, "Alice Smith");
  assertContains("filtered to Acme contacts (Carol)", filteredText, "Carol Lee");
  assert("filter excludes Bob", !filteredText.includes("Bob Jones"));

  // With sort
  const sortedText = await callTool(client, "get_records", {
    doc_id: docId,
    table_id: "Contacts",
    sort: "-Full_Name",
    limit: 2,
  });
  assertContains("sorted results has Carol", sortedText, "Carol Lee");

  // ─── Test 10: update_records ──────────────────────────────────────
  console.log("\nTest 10: update_records");
  await callTool(client, "update_records", {
    doc_id: docId,
    table_id: "Companies",
    records: [{ id: 1, fields: { Name: "Acme Corporation" } }],
  });
  const updatedText = await callTool(client, "get_records", {
    doc_id: docId,
    table_id: "Companies",
    filter: { id: [1] },
  });
  assertContains("record updated", updatedText, "Acme Corporation");

  // ─── Test 11: add_columns (formula) ───────────────────────────────
  console.log("\nTest 11: add_columns (formula)");
  await callTool(client, "add_columns", {
    doc_id: docId,
    table_id: "Companies",
    columns: [{
      id: "Contact_Count",
      fields: {
        type: "Int",
        isFormula: true,
        formula: "len(Contacts.lookupRecords(Company=$id))",
      },
    }],
  });
  assert("formula column added", true);

  const formulaText = await callTool(client, "get_records", {
    doc_id: docId,
    table_id: "Companies",
  });
  assertContains("Acme has 2 contacts", formulaText, '"Contact_Count": 2');
  assertContains("Global Bank has 1 contact", formulaText, '"Contact_Count": 1');

  // ─── Test 12: modify_columns ──────────────────────────────────────
  console.log("\nTest 12: modify_columns");
  await callTool(client, "modify_columns", {
    doc_id: docId,
    table_id: "Contacts",
    columns: [{
      id: "Email",
      fields: { description: "Primary email address" },
    }],
  });
  assert("column modified without error", true);

  // ─── Test 13: run_sql ─────────────────────────────────────────────
  console.log("\nTest 13: run_sql");
  const sqlText = await callTool(client, "run_sql", {
    doc_id: docId,
    sql: "SELECT c.Full_Name, co.Name as Company FROM Contacts c JOIN Companies co ON c.Company = co.id ORDER BY c.Full_Name",
  });
  assertContains("SQL join returns Alice", sqlText, "Alice Smith");
  assertContains("SQL join returns company name", sqlText, "Acme Corporation");

  // ─── Test 14: create_page (UI) ────────────────────────────────────
  console.log("\nTest 14: create_page");
  const pageText = await callTool(client, "create_page", {
    doc_id: docId,
    name: "CRM Dashboard",
    widgets: [
      { table_id: "Companies", type: "grid", title: "Companies" },
      { table_id: "Contacts", type: "grid", title: "Contacts", link_to: "Companies", link_column: "Company" },
    ],
    layout: "side_by_side",
  });
  assertContains("page name in response", pageText, "CRM Dashboard");
  const pageResult = JSON.parse(pageText);
  assert("page has viewRef", typeof pageResult.viewRef === "number");
  assert("page has 2 widgets", pageResult.widgets?.length === 2);

  // ─── Test 15: add_widget_to_page ──────────────────────────────────
  console.log("\nTest 15: add_widget_to_page");
  const addWidgetText = await callTool(client, "add_widget_to_page", {
    doc_id: docId,
    page_name: "CRM Dashboard",
    table_id: "Contacts",
    type: "chart",
    title: "Contacts Chart",
    chart_type: "pie",
  });
  assertContains("chart widget added", addWidgetText, "Contacts Chart");

  // ─── Test 16: rename_page ─────────────────────────────────────────
  console.log("\nTest 16: rename_page");
  const renameText = await callTool(client, "rename_page", {
    doc_id: docId,
    old_name: "CRM Dashboard",
    new_name: "CRM Overview",
  });
  assertContains("page renamed", renameText, "CRM Overview");

  // ─── Test 17: link_widgets ────────────────────────────────────────
  console.log("\nTest 17: link_widgets");
  // Link the chart to the Companies grid
  const linkText = await callTool(client, "link_widgets", {
    doc_id: docId,
    page_name: "CRM Overview",
    source_widget: "Companies",
    target_widget: "Contacts Chart",
  });
  assertContains("widgets linked", linkText, "Linked");

  // ─── Test 18: configure_page_layout ───────────────────────────────
  console.log("\nTest 18: configure_page_layout");
  const layoutText = await callTool(client, "configure_page_layout", {
    doc_id: docId,
    page_name: "CRM Overview",
    layout: "left_panel",
  });
  assertContains("layout updated", layoutText, "left_panel");

  // ─── Test 19: create_summary_table ────────────────────────────────
  console.log("\nTest 19: create_summary_table");
  const summaryText = await callTool(client, "create_summary_table", {
    doc_id: docId,
    table_id: "Companies",
    group_by: ["Industry"],
    title: "Companies by Industry",
  });
  assertContains("summary created", summaryText, "Industry");
  const summaryResult = JSON.parse(summaryText);
  assert("summary has viewRef", typeof summaryResult.viewRef === "number");

  // ─── Test 20: delete_records ──────────────────────────────────────
  console.log("\nTest 20: delete_records");
  await callTool(client, "delete_records", {
    doc_id: docId,
    table_id: "Contacts",
    record_ids: [3],
  });
  const afterDeleteText = await callTool(client, "get_records", {
    doc_id: docId,
    table_id: "Contacts",
  });
  assert("Carol deleted", !afterDeleteText.includes("Carol Lee"));
  assertContains("Alice still exists", afterDeleteText, "Alice Smith");

  // ─── Test 21: apply_user_actions ──────────────────────────────────
  console.log("\nTest 21: apply_user_actions");
  await callTool(client, "apply_user_actions", {
    doc_id: docId,
    actions: [["RenameTable", "Companies", "Organizations"]],
  });
  const renamedSchema = await callTool(client, "describe_document", { doc_id: docId });
  assertContains("table renamed", renamedSchema, "class Organizations:");
  assert("old name gone", !renamedSchema.includes("class Companies:"));

  // ─── Test 22: schema resource ─────────────────────────────────────
  console.log("\nTest 22: schema resource");
  const resourceResult = await client.readResource({
    uri: `grist://docs/${docId}/schema`,
  });
  const resourceText = (resourceResult.contents[0] as { text: string }).text;
  assertContains("resource has Organizations", resourceText, "class Organizations:");
  assertContains("resource has Contacts", resourceText, "class Contacts:");

  // ─── Test 23: column-types resource ───────────────────────────────
  console.log("\nTest 23: column-types resource");
  const typesResult = await client.readResource({
    uri: "grist://column-types",
  });
  const typesText = (typesResult.contents[0] as { text: string }).text;
  assertContains("has column types reference", typesText, "Grist Column Types");
  assertContains("documents Ref type", typesText, "Ref:TableId");

  // ─── Test 24: prompts ─────────────────────────────────────────────
  console.log("\nTest 24: prompts");
  const createAppPrompt = await client.getPrompt({
    name: "create_application",
    arguments: { use_case: "project management" },
  });
  assert("create_application prompt returns messages", createAppPrompt.messages.length > 0);
  const promptText = (createAppPrompt.messages[0].content as { type: string; text: string }).text;
  assertContains("prompt includes use case", promptText, "project management");

  // ─── Cleanup ──────────────────────────────────────────────────────
  await client.close();

  // ─── Summary ──────────────────────────────────────────────────────
  console.log("\n=== Results ===");
  console.log(`  Passed: ${passed}`);
  console.log(`  Failed: ${failed}`);
  console.log("");

  if (failed > 0) {
    console.log("SOME TESTS FAILED");
    process.exit(1);
  } else {
    console.log("ALL TESTS PASSED");
  }
}

main().catch((err) => {
  console.error("Test error:", err);
  process.exit(1);
});
