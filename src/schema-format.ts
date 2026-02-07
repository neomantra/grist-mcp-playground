/**
 * Converts Grist table/column metadata into the Python-class schema format
 * proven effective for LLMs by Grist's formula assistant (formula_prompt.py).
 *
 * Example output:
 *   class Contacts:
 *       Full_Name: str
 *       Email: str
 *       Company: Companies
 *       Status: Literal['Active', 'Inactive']
 *       Created: datetime.date
 */

import { GristColumn } from "./grist-client.js";

/** Map a Grist column type string to the Python type annotation used in schema prompts. */
function columnTypeToPython(type: string, widgetOptions?: string): string {
  const parts = type.split(":");
  const base = parts[0];

  switch (base) {
    case "Text": return "str";
    case "Numeric": return "float";
    case "Int": return "int";
    case "Bool": return "bool";
    case "Date": return "datetime.date";
    case "DateTime": return "datetime.datetime";
    case "Ref": return parts[1] ?? "Any";
    case "RefList": return `list[${parts[1] ?? "Any"}]`;
    case "Choice": return choiceType(widgetOptions);
    case "ChoiceList": return `tuple[${choiceType(widgetOptions)}, ...]`;
    case "Attachments": return "Any";
    case "Any": return "Any";
    default: return "Any";
  }
}

/** Extract choice options from widgetOptions JSON, format as Literal type. */
function choiceType(widgetOptions?: string): string {
  if (!widgetOptions) { return "str"; }
  try {
    const opts = JSON.parse(widgetOptions);
    if (Array.isArray(opts.choices) && opts.choices.length > 0) {
      const items = opts.choices.map((c: string) => `'${c.replace(/'/g, "\\'")}'`);
      return `Literal[${items.join(", ")}]`;
    }
  } catch {
    // Ignore parse errors
  }
  return "str";
}

/** System column IDs that should be hidden from schema output. */
const HIDDEN_COLUMNS = new Set([
  "id", "manualSort", "gristHelper_Display",
]);

function isVisibleColumn(colId: string): boolean {
  return !colId.startsWith("gristHelper_") && !HIDDEN_COLUMNS.has(colId);
}

export interface TableSchema {
  tableId: string;
  columns: GristColumn[];
}

/**
 * Format a single table as a Python class definition.
 */
export function formatTableClass(table: TableSchema): string {
  const lines: string[] = [`class ${table.tableId}:`];

  const visibleCols = table.columns.filter(c => isVisibleColumn(c.id));

  if (visibleCols.length === 0) {
    lines.push("    pass");
  } else {
    for (const col of visibleCols) {
      const pyType = columnTypeToPython(
        col.fields.type ?? "Any",
        col.fields.widgetOptions ?? undefined,
      );

      let line = `    ${col.id}: ${pyType}`;

      // Add formula indicator
      if (col.fields.isFormula && col.fields.formula) {
        const shortFormula = col.fields.formula.split("\n")[0].trim();
        if (shortFormula.length <= 60) {
          line += `  # = ${shortFormula}`;
        } else {
          line += `  # formula column`;
        }
      }

      lines.push(line);
    }
  }

  return lines.join("\n") + "\n";
}

/**
 * Format an entire document schema as Python class definitions.
 * This is the primary format used for LLM context.
 */
export function formatDocumentSchema(tables: TableSchema[]): string {
  if (tables.length === 0) {
    return "# No tables in this document.\n";
  }

  const parts: string[] = [];
  for (const table of tables) {
    // Skip system/internal tables
    if (table.tableId.startsWith("_grist") || table.tableId === "GristDocTour") {
      continue;
    }
    parts.push(formatTableClass(table));
  }

  if (parts.length === 0) {
    return "# No user tables in this document.\n";
  }

  return parts.join("\n");
}
