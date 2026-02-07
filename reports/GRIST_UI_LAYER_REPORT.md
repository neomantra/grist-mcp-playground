# Grist UI Layer: Programmatic Control for LLM-Driven Application Building

## Executive Summary

Grist's UI is fully defined in metadata tables (`_grist_Views`, `_grist_Views_section`, `_grist_Views_section_field`, `_grist_Pages`) and is **entirely controllable via UserActions** through the REST API's `/apply` endpoint. This means an MCP server can build complete, multi-widget application interfaces — not just the data layer.

When tables are created via API, Grist auto-generates a basic grid page. But production-quality Grist apps use **multi-widget pages** with linked widgets, charts, card views, forms, and summary tables — all of which can be created programmatically.

**Current gap:** Our MCP server has `apply_user_actions` as an escape hatch, but no dedicated UI tools. An LLM can technically build full UIs today, but must construct raw UserAction arrays with correct metadata table IDs — fragile and verbose.

**Recommendation:** Add 5-6 high-level MCP tools that abstract the UI manipulation UserActions into LLM-friendly interfaces.

---

## 1. How Grist's UI Layer Works

### The Metadata Table Hierarchy

```
_grist_Pages          → Navigation (left sidebar)
  └─ viewRef ──────────→ _grist_Views          → A page
                           └─ layoutSpec        → Widget arrangement (JSON box model)
                           └─ sections ─────────→ _grist_Views_section    → A widget on the page
                                                    ├─ parentKey           → Widget type
                                                    ├─ tableRef            → Which table it shows
                                                    ├─ chartType           → Chart config
                                                    ├─ linkSrcSectionRef   → Master-detail linking
                                                    ├─ options             → Widget-specific JSON
                                                    └─ fields ─────────────→ _grist_Views_section_field
                                                                              ├─ colRef      → Which column
                                                                              ├─ width       → Column width
                                                                              └─ widgetOptions → Display config
```

### Widget Types (`parentKey` values)

| `parentKey` | Widget | Description |
|-------------|--------|-------------|
| `"record"` | Grid | Spreadsheet-style table view (default) |
| `"single"` | Card | Single record detail view |
| `"detail"` | Card List | Scrollable list of record cards |
| `"chart"` | Chart | Bar, line, pie, area, scatter, kaplan-meier |
| `"form"` | Form | Data entry form (can be published) |
| `"custom"` | Custom Widget | External HTML/JS widget loaded via URL |
| `"custom.calendar"` | Calendar | Built-in calendar custom widget |

### Chart Types (`chartType` values)

`"bar"`, `"line"`, `"pie"`, `"area"`, `"scatter"`, `"kaplan-meier"`, `"donut"`

### Chart Options (JSON in `options` field)

```json
{
  "multiseries": false,
  "stacked": false,
  "invertYAxis": false,
  "logYAxis": false,
  "lineConnectGaps": true,
  "lineMarkers": false,
  "donutHoleSize": 0.5,
  "showTotal": true,
  "orientation": "v",
  "aggregate": false,
  "textSize": 12
}
```

---

## 2. The Layout System

Page layout is controlled by the `layoutSpec` field on `_grist_Views` — a recursive JSON box model.

### Box Model (`BoxSpec`)

```typescript
interface BoxSpec {
  leaf?: number;         // Section ref ID (terminal node = a widget)
  size?: number;         // Relative size (pixels or proportional)
  children?: BoxSpec[];  // Child boxes for splitting
  collapsed?: BoxSpec[]; // Minimized sections
}
```

### Layout Examples

**Single widget (default):**
```json
{"leaf": 1}
```

**Two widgets stacked vertically:**
```json
{
  "children": [
    {"leaf": 1},
    {"leaf": 2}
  ]
}
```

**Side-by-side (grid left, detail right):**
```json
{
  "children": [
    {"leaf": 1},
    {"leaf": 2}
  ]
}
```

Note: The first level of `children` splits **horizontally** (side by side). Nested `children` alternate direction. So to get a 2-column layout with the right column split into top/bottom:

```json
{
  "children": [
    {"leaf": 1},
    {
      "children": [
        {"leaf": 2},
        {"leaf": 3}
      ]
    }
  ]
}
```

**Dashboard layout (2x2 grid):**
```json
{
  "children": [
    {
      "children": [
        {"leaf": 1},
        {"leaf": 2}
      ]
    },
    {
      "children": [
        {"leaf": 3},
        {"leaf": 4}
      ]
    }
  ]
}
```

---

## 3. Widget Linking (Master-Detail)

Widget linking is the core interaction model in Grist apps. Selecting a record in one widget filters another.

### How It Works

Three fields on `_grist_Views_section`:

| Field | Type | Purpose |
|-------|------|---------|
| `linkSrcSectionRef` | `Ref:_grist_Views_section` | The source widget (drives the filter) |
| `linkSrcColRef` | `Ref:_grist_Tables_column` | Column in source table (0 = use cursor/row selection) |
| `linkTargetColRef` | `Ref:_grist_Tables_column` | Column in this widget's table to filter by (0 = same-table cursor) |

### Common Linking Patterns

**Cursor linking (same table):** Selecting a row in a grid highlights the same record in a card view.
```
linkSrcSectionRef = grid_section_id
linkSrcColRef = 0
linkTargetColRef = 0
```

**Reference linking:** Selecting a Company in a grid filters the Contacts grid to show only contacts at that company.
```
linkSrcSectionRef = companies_grid_section_id
linkSrcColRef = 0                              // use cursor (selected Company row ID)
linkTargetColRef = contacts_company_col_ref     // Contacts.Company (Ref:Companies column)
```

**Reverse reference linking:** Selecting a Contact shows their Orders.
```
linkSrcSectionRef = contacts_grid_section_id
linkSrcColRef = contacts_id_col_ref            // source provides Contact ID
linkTargetColRef = orders_contact_col_ref       // Orders.Contact ref column
```

### Constraints

- Charts **cannot** be link sources (they can only be link targets)
- No cycles allowed (except same-table cursor links)
- Custom widgets can be link sources if `allowSelectBy` is configured

---

## 4. Summary / Pivot Tables

Summary tables group data by one or more columns and auto-generate aggregate formulas.

### Creation

```python
CreateViewSection(
  table_ref,                    # Source table ref ID
  view_ref,                     # 0 = new page, or existing view ID
  "record",                     # Widget type (can also be "chart")
  [col_ref_1, col_ref_2],      # Columns to group by
  table_id                      # Source table string ID
)
```

### What Grist Does Automatically

- Creates a backing `{TableId}_summary_{Col1}_{Col2}` table
- Copies group-by columns from the source
- Adds a `count` formula column (`len($group)`)
- Adds a special `group` column (`RefList` back to source rows)
- Non-group-by columns become formula columns that aggregate over `$group`

### Example

Grouping `Orders` by `Status`:
- Creates `Orders_summary_Status` table
- Columns: `Status` (group-by), `count` (formula: `len($group)`), plus any aggregate formulas you add

---

## 5. Forms

Forms provide a data-entry interface that can be shared publicly.

### Creation

```python
CreateViewSection(table_ref, view_ref, "form", None, table_id)
```

### Configuration

- Form field layout controlled by `layoutSpec` on the section (not the view)
- Cannot include Attachment columns or formula columns
- Limited to first 9 fields by default
- Can be published via `shareOptions` on the section

### Publishing

```python
UpdateRecord("_grist_Views_section", section_id, {
  "shareOptions": '{"publish": true, "form": true}'
})
```

Published forms are accessible at `GET /api/docs/:docId/forms/:shareId`.

---

## 6. Custom Widgets

Custom widgets load external HTML/JS via URL, communicating with Grist through a widget API.

### Configuration

```python
UpdateRecord("_grist_Views_section", section_id, {
  "parentKey": "custom",
  "options": '{"customView": {"pluginId": "...", "sectionId": "...", "url": "https://..."}}'
})
```

### Built-in Custom Widgets

Grist ships with several: Calendar, Markdown editor, Map, Notepad, JupyterLite, Invoice template, Print labels, and more. These are listed in a widget manifest.

### Access Levels

- `"none"` — no data access
- `"read table"` — read-only access to mapped columns
- `"full"` — full document access

---

## 7. UserActions for UI Manipulation (Complete Reference)

All UI operations go through `POST /api/docs/:docId/apply` with UserAction arrays.

### Creating Views / Pages

```python
# Create a new page with a grid widget for an existing table
["CreateViewSection", table_ref, 0, "record", None, "TableId"]
# Returns: {"tableRef": N, "viewRef": N, "sectionRef": N}

# The viewRef is automatically added to _grist_Pages
```

### Adding Widgets to Existing Pages

```python
# Add a chart widget to an existing page
["CreateViewSection", table_ref, existing_view_ref, "chart", None, "TableId"]
# Returns: {"tableRef": N, "viewRef": existing_view_ref, "sectionRef": N}
```

### Configuring Widgets

```python
# Set chart type
["UpdateRecord", "_grist_Views_section", section_ref, {"chartType": "bar"}]

# Set widget title
["UpdateRecord", "_grist_Views_section", section_ref, {"title": "Revenue by Month"}]

# Set widget options (chart options, etc.)
["UpdateRecord", "_grist_Views_section", section_ref, {"options": "{\"stacked\": true}"}]
```

### Setting Up Widget Linking

```python
# Link a details widget to a grid (master-detail)
["UpdateRecord", "_grist_Views_section", detail_section_ref, {
  "linkSrcSectionRef": grid_section_ref,
  "linkSrcColRef": 0,
  "linkTargetColRef": 0
}]
```

### Configuring Page Layout

```python
# Set side-by-side layout for a page with two widgets
["UpdateRecord", "_grist_Views", view_ref, {
  "layoutSpec": "{\"children\": [{\"leaf\": SECTION_1}, {\"leaf\": SECTION_2}]}"
}]
```

### Creating Summary Tables

```python
# Create a summary of Orders grouped by Status and Category
["CreateViewSection", orders_table_ref, 0, "record", [status_col_ref, category_col_ref], "Orders"]
```

### Renaming Pages

```python
["UpdateRecord", "_grist_Views", view_ref, {"name": "Dashboard"}]
```

### Removing Widgets / Pages

```python
["RemoveRecord", "_grist_Views_section", section_ref]  # Remove a widget
["RemoveRecord", "_grist_Views", view_ref]              # Remove a page
```

### Configuring Field Display

```python
# Set column width in a specific widget
["UpdateRecord", "_grist_Views_section_field", field_ref, {"width": 200}]

# Set field widget options (e.g., date format)
["UpdateRecord", "_grist_Views_section_field", field_ref, {
  "widgetOptions": "{\"dateFormat\": \"YYYY-MM-DD\"}"
}]
```

---

## 8. What's Possible vs. What's Not

### Fully Programmable (via UserActions)

- Create/delete pages
- Add any widget type to any page (grid, card, chart, form, custom, detail)
- Configure widget linking (master-detail, reference-based, cursor-based)
- Set page layouts (side-by-side, stacked, nested grids)
- Change chart types and options
- Create summary/pivot tables with custom group-by columns
- Rename pages and widget titles
- Configure column widths and display options per widget
- Set filters and sorts per widget
- Publish forms

### Requires Manual ID Resolution

The main challenge for LLMs: UserActions reference metadata row IDs (integers), not human-readable names. To link widget A to widget B, you need the `sectionRef` IDs returned from `CreateViewSection`. To group by a column, you need the `colRef` from `_grist_Tables_column`.

**Solution:** The MCP server should track these IDs from creation responses and expose them through higher-level tools that accept human-readable names.

### Cannot Be Automated

- Loading custom widgets from arbitrary URLs (requires UI trust dialog)
- Custom widget internal configuration (widget-specific, varies per widget)
- Advanced form styling (CSS/theme control limited)
- Drag-and-drop field reordering within a widget (UI gesture only; same effect achievable via `parentPos` updates)

---

## 9. Recommended MCP Tools for UI Control

### Tool: `create_page`

Create a new page with one or more widgets, with layout and linking configured in one call.

```typescript
{
  doc_id?: string,
  name: string,                          // Page name
  widgets: [{
    table_id: string,                    // Which table to show
    type: "grid" | "card" | "card_list" | "chart" | "form",
    title?: string,                      // Widget title
    chart_type?: string,                 // For chart widgets
    chart_options?: object,              // Chart configuration
    group_by?: string[],                 // Column names for summary tables
    link_to?: string,                    // Link to another widget (by table_id or index)
    link_column?: string,               // Specific column for reference linking
  }],
  layout?: "tabs" | "side_by_side" | "stacked" | "grid_2x2",
}
```

**Example LLM call:**
```json
{
  "name": "CRM Dashboard",
  "widgets": [
    {"table_id": "Companies", "type": "grid", "title": "Companies"},
    {"table_id": "Contacts", "type": "grid", "title": "Contacts", "link_to": "Companies", "link_column": "Company"},
    {"table_id": "Deals", "type": "chart", "chart_type": "bar", "title": "Deal Pipeline", "group_by": ["Stage"]}
  ],
  "layout": "side_by_side"
}
```

### Tool: `add_widget_to_page`

Add a widget to an existing page.

```typescript
{
  doc_id?: string,
  page_name: string,                     // Existing page name
  table_id: string,
  type: "grid" | "card" | "card_list" | "chart" | "form",
  title?: string,
  chart_type?: string,
  link_to_widget?: string,               // Title of existing widget to link to
  link_column?: string,
}
```

### Tool: `link_widgets`

Set up master-detail linking between two widgets on the same page.

```typescript
{
  doc_id?: string,
  page_name: string,
  source_widget: string,     // Title or index of source widget
  target_widget: string,     // Title or index of target widget
  link_column?: string,      // Column name for reference linking (omit for cursor linking)
}
```

### Tool: `configure_page_layout`

Rearrange widgets on a page.

```typescript
{
  doc_id?: string,
  page_name: string,
  layout: "stacked" | "side_by_side" | "left_panel" | "right_panel" | "grid_2x2",
  // OR
  custom_layout?: BoxSpec,   // Raw layoutSpec for advanced layouts
}
```

### Tool: `rename_page`

```typescript
{
  doc_id?: string,
  old_name: string,
  new_name: string,
}
```

### Tool: `create_summary_table`

Create a grouped/pivot view of a table.

```typescript
{
  doc_id?: string,
  table_id: string,
  group_by: string[],        // Column names to group by
  widget_type?: "grid" | "chart",
  chart_type?: string,
  page_name?: string,        // Add to existing page, or create new
}
```

---

## 10. Implementation Strategy

### Phase 1: ID Resolution Layer

The biggest challenge is mapping human-readable names (table IDs, column names, page names, widget titles) to internal metadata ref IDs. Build an internal resolution layer:

```typescript
class GristMetadataResolver {
  // Cache metadata for a document
  async loadMetadata(docId: string): Promise<void>

  // Resolve names to refs
  getTableRef(tableId: string): number
  getColumnRef(tableId: string, colId: string): number
  getViewRefByName(pageName: string): number
  getSectionRefs(viewRef: number): SectionInfo[]
}
```

This uses `run_sql` or `get_records` on `_grist_Tables`, `_grist_Tables_column`, `_grist_Views`, `_grist_Views_section` to build the lookup maps.

### Phase 2: High-Level UI Tools

Implement the 5-6 tools described above, using the metadata resolver + `apply_user_actions` internally.

### Phase 3: Smart Defaults

Make the tools intelligent about common patterns:
- When creating a page with a grid + card for the same table, auto-link them by cursor
- When adding a widget for a table that has a Ref column to another table already on the page, suggest linking
- When creating a chart from a summary table, auto-set reasonable chart options

---

## 11. Key Files Reference

| File | What It Contains |
|------|------------------|
| `app/common/schema.ts` | `_grist_Views`, `_grist_Views_section`, `_grist_Views_section_field`, `_grist_Pages` schemas |
| `sandbox/grist/useractions.py` | `CreateViewSection`, `AddView`, `UpdateSummaryViewSection` implementations |
| `app/client/lib/BoxSpec.ts` | `BoxSpec` interface — the layout JSON format |
| `app/common/widgetTypes.ts` | Widget type constants and `IWidgetType` definitions |
| `app/common/LinkNode.ts` | Widget linking logic and validation |
| `app/client/models/entities/ViewSectionRec.ts` | View section model with chart options, form config |
| `app/common/CustomWidget.ts` | `ICustomWidget` interface and access levels |
| `app/server/lib/DocApi.ts` | REST API endpoints (all UI via `/apply`) |
