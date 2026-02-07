# LLM-Assisted Grist Application Creation: Research Report

## Executive Summary

There are **three viable approaches** for LLMs to assist in creating Grist applications, each with different tradeoffs. This report analyzes the Grist internals, existing AI features, MCP ecosystem, and recommends a strategy.

| Approach | Fidelity | Complexity | Best For |
|----------|----------|------------|----------|
| **MCP Server over REST API** | High | Medium | Interactive vibe coding with Claude/ChatGPT |
| **Direct SQLite generation** | Highest | High | Offline/batch document creation |
| **DocSchemaImport format** | High | Low | LLM-generated schema with built-in tooling |

**Recommendation**: Start with an MCP server wrapping the REST API. It's the fastest path to usable vibe coding, can work with any running Grist instance, and Grist's existing AI assistant architecture proves the schema-prompt approach works.

---

## 1. The Grist Document Format (Ground Truth)

### What's Inside a .grist File

A `.grist` file is a **SQLite database** containing ~20 metadata tables and user data tables. The full schema is defined in `app/server/lib/initialDocSql.ts` (auto-generated from `app/common/schema.ts`).

#### Core Metadata Tables

| Table | Purpose | Key Columns |
|-------|---------|-------------|
| `_grist_DocInfo` | Document metadata | `schemaVersion` (currently 45), `timezone`, `documentSettings` |
| `_grist_Tables` | Table registry | `tableId`, `primaryViewId`, `rawViewSectionRef`, `recordCardViewSectionRef` |
| `_grist_Tables_column` | Column definitions | `parentId` (tableRef), `colId`, `type`, `formula`, `isFormula`, `label`, `widgetOptions`, `visibleCol`, `displayCol` |
| `_grist_Views` | View (page) definitions | `name`, `type` (`raw_data`), `layoutSpec` |
| `_grist_Views_section` | Widget sections within views | `tableRef`, `parentId` (viewRef), `parentKey` (`record`/`single`/`chart`/`custom`/`form`), `sortColRefs`, `linkSrcSectionRef`, `linkSrcColRef`, `linkTargetColRef` |
| `_grist_Views_section_field` | Fields within sections | `parentId` (sectionRef), `colRef`, `width`, `widgetOptions`, `filter` |
| `_grist_Pages` | Page ordering | `viewRef`, `indentation`, `pagePos` |
| `_grist_TabBar` | Tab bar ordering | `viewRef`, `tabPos` |
| `_grist_ACLRules` | Access control rules | `resource`, `permissions`, `aclFormula`, `permissionsText` |
| `_grist_ACLResources` | ACL resources | `tableId`, `colIds` |
| `_grist_ACLPrincipals` | ACL groups | `type`, `groupName` (Owners/Admins/Editors/Viewers) |
| `_grist_Triggers` | Webhook triggers | `tableRef`, `eventTypes`, `actions`, `enabled` |
| `_grist_Attachments` | File attachments | `fileIdent`, `fileName`, `fileType`, `fileSize` |
| `_grist_Cells` | Cell-level comments | `tableRef`, `colRef`, `rowId`, `content` |
| `_grist_Shares` | Share links | `linkId`, `options` |
| `_grist_Filters` | Saved filters | `viewSectionRef`, `colRef`, `filter`, `pinned` |

#### Column Types (`GristType`)

```
Text, Numeric, Int, Bool, Date, DateTime, Choice, ChoiceList,
Ref:{TableId}, RefList:{TableId}, Attachments, Any, Blob,
Id, ManualSortPos, PositionNumber
```

#### Data Tables

Each user table (e.g., `Table1`) becomes its own SQLite table with:
- `id INTEGER PRIMARY KEY`
- `manualSort NUMERIC DEFAULT 1e999` (drag-and-drop ordering)
- User columns stored as `BLOB DEFAULT NULL`

#### Example: Minimal Document with One Table

From `initialDocSql.ts`, a document with `Table1` (columns A, B, C) requires:
- 1 row in `_grist_Tables` (id=1, tableId='Table1', primaryViewId=1)
- 4 rows in `_grist_Tables_column` (manualSort + A + B + C, each with parentId=1)
- 1 row in `_grist_Views` (id=1, name='Table1', type='raw_data')
- 3 rows in `_grist_Views_section` (primary view section + raw data section + record card section)
- 9 rows in `_grist_Views_section_field` (3 columns x 3 sections)
- 1 row in `_grist_TabBar`, 1 row in `_grist_Pages`
- Default ACL rows (4 principal groups + 1 rule + 1 resource)

**Key insight**: Creating a valid Grist document from scratch requires correctly populating 7+ interlinked metadata tables with consistent foreign key references. This is fragile for direct LLM generation but feasible with a structured approach.

---

## 2. Existing AI Features in Grist

### Formula Assistant V1 (Open Source, Production)

**Files**: `app/server/lib/OpenAIAssistantV1.ts`, `sandbox/grist/formula_prompt.py`

The V1 assistant generates Python formulas from natural language. Its key innovation is the **schema prompt format** -- it represents Grist tables as Python classes:

```python
class Contacts:
    Full_Name: str
    Email: str
    Company: Companies  # Reference columns become typed references
    Phone: str
    Created: datetime.date

class Companies:
    Name: str
    Industry: Literal['Technology', 'Finance', 'Healthcare']  # Choice columns
    Website: str
```

This format is **proven effective** -- it's been in production and tested with a formula dataset (`test/assistant/data/formula-dataset-index.csv`). The prompt includes constraints (pure function, no side effects, can't modify data).

**Configuration**: `ASSISTANT_API_KEY`, `ASSISTANT_MODEL` (default `gpt-4o-2024-08-06`), `ASSISTANT_CHAT_COMPLETION_ENDPOINT` (supports non-OpenAI providers).

### Assistant V2 Interface (Defined, Not Implemented in Core)

**File**: `app/server/lib/IAssistant.ts`

V2 is a significant evolution:
- **Document-level scope** (not just single formulas)
- **Tool calling**: Defines `OpenAIToolCall`, `OpenAITool` types
- **Applied actions**: Response includes `appliedActions?: ApplyUAResult[]` -- the assistant directly modifies the document
- **Confirmation gate**: `confirmationRequired?: boolean`
- **Structured output**: `structuredOutput?: boolean` option

V2 is **defined in open-source** but **implemented only in proprietary Grist** (the `stubs/app/client/widgets/AssistantPopup.ts` returns `null`). This shows Grist Labs is building exactly the agentic document manipulation capability we're researching.

### DocSchemaImport (Schema-First Creation)

**Files**: `app/common/DocSchemaImport.ts`, `app/common/DocSchemaImportTypes.ts`

This is a **built-in tool for creating tables from a schema description**:

```typescript
interface ImportSchema {
  tables: TableImportSchema[];
}

interface TableImportSchema {
  originalId: string;
  desiredGristId: string;
  columns: ColumnImportSchema[];
}

interface ColumnImportSchema {
  originalId: string;
  desiredGristId: string;
  type: GristType;
  isFormula?: boolean;
  formula?: FormulaTemplate;  // Supports placeholders for not-yet-known IDs
  label?: string;
  description?: string;
  ref?: TableRef | ColRef;
  widgetOptions?: Record<string, any>;
}
```

The `FormulaTemplate` system allows formulas with `[R0]`, `[R1]` placeholders that get resolved after tables are created -- solving the chicken-and-egg problem of cross-table references.

**Key insight**: This is essentially a "ground truth" serialization format designed for programmatic table creation. An LLM could generate `ImportSchema` JSON and Grist's existing `DocSchemaImportTool` handles all the metadata table bookkeeping.

---

## 3. The REST API Surface

Grist has a comprehensive REST API (`app/server/lib/DocApi.ts`, ~105KB) that covers everything needed for programmatic document creation.

### Schema Operations

| Endpoint | Method | Purpose |
|----------|--------|---------|
| `/api/docs/:docId/tables` | GET | List all tables |
| `/api/docs/:docId/tables` | POST | Create tables with columns |
| `/api/docs/:docId/tables` | PATCH | Rename/modify tables |
| `/api/docs/:docId/tables/:tableId/columns` | GET | List columns |
| `/api/docs/:docId/tables/:tableId/columns` | POST | Add columns |
| `/api/docs/:docId/tables/:tableId/columns` | PATCH | Modify columns |
| `/api/docs/:docId/tables/:tableId/columns/:colId` | DELETE | Delete column |

### Data Operations

| Endpoint | Method | Purpose |
|----------|--------|---------|
| `/api/docs/:docId/tables/:tableId/records` | GET | Read records (with filter, sort, limit) |
| `/api/docs/:docId/tables/:tableId/records` | POST | Add records |
| `/api/docs/:docId/tables/:tableId/records` | PATCH | Update records |
| `/api/docs/:docId/tables/:tableId/records` | PUT | Upsert records |
| `/api/docs/:docId/tables/:tableId/records/delete` | POST | Delete records |

### Power Operations

| Endpoint | Method | Purpose |
|----------|--------|---------|
| `/api/docs/:docId/apply` | POST | Apply raw UserActions (the fundamental primitive) |
| `/api/docs/:docId/sql` | POST | Execute read-only SQL queries |
| `/api/docs` | POST | Create new document |
| `/api/docs/:docId/download` | GET | Download .grist file |

### UserAction Types (for `/apply`)

```typescript
// Schema actions
["AddTable", "Contacts", [{id: "Name", type: "Text"}, {id: "Email", type: "Text"}]]
["RemoveTable", "Contacts"]
["RenameTable", "Contacts", "People"]
["AddColumn", "Contacts", "Phone", {type: "Text"}]
["ModifyColumn", "Contacts", "Status", {type: "Choice", widgetOptions: '{"choices":["Active","Inactive"]}'}]
["RemoveColumn", "Contacts", "OldField"]

// Data actions
["AddRecord", "Contacts", null, {Name: "Alice", Email: "alice@example.com"}]
["BulkAddRecord", "Contacts", [null, null], {Name: ["Alice", "Bob"], Email: ["a@x.com", "b@x.com"]}]
["UpdateRecord", "Contacts", 1, {Name: "Alice Smith"}]
["RemoveRecord", "Contacts", 1]
```

---

## 4. MCP Server Analysis

### Current State

There are **no existing MCP servers for Grist** -- not from Grist Labs, nor from the community. This is a greenfield opportunity.

### Comparable MCP Servers

| Server | Pattern | Relevance |
|--------|---------|-----------|
| **SQLite MCP** (official) | `read_query`, `write_query`, `create_table`, `list_tables`, `describe_table` | Direct inspiration, but Grist should use REST API not raw SQLite |
| **PostgreSQL MCP** (official) | Read-only `query`, schema as resource | Schema-as-resource pattern is applicable |
| **Notion MCP** | `create_database`, `query_database`, `create_database_item` | Closest functional analog to Grist |
| **Airtable MCP** | `list_bases`, `list_tables`, `list_records`, `create_records` | Almost identical hierarchy to Grist |
| **Google Sheets MCP** | Cell-range operations | Less relevant (Grist is record-oriented) |

### Recommended MCP Server Design

#### Tools

**Document management:**
- `list_documents` - Discovery
- `create_document` - New empty doc
- `describe_document` - Full schema dump (all tables, columns, types, formulas)

**Schema operations:**
- `create_tables` - Create tables with typed columns (the primary vibe-coding tool)
- `add_columns` - Add columns to existing tables
- `modify_columns` - Change column types, add formulas, rename
- `delete_column` - Remove a column

**Data operations:**
- `get_records` - Read with filtering/sorting
- `add_records` - Insert data
- `update_records` - Modify data
- `upsert_records` - Add-or-update
- `delete_records` - Remove rows

**Power tools:**
- `run_sql` - Read-only SQL for analysis
- `apply_actions` - Raw UserAction escape hatch

#### Resources

- `grist://docs/{docId}/schema` - Full schema in Python-class format (reusing the proven `formula_prompt.py` format)
- `grist://docs/{docId}/tables/{tableId}/sample` - First 5 rows of a table
- `grist://column-types` - Static documentation of all Grist types with examples

#### Prompts

- `create_application` - "Design a Grist app for {use_case}"
- `write_formula` - "Write a formula for {column} that {description}"
- `analyze_data` - "Answer {question} using data in {docId}"

---

## 5. Approach Comparison

### Approach A: MCP Server over REST API

**How it works**: An MCP server wraps Grist's REST API. LLMs interact through MCP tools to create/modify documents on a running Grist instance.

**Pros:**
- Works with any Grist instance (local or remote)
- Respects access control and permissions
- Formulas are evaluated by the real Python engine
- Views/sections are auto-created by Grist when tables are created via API
- Instant feedback loop (create table -> see it in browser)
- Can leverage existing schema prompt format

**Cons:**
- Requires a running Grist instance
- Network latency per operation
- Can't create documents fully offline

**Complexity**: Medium. The Grist API is well-structured and maps cleanly to MCP tools.

### Approach B: Direct SQLite Generation

**How it works**: LLM generates SQL statements (or a structured intermediate format) that creates a valid `.grist` SQLite file directly.

**Pros:**
- No running server needed
- Can generate complete documents offline
- Full control over every aspect of the document
- Could be used for bulk document generation

**Cons:**
- Must correctly populate 7+ interlinked metadata tables
- Must manage auto-incrementing IDs consistently across tables
- Views/sections/fields must be manually created (not auto-generated)
- No formula evaluation -- formulas stored as text, evaluated on first open
- Very fragile -- any inconsistency in metadata = corrupt document
- Schema version must match Grist's expectations (currently v45)

**Complexity**: High. The `initialDocSql.ts` file shows that even a single-table document requires ~40 INSERT statements across metadata tables.

### Approach C: DocSchemaImport Format

**How it works**: LLM generates an `ImportSchema` JSON object. Grist's built-in `DocSchemaImportTool` creates the tables, handling all metadata bookkeeping.

**Pros:**
- Uses Grist's own abstraction -- handles metadata tables automatically
- Supports formula templates with placeholder resolution
- Already exists in the codebase
- Lower cognitive load for the LLM (just tables + columns)
- Could be exposed as a single MCP tool

**Cons:**
- Only handles table/column creation -- not views, access rules, webhooks
- Not a public API (internal tool)
- Doesn't handle data population
- Would need to be combined with REST API for a complete solution

**Complexity**: Low for schema creation, but needs supplementation for a full solution.

---

## 6. Recommended Strategy

### Phase 1: MCP Server (Highest Impact, Fastest Path)

Build an MCP server with these priorities:

1. **`describe_document`** and **schema resource** - Use the Python-class format from `formula_prompt.py`
2. **`create_tables`** with typed columns - The core vibe-coding primitive
3. **`add_records`** for sample data population
4. **`modify_columns`** for adding formulas after table creation
5. **`run_sql`** for data analysis
6. **`create_application` prompt** - Template that guides the LLM through the full workflow

### Phase 2: Enhanced Schema Generation

Expose the `DocSchemaImport` format as an MCP tool:

1. LLM generates `ImportSchema` JSON (constrained type system, formula templates)
2. Single API call creates all tables with correct cross-references
3. Follow up with data population via `add_records`

### Phase 3: Direct SQLite for Offline/Batch

For advanced use cases (template generation, bulk creation):

1. Build a validated SQLite generator that handles metadata bookkeeping
2. LLM generates a high-level description, code generates the SQLite
3. Not for interactive use -- for CI/CD and template pipelines

### Key Design Principle

The schema-prompt format from `formula_prompt.py` is the **proven ground truth** for how LLMs should understand Grist documents. Any approach should reuse this format for context, regardless of which action mechanism is used.

```python
# This format works. The LLM understands it. Use it everywhere.
class Contacts:
    Full_Name: str
    Email: str
    Company: Companies
    Status: Literal['Active', 'Inactive', 'Lead']
    Created: datetime.date
    Revenue: float

    def Total_Revenue(rec) -> float:
        """Sum of all deal values for this contact"""
        return sum(Deals.lookupRecords(Contact=rec.id).Amount)
```

---

## 7. Key Files Reference

| File | What It Contains |
|------|-----------------|
| `app/server/lib/initialDocSql.ts` | Complete SQLite schema for empty documents |
| `app/common/schema.ts` | TypeScript schema definitions (source of truth) |
| `app/server/lib/DocApi.ts` | Full REST API (~105KB, all endpoints) |
| `app/common/DocActions.ts` | UserAction/DocAction type definitions |
| `app/plugin/GristData.ts` | GristType enum, CellValue types |
| `app/common/DocSchemaImport.ts` | Schema import tool (tables from JSON) |
| `app/common/DocSchemaImportTypes.ts` | ImportSchema type definitions |
| `sandbox/grist/formula_prompt.py` | Schema-to-prompt generator (proven LLM format) |
| `app/server/lib/OpenAIAssistantV1.ts` | Working AI assistant (prompt engineering, retry logic) |
| `app/server/lib/IAssistant.ts` | V2 interface (tool calling, structured output) |
| `app/common/Assistance.ts` | Request/response types for both V1 and V2 |
| `app/server/lib/runSQLQuery.ts` | SQL query safety constraints |
| `test/server/lib/DocApi.ts` | Comprehensive API usage examples |
