# AGENTS.md — grist-mcp

## Project Overview

MCP (Model Context Protocol) server that wraps the Grist REST API, enabling LLMs to build and manage Grist applications. TypeScript/Node, no external HTTP dependencies (uses built-in `fetch`).

## Source Structure

```
src/
  index.ts            # Entry point — server creation, transport setup (stdio + HTTP)
  grist-client.ts     # REST API client (fetch-based, all Grist API methods)
  schema-format.ts    # Converts Grist column metadata to Python-class schema format
  metadata.ts         # Resolves human-readable names to internal ref IDs via SQL
  tools.ts            # 13 data-layer MCP tools (documents, schema, records, SQL)
  ui-tools.ts         # 6 UI MCP tools (pages, widgets, layouts, linking)
  resources.ts        # 2 MCP resources (schema, column-types reference)
  prompts.ts          # 2 MCP prompts (create_application, write_formula)
  test-integration.ts # Integration tests using MCP Client SDK
```

## Architecture

### Tool Registration Pattern

Tools are registered via `server.tool(name, description, zodSchema, handler)`. Each tool:
- Uses a Zod schema for input validation
- Resolves `doc_id` via arg or `GRIST_DOC_ID` env var
- Returns `{ content: [{ type: "text", text: "..." }] }`

### Data-layer tools (`tools.ts`)
Thin wrappers around `GristClient` methods. Each tool maps directly to one REST API call.

### UI tools (`ui-tools.ts`)
More complex — use `GristMetadataResolver` to map names to internal ref IDs, then construct `UserAction` arrays applied via `/api/docs/:docId/apply`. The `create_page` tool orchestrates multiple sequential UserActions (CreateViewSection for each widget, then batch UpdateRecord for titles/linking/layout).

### Metadata resolution (`metadata.ts`)
`GristMetadataResolver` runs two SQL queries against `_grist_*` tables to build in-memory maps of tables, columns, views, and sections. This allows tools to accept human-readable names (e.g. "Companies", "CRM Dashboard") and translate them to integer ref IDs that Grist's UserActions require.

### Schema format (`schema-format.ts`)
Reimplements the logic from `grist-core/sandbox/grist/formula_prompt.py` in TypeScript. Converts Grist column metadata into Python class definitions — the format proven most effective for LLMs working with Grist schemas.

## Code Conventions

- TypeScript strict mode, ES2022 target, NodeNext module resolution
- ESM (`"type": "module"` in package.json) — all imports use `.js` extension
- Double quotes, 2-space indentation, semicolons required
- No external HTTP dependencies — uses Node's built-in `fetch` (Node 22+)
- Private fields prefixed with underscore (`_baseUrl`, `_tables`)
- Errors thrown as `GristApiError` with HTTP status, statusText, and detail

## Adding a New Tool

1. Choose the right file: `tools.ts` for data/schema tools, `ui-tools.ts` for UI tools
2. Add a `server.tool()` call with name, description, Zod schema, and async handler
3. If calling a new API endpoint, add the method to `GristClient` in `grist-client.ts`
4. If the tool needs to resolve names to refs, use `GristMetadataResolver`
5. Add test coverage in `test-integration.ts`

## Adding a New Resource

Add a `server.resource()` call in `resources.ts`. Use `ResourceTemplate` for dynamic URIs with parameters, or a static string URI for fixed resources.

## Testing

Integration tests use `@modelcontextprotocol/sdk/client` with `StdioClientTransport` to connect to the server as a real MCP client. Tests require a running Grist instance.

```bash
GRIST_API_URL=http://localhost:8484 GRIST_API_KEY=key node dist/test-integration.js
```

The test creates a document, exercises all tools, and cleans up. Assertions use a simple pass/fail counter pattern — check the test file for the `assert` helper.

## Key Grist Concepts

- **UserActions**: The fundamental mutation primitive — arrays like `["CreateViewSection", tableRef, viewRef, "record", null, "TableId"]`. Applied via `POST /api/docs/:docId/apply`.
- **Metadata tables**: `_grist_Tables`, `_grist_Tables_column`, `_grist_Views`, `_grist_Views_section`, `_grist_Pages` — internal tables that define the document's structure and UI.
- **Widget types**: `record` (grid), `single` (card), `detail` (card list), `chart`, `form`, `custom` — stored as `parentKey` on `_grist_Views_section`.
- **Layout**: Recursive `BoxSpec` JSON on `_grist_Views.layoutSpec` — `{"children": [{"leaf": sectionRef}, {"leaf": sectionRef}]}`.
- **Linking**: `linkSrcSectionRef`, `linkSrcColRef`, `linkTargetColRef` on `_grist_Views_section`.
