/**
 * Metadata resolver for Grist documents.
 *
 * Maps human-readable names (table IDs, column names, page names, widget titles)
 * to internal metadata ref IDs needed by UserActions.
 */

import { GristClient } from "./grist-client.js";

export interface TableInfo {
  ref: number;
  tableId: string;
}

export interface ColumnInfo {
  ref: number;
  colId: string;
  tableRef: number;
  type: string;
}

export interface ViewInfo {
  ref: number;
  name: string;
}

export interface SectionInfo {
  ref: number;
  viewRef: number;
  parentKey: string;
  title: string;
  tableRef: number;
  tableId: string;
  linkSrcSectionRef: number;
  linkSrcColRef: number;
  linkTargetColRef: number;
}

export class GristMetadataResolver {
  private _tables = new Map<string, TableInfo>();       // tableId -> info
  private _tablesByRef = new Map<number, TableInfo>();   // tableRef -> info
  private _columns = new Map<string, Map<string, ColumnInfo>>(); // tableId -> colId -> info
  private _views = new Map<string, ViewInfo>();          // view name -> info
  private _viewsByRef = new Map<number, ViewInfo>();
  private _sections = new Map<number, SectionInfo[]>();  // viewRef -> sections
  private _allSections = new Map<number, SectionInfo>(); // sectionRef -> info

  async load(client: GristClient, docId: string): Promise<void> {
    this._tables.clear();
    this._tablesByRef.clear();
    this._columns.clear();
    this._views.clear();
    this._viewsByRef.clear();
    this._sections.clear();
    this._allSections.clear();

    // Load tables and columns
    const tableColResult = await client.runSql(docId, `
      SELECT t.id AS tableRef, t.tableId,
             c.id AS colRef, c.colId, c.parentId, c.type AS colType
      FROM _grist_Tables t
      LEFT JOIN _grist_Tables_column c ON c.parentId = t.id
      ORDER BY t.id, c.id
    `);

    for (const row of tableColResult.records) {
      const f = row.fields;
      const tableId = f.tableId as string;
      const tableRef = f.tableRef as number;

      if (!this._tables.has(tableId)) {
        const info: TableInfo = { ref: tableRef, tableId };
        this._tables.set(tableId, info);
        this._tablesByRef.set(tableRef, info);
        this._columns.set(tableId, new Map());
      }

      if (f.colRef && f.colId) {
        this._columns.get(tableId)!.set(f.colId as string, {
          ref: f.colRef as number,
          colId: f.colId as string,
          tableRef,
          type: (f.colType as string) || "Any",
        });
      }
    }

    // Load views and sections
    const viewSectionResult = await client.runSql(docId, `
      SELECT v.id AS viewRef, v.name AS viewName,
             s.id AS sectionRef, s.parentKey, s.title, s.tableRef,
             s.linkSrcSectionRef, s.linkSrcColRef, s.linkTargetColRef,
             t.tableId
      FROM _grist_Views v
      LEFT JOIN _grist_Views_section s ON s.parentId = v.id
      LEFT JOIN _grist_Tables t ON s.tableRef = t.id
      ORDER BY v.id, s.id
    `);

    for (const row of viewSectionResult.records) {
      const f = row.fields;
      const viewRef = f.viewRef as number;
      const viewName = f.viewName as string;

      if (!this._views.has(viewName)) {
        const info: ViewInfo = { ref: viewRef, name: viewName };
        this._views.set(viewName, info);
        this._viewsByRef.set(viewRef, info);
      }

      if (!this._sections.has(viewRef)) {
        this._sections.set(viewRef, []);
      }

      if (f.sectionRef) {
        const section: SectionInfo = {
          ref: f.sectionRef as number,
          viewRef,
          parentKey: (f.parentKey as string) || "record",
          title: (f.title as string) || "",
          tableRef: (f.tableRef as number) || 0,
          tableId: (f.tableId as string) || "",
          linkSrcSectionRef: (f.linkSrcSectionRef as number) || 0,
          linkSrcColRef: (f.linkSrcColRef as number) || 0,
          linkTargetColRef: (f.linkTargetColRef as number) || 0,
        };
        this._sections.get(viewRef)!.push(section);
        this._allSections.set(section.ref, section);
      }
    }
  }

  getTableRef(tableId: string): number {
    const info = this._tables.get(tableId);
    if (!info) {
      throw new Error(`Table "${tableId}" not found. Available tables: ${[...this._tables.keys()].join(", ")}`);
    }
    return info.ref;
  }

  getTableId(tableRef: number): string {
    const info = this._tablesByRef.get(tableRef);
    if (!info) {
      throw new Error(`Table ref ${tableRef} not found.`);
    }
    return info.tableId;
  }

  getColumnRef(tableId: string, colId: string): number {
    const cols = this._columns.get(tableId);
    if (!cols) {
      throw new Error(`Table "${tableId}" not found.`);
    }
    const col = cols.get(colId);
    if (!col) {
      throw new Error(
        `Column "${colId}" not found in table "${tableId}". Available columns: ${[...cols.keys()].join(", ")}`
      );
    }
    return col.ref;
  }

  getColumnRefs(tableId: string, colIds: string[]): number[] {
    return colIds.map(colId => this.getColumnRef(tableId, colId));
  }

  getViewByName(name: string): ViewInfo | undefined {
    return this._views.get(name);
  }

  getViewByNameOrThrow(name: string): ViewInfo {
    const info = this._views.get(name);
    if (!info) {
      throw new Error(`Page "${name}" not found. Available pages: ${[...this._views.keys()].join(", ")}`);
    }
    return info;
  }

  getSectionsForView(viewRef: number): SectionInfo[] {
    return this._sections.get(viewRef) || [];
  }

  findSectionByTitle(viewRef: number, title: string): SectionInfo | undefined {
    const sections = this.getSectionsForView(viewRef);
    return sections.find(s => s.title === title);
  }

  findSectionByTableId(viewRef: number, tableId: string): SectionInfo | undefined {
    const sections = this.getSectionsForView(viewRef);
    return sections.find(s => s.tableId === tableId);
  }

  getSection(sectionRef: number): SectionInfo | undefined {
    return this._allSections.get(sectionRef);
  }

  /** Find a section on a page by title, table_id, or widget index. */
  resolveSection(viewRef: number, identifier: string | number): SectionInfo {
    const sections = this.getSectionsForView(viewRef)
      .filter(s => s.parentKey !== "raw_data");

    if (typeof identifier === "number") {
      if (identifier < 0 || identifier >= sections.length) {
        throw new Error(`Widget index ${identifier} out of range (${sections.length} widgets on page).`);
      }
      return sections[identifier];
    }

    // Try by title first, then by tableId
    const byTitle = sections.find(s => s.title === identifier);
    if (byTitle) { return byTitle; }

    const byTable = sections.find(s => s.tableId === identifier);
    if (byTable) { return byTable; }

    throw new Error(
      `Widget "${identifier}" not found on page. Available widgets: ${sections.map(s => s.title || s.tableId).join(", ")}`
    );
  }
}
