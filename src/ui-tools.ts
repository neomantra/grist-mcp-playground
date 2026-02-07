/**
 * MCP tools for Grist UI manipulation — pages, widgets, layouts, linking.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { GristClient, UserAction } from "./grist-client.js";
import { GristMetadataResolver } from "./metadata.js";

/** Map user-friendly widget type names to Grist parentKey values. */
const WIDGET_TYPE_MAP: Record<string, string> = {
  grid: "record",
  card: "single",
  card_list: "detail",
  chart: "chart",
  form: "form",
  custom: "custom",
};

const widgetTypeSchema = z.enum(["grid", "card", "card_list", "chart", "form", "custom"])
  .describe("Widget type: grid (spreadsheet), card (single record), card_list (scrollable cards), chart, form, custom");

function resolveDocId(argDocId?: string): string {
  const docId = argDocId || process.env.GRIST_DOC_ID;
  if (!docId) {
    throw new Error("No document ID provided. Either pass doc_id or set GRIST_DOC_ID.");
  }
  return docId;
}

function text(content: string) {
  return { content: [{ type: "text" as const, text: content }] };
}

function json(data: unknown) {
  return text(JSON.stringify(data, null, 2));
}

/** Build a layoutSpec from a preset name and section refs. */
function buildLayoutSpec(preset: string, sectionRefs: number[]): string {
  if (sectionRefs.length === 0) { return "{}"; }
  if (sectionRefs.length === 1) { return JSON.stringify({ leaf: sectionRefs[0] }); }

  const leaves = sectionRefs.map(ref => ({ leaf: ref }));

  switch (preset) {
    case "side_by_side":
      // Top-level children = horizontal split
      return JSON.stringify({ children: leaves });

    case "stacked":
      // Each widget in its own row: wrap pairs in vertical containers
      // Actually in Grist, top-level children create columns, nested children create rows.
      // For stacked, we want each widget to span full width.
      // A single column with nested children creates a vertical stack.
      return JSON.stringify({ children: [{ children: leaves }] });

    case "left_panel": {
      // Narrow left + wide right
      if (sectionRefs.length === 2) {
        return JSON.stringify({
          children: [
            { leaf: sectionRefs[0], size: 400 },
            { leaf: sectionRefs[1] },
          ],
        });
      }
      // Left panel + right side stacked
      return JSON.stringify({
        children: [
          { leaf: sectionRefs[0], size: 400 },
          { children: sectionRefs.slice(1).map(ref => ({ leaf: ref })) },
        ],
      });
    }

    case "grid_2x2": {
      // 2x2 grid layout (or best approximation)
      const half = Math.ceil(sectionRefs.length / 2);
      const topRow = sectionRefs.slice(0, half).map(ref => ({ leaf: ref }));
      const bottomRow = sectionRefs.slice(half).map(ref => ({ leaf: ref }));
      const children: object[] = [{ children: topRow }];
      if (bottomRow.length > 0) {
        children.push({ children: bottomRow });
      }
      // Outer children = columns, inner = rows. Swap for 2x2:
      // We want rows of columns, so outer = vertical, inner = horizontal
      return JSON.stringify({ children: [{ children }] });
    }

    default:
      return JSON.stringify({ children: leaves });
  }
}

interface CreateViewSectionResult {
  tableRef: number;
  viewRef: number;
  sectionRef: number;
}

export function registerUITools(server: McpServer, client: GristClient): void {

  // ─── create_page ──────────────────────────────────────────────────

  server.tool(
    "create_page",
    "Create a new page with one or more widgets (grid, card, chart, form, etc.). " +
    "Supports configuring layout and master-detail linking between widgets in a single call.",
    {
      doc_id: z.string().optional().describe("Document ID"),
      name: z.string().describe("Page name"),
      widgets: z.array(z.object({
        table_id: z.string().describe("Table to display in this widget"),
        type: widgetTypeSchema,
        title: z.string().optional().describe("Widget title (defaults to table name)"),
        chart_type: z.string().optional()
          .describe("Chart type: bar, line, pie, area, scatter, donut (only for chart widgets)"),
        chart_options: z.record(z.any()).optional()
          .describe("Chart options object (e.g. {stacked: true, orientation: 'h'})"),
        group_by: z.array(z.string()).optional()
          .describe("Column names to group by (creates a summary/pivot table)"),
        link_to: z.string().optional()
          .describe("Table ID or title of another widget on this page to link to (master-detail)"),
        link_column: z.string().optional()
          .describe("Column name in this widget's table for reference-based linking (e.g. a Ref column). " +
                    "Omit for cursor-based linking (same-table)."),
      })).min(1).describe("Widgets to place on this page"),
      layout: z.enum(["stacked", "side_by_side", "left_panel", "grid_2x2"]).optional()
        .describe("Layout preset for arranging widgets. Default: stacked"),
    },
    async ({ doc_id, name, widgets, layout }) => {
      const docId = resolveDocId(doc_id);
      const resolver = new GristMetadataResolver();
      await resolver.load(client, docId);

      const createdSections: Array<{ index: number; result: CreateViewSectionResult; widget: typeof widgets[0] }> = [];
      let viewRef = 0;

      // Create sections sequentially (each needs the viewRef from the first)
      for (let i = 0; i < widgets.length; i++) {
        const w = widgets[i];
        const tableRef = resolver.getTableRef(w.table_id);
        const parentKey = WIDGET_TYPE_MAP[w.type] || "record";
        const groupByRefs = w.group_by ? resolver.getColumnRefs(w.table_id, w.group_by) : null;

        const actions: UserAction[] = [
          ["CreateViewSection", tableRef, viewRef, parentKey, groupByRefs, w.table_id],
        ];

        const result = await client.applyUserActions(docId, actions);
        const sectionResult = result.retValues[0] as CreateViewSectionResult;
        createdSections.push({ index: i, result: sectionResult, widget: w });

        // Capture viewRef from the first section creation
        if (i === 0) {
          viewRef = sectionResult.viewRef;
        }
      }

      // Batch: rename page + set titles + chart config + linking + layout
      const batchActions: UserAction[] = [];

      // Rename the page
      batchActions.push(["UpdateRecord", "_grist_Views", viewRef, { name }]);

      for (const { result, widget } of createdSections) {
        // Set widget title
        if (widget.title) {
          batchActions.push([
            "UpdateRecord", "_grist_Views_section", result.sectionRef,
            { title: widget.title },
          ]);
        }

        // Configure chart
        if (widget.type === "chart") {
          const chartUpdate: Record<string, unknown> = {};
          if (widget.chart_type) { chartUpdate.chartType = widget.chart_type; }
          if (widget.chart_options) { chartUpdate.options = JSON.stringify(widget.chart_options); }
          if (Object.keys(chartUpdate).length > 0) {
            batchActions.push([
              "UpdateRecord", "_grist_Views_section", result.sectionRef, chartUpdate,
            ]);
          }
        }

        // Set up linking
        if (widget.link_to) {
          const sourceEntry = createdSections.find(
            s => s.widget.table_id === widget.link_to || s.widget.title === widget.link_to
          );
          if (sourceEntry) {
            const linkUpdate: Record<string, unknown> = {
              linkSrcSectionRef: sourceEntry.result.sectionRef,
              linkSrcColRef: 0,
              linkTargetColRef: 0,
            };

            if (widget.link_column) {
              // Reload metadata to get refs for newly created tables/columns
              await resolver.load(client, docId);
              try {
                linkUpdate.linkTargetColRef = resolver.getColumnRef(widget.table_id, widget.link_column);
              } catch {
                // If column not found, fall back to cursor linking
              }
            }

            batchActions.push([
              "UpdateRecord", "_grist_Views_section", result.sectionRef, linkUpdate,
            ]);
          }
        }
      }

      // Set layout
      if (layout && createdSections.length > 1) {
        const sectionRefs = createdSections.map(s => s.result.sectionRef);
        batchActions.push([
          "UpdateRecord", "_grist_Views", viewRef,
          { layoutSpec: buildLayoutSpec(layout, sectionRefs) },
        ]);
      }

      if (batchActions.length > 0) {
        await client.applyUserActions(docId, batchActions);
      }

      return json({
        page: name,
        viewRef,
        widgets: createdSections.map(s => ({
          table: s.widget.table_id,
          type: s.widget.type,
          title: s.widget.title || s.widget.table_id,
          sectionRef: s.result.sectionRef,
        })),
      });
    }
  );

  // ─── add_widget_to_page ───────────────────────────────────────────

  server.tool(
    "add_widget_to_page",
    "Add a widget to an existing page.",
    {
      doc_id: z.string().optional().describe("Document ID"),
      page_name: z.string().describe("Name of the existing page"),
      table_id: z.string().describe("Table to display"),
      type: widgetTypeSchema,
      title: z.string().optional().describe("Widget title"),
      chart_type: z.string().optional().describe("Chart type (for chart widgets)"),
      chart_options: z.record(z.any()).optional().describe("Chart options"),
      group_by: z.array(z.string()).optional().describe("Group-by columns (for summary table)"),
      link_to_widget: z.string().optional()
        .describe("Title or table ID of an existing widget on this page to link to"),
      link_column: z.string().optional()
        .describe("Column for reference-based linking"),
    },
    async ({ doc_id, page_name, table_id, type, title, chart_type, chart_options, group_by, link_to_widget, link_column }) => {
      const docId = resolveDocId(doc_id);
      const resolver = new GristMetadataResolver();
      await resolver.load(client, docId);

      const view = resolver.getViewByNameOrThrow(page_name);
      const tableRef = resolver.getTableRef(table_id);
      const parentKey = WIDGET_TYPE_MAP[type] || "record";
      const groupByRefs = group_by ? resolver.getColumnRefs(table_id, group_by) : null;

      // Create the section
      const createResult = await client.applyUserActions(docId, [
        ["CreateViewSection", tableRef, view.ref, parentKey, groupByRefs, table_id],
      ]);
      const sectionResult = createResult.retValues[0] as CreateViewSectionResult;

      // Configure the section
      const configActions: UserAction[] = [];

      if (title) {
        configActions.push([
          "UpdateRecord", "_grist_Views_section", sectionResult.sectionRef, { title },
        ]);
      }

      if (type === "chart") {
        const chartUpdate: Record<string, unknown> = {};
        if (chart_type) { chartUpdate.chartType = chart_type; }
        if (chart_options) { chartUpdate.options = JSON.stringify(chart_options); }
        if (Object.keys(chartUpdate).length > 0) {
          configActions.push([
            "UpdateRecord", "_grist_Views_section", sectionResult.sectionRef, chartUpdate,
          ]);
        }
      }

      if (link_to_widget) {
        // Reload to get latest sections
        await resolver.load(client, docId);
        const sourceSection = resolver.resolveSection(view.ref, link_to_widget);
        const linkUpdate: Record<string, unknown> = {
          linkSrcSectionRef: sourceSection.ref,
          linkSrcColRef: 0,
          linkTargetColRef: 0,
        };
        if (link_column) {
          try {
            linkUpdate.linkTargetColRef = resolver.getColumnRef(table_id, link_column);
          } catch {
            // Fall back to cursor linking
          }
        }
        configActions.push([
          "UpdateRecord", "_grist_Views_section", sectionResult.sectionRef, linkUpdate,
        ]);
      }

      if (configActions.length > 0) {
        await client.applyUserActions(docId, configActions);
      }

      return json({
        page: page_name,
        added_widget: {
          table: table_id,
          type,
          title: title || table_id,
          sectionRef: sectionResult.sectionRef,
        },
      });
    }
  );

  // ─── link_widgets ─────────────────────────────────────────────────

  server.tool(
    "link_widgets",
    "Set up master-detail linking between two widgets on the same page. " +
    "When a record is selected in the source widget, the target widget filters to show related records.",
    {
      doc_id: z.string().optional().describe("Document ID"),
      page_name: z.string().describe("Page containing both widgets"),
      source_widget: z.string()
        .describe("Title or table ID of the source (driving) widget"),
      target_widget: z.string()
        .describe("Title or table ID of the target (filtered) widget"),
      link_column: z.string().optional()
        .describe("Column name in the target table for reference-based linking " +
                  "(e.g. a Ref:SourceTable column). Omit for cursor-based same-table linking."),
      source_column: z.string().optional()
        .describe("Column name in the source table (for non-default linking). " +
                  "Usually not needed — defaults to using the selected row."),
    },
    async ({ doc_id, page_name, source_widget, target_widget, link_column, source_column }) => {
      const docId = resolveDocId(doc_id);
      const resolver = new GristMetadataResolver();
      await resolver.load(client, docId);

      const view = resolver.getViewByNameOrThrow(page_name);
      const source = resolver.resolveSection(view.ref, source_widget);
      const target = resolver.resolveSection(view.ref, target_widget);

      const linkUpdate: Record<string, unknown> = {
        linkSrcSectionRef: source.ref,
        linkSrcColRef: 0,
        linkTargetColRef: 0,
      };

      if (source_column) {
        linkUpdate.linkSrcColRef = resolver.getColumnRef(source.tableId, source_column);
      }

      if (link_column) {
        linkUpdate.linkTargetColRef = resolver.getColumnRef(target.tableId, link_column);
      }

      await client.applyUserActions(docId, [
        ["UpdateRecord", "_grist_Views_section", target.ref, linkUpdate],
      ]);

      return text(
        `Linked "${target_widget}" to "${source_widget}" on page "${page_name}". ` +
        (link_column ? `Filtering by column "${link_column}".` : "Using cursor-based linking.")
      );
    }
  );

  // ─── configure_page_layout ────────────────────────────────────────

  server.tool(
    "configure_page_layout",
    "Rearrange widgets on a page using a layout preset or custom layout spec.",
    {
      doc_id: z.string().optional().describe("Document ID"),
      page_name: z.string().describe("Page to reconfigure"),
      layout: z.enum(["stacked", "side_by_side", "left_panel", "grid_2x2"]).optional()
        .describe("Layout preset. stacked=vertical, side_by_side=horizontal, " +
                  "left_panel=narrow left + wide right, grid_2x2=2x2 grid"),
      custom_layout: z.any().optional()
        .describe("Custom BoxSpec layout object (overrides preset). " +
                  'Format: {"children": [{"leaf": sectionRef}, {"leaf": sectionRef}]} ' +
                  "where leaf values are section ref IDs."),
    },
    async ({ doc_id, page_name, layout, custom_layout }) => {
      const docId = resolveDocId(doc_id);
      const resolver = new GristMetadataResolver();
      await resolver.load(client, docId);

      const view = resolver.getViewByNameOrThrow(page_name);
      const sections = resolver.getSectionsForView(view.ref)
        .filter(s => s.parentKey !== "raw_data");

      let layoutSpec: string;
      if (custom_layout) {
        layoutSpec = typeof custom_layout === "string" ? custom_layout : JSON.stringify(custom_layout);
      } else if (layout) {
        const sectionRefs = sections.map(s => s.ref);
        layoutSpec = buildLayoutSpec(layout, sectionRefs);
      } else {
        throw new Error("Provide either 'layout' preset or 'custom_layout' spec.");
      }

      await client.applyUserActions(docId, [
        ["UpdateRecord", "_grist_Views", view.ref, { layoutSpec }],
      ]);

      return text(`Updated layout for page "${page_name}" to ${layout || "custom"}.`);
    }
  );

  // ─── rename_page ──────────────────────────────────────────────────

  server.tool(
    "rename_page",
    "Rename a page in the document.",
    {
      doc_id: z.string().optional().describe("Document ID"),
      old_name: z.string().describe("Current page name"),
      new_name: z.string().describe("New page name"),
    },
    async ({ doc_id, old_name, new_name }) => {
      const docId = resolveDocId(doc_id);
      const resolver = new GristMetadataResolver();
      await resolver.load(client, docId);

      const view = resolver.getViewByNameOrThrow(old_name);

      await client.applyUserActions(docId, [
        ["UpdateRecord", "_grist_Views", view.ref, { name: new_name }],
      ]);

      return text(`Renamed page "${old_name}" to "${new_name}".`);
    }
  );

  // ─── create_summary_table ─────────────────────────────────────────

  server.tool(
    "create_summary_table",
    "Create a summary (pivot/grouped) view of a table. Groups rows by the specified columns " +
    "and automatically adds a count column. Additional aggregate formulas can be added after creation.",
    {
      doc_id: z.string().optional().describe("Document ID"),
      table_id: z.string().describe("Source table to summarize"),
      group_by: z.array(z.string()).min(1).describe("Column names to group by"),
      widget_type: z.enum(["grid", "chart"]).optional().default("grid")
        .describe("Widget type for the summary view"),
      chart_type: z.string().optional()
        .describe("Chart type if widget_type is chart (bar, line, pie, etc.)"),
      page_name: z.string().optional()
        .describe("Add to an existing page (by name). Creates a new page if omitted."),
      title: z.string().optional().describe("Widget title"),
    },
    async ({ doc_id, table_id, group_by, widget_type, chart_type, page_name, title }) => {
      const docId = resolveDocId(doc_id);
      const resolver = new GristMetadataResolver();
      await resolver.load(client, docId);

      const tableRef = resolver.getTableRef(table_id);
      const groupByRefs = resolver.getColumnRefs(table_id, group_by);
      const parentKey = WIDGET_TYPE_MAP[widget_type ?? "grid"] || "record";

      let viewRef = 0;
      if (page_name) {
        const view = resolver.getViewByNameOrThrow(page_name);
        viewRef = view.ref;
      }

      const createResult = await client.applyUserActions(docId, [
        ["CreateViewSection", tableRef, viewRef, parentKey, groupByRefs, table_id],
      ]);
      const sectionResult = createResult.retValues[0] as CreateViewSectionResult;

      const configActions: UserAction[] = [];

      if (title) {
        configActions.push([
          "UpdateRecord", "_grist_Views_section", sectionResult.sectionRef, { title },
        ]);
      }

      if (widget_type === "chart" && chart_type) {
        configActions.push([
          "UpdateRecord", "_grist_Views_section", sectionResult.sectionRef,
          { chartType: chart_type },
        ]);
      }

      // Name the new page if we created one
      if (!page_name) {
        const pageName = title || `${table_id} by ${group_by.join(", ")}`;
        configActions.push([
          "UpdateRecord", "_grist_Views", sectionResult.viewRef, { name: pageName },
        ]);
      }

      if (configActions.length > 0) {
        await client.applyUserActions(docId, configActions);
      }

      return json({
        page: page_name || title || `${table_id} by ${group_by.join(", ")}`,
        viewRef: sectionResult.viewRef,
        sectionRef: sectionResult.sectionRef,
        summary_table: `${table_id}_summary_${group_by.join("_")}`,
        grouped_by: group_by,
      });
    }
  );
}
