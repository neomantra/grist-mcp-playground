/**
 * Thin REST API client for Grist, using Node's built-in fetch.
 */

// --- Response / request types matching the Grist API ---

export type CellValue = number | string | boolean | null | [string, ...unknown[]];

export interface GristRecord {
  id: number;
  fields: Record<string, CellValue>;
}

export interface GristColumn {
  id: string;
  fields: {
    type?: string;
    label?: string;
    isFormula?: boolean;
    formula?: string;
    description?: string;
    widgetOptions?: string;
    visibleCol?: number;
    displayCol?: number;
    colRef?: number;
    parentId?: number;
    parentPos?: number;
    untieColIdFromLabel?: boolean;
    recalcWhen?: number;
    recalcDeps?: string | null;
    [key: string]: CellValue | undefined;
  };
}

export interface GristTable {
  id: string;
  fields: {
    tableRef?: number;
    [key: string]: CellValue | undefined;
  };
}

export interface TableDef {
  id?: string;
  columns: ColumnDef[];
}

export interface ColumnDef {
  id?: string;
  fields?: {
    type?: string;
    label?: string;
    isFormula?: boolean;
    formula?: string;
    description?: string;
    widgetOptions?: string;
    visibleCol?: number;
    untieColIdFromLabel?: boolean;
    [key: string]: CellValue | undefined;
  };
}

export interface ColumnPatch {
  id: string;
  fields?: {
    type?: string;
    label?: string;
    isFormula?: boolean;
    formula?: string;
    description?: string;
    widgetOptions?: string;
    [key: string]: CellValue | undefined;
  };
}

export interface NewRecord {
  fields?: Record<string, CellValue>;
}

export interface RecordPatch {
  id: number;
  fields: Record<string, CellValue>;
}

export interface RecordQueryOpts {
  sort?: string;
  limit?: number;
  filter?: Record<string, CellValue[]>;
}

export interface SqlResult {
  statement: string;
  records: Array<{ fields: Record<string, CellValue> }>;
}

export type UserAction = (string | number | boolean | null | object | undefined)[];

export interface ApplyResult {
  retValues: unknown[];
}

export interface Workspace {
  id: number;
  name: string;
  docs: Array<{
    id: string;
    name: string;
    isPinned: boolean;
  }>;
}

export class GristApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly statusText: string,
    public readonly detail: string,
  ) {
    super(`Grist API error ${status} ${statusText}: ${detail}`);
  }
}

export class GristClient {
  private _baseUrl: string;
  private _apiKey: string;

  constructor(baseUrl: string, apiKey: string) {
    // Strip trailing slash
    this._baseUrl = baseUrl.replace(/\/+$/, "");
    this._apiKey = apiKey;
  }

  // --- Private helpers ---

  private async _request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const url = `${this._baseUrl}${path}`;
    const headers: Record<string, string> = {
      "Authorization": `Bearer ${this._apiKey}`,
    };
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    const resp = await fetch(url, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (!resp.ok) {
      let detail = "";
      try {
        const errBody = await resp.json() as { error?: string };
        detail = errBody.error ?? JSON.stringify(errBody);
      } catch {
        detail = await resp.text();
      }
      throw new GristApiError(resp.status, resp.statusText, detail);
    }
    const text = await resp.text();
    if (!text) { return undefined as T; }
    return JSON.parse(text) as T;
  }

  private _get<T>(path: string): Promise<T> { return this._request("GET", path); }
  private _post<T>(path: string, body?: unknown): Promise<T> { return this._request("POST", path, body); }
  private _patch<T>(path: string, body: unknown): Promise<T> { return this._request("PATCH", path, body); }
  private _delete<T>(path: string): Promise<T> { return this._request("DELETE", path); }

  // --- Document operations ---

  async listWorkspaces(orgId: number | string = 0): Promise<Workspace[]> {
    return this._get(`/api/orgs/${orgId}/workspaces`);
  }

  async createDocument(wsId: number, name: string): Promise<string> {
    return this._post(`/api/workspaces/${wsId}/docs`, { name });
  }

  // --- Table operations ---

  async listTables(docId: string): Promise<GristTable[]> {
    const resp = await this._get<{ tables: GristTable[] }>(`/api/docs/${docId}/tables`);
    return resp.tables;
  }

  async createTables(docId: string, tables: TableDef[]): Promise<{ tables: Array<{ id: string }> }> {
    return this._post(`/api/docs/${docId}/tables`, { tables });
  }

  // --- Column operations ---

  async listColumns(docId: string, tableId: string, hidden = false): Promise<GristColumn[]> {
    const qs = hidden ? "?hidden=true" : "";
    const resp = await this._get<{ columns: GristColumn[] }>(
      `/api/docs/${docId}/tables/${tableId}/columns${qs}`
    );
    return resp.columns;
  }

  async addColumns(
    docId: string,
    tableId: string,
    columns: ColumnDef[],
  ): Promise<{ columns: Array<{ id: string }> }> {
    return this._post(`/api/docs/${docId}/tables/${tableId}/columns`, { columns });
  }

  async modifyColumns(docId: string, tableId: string, columns: ColumnPatch[]): Promise<void> {
    await this._patch(`/api/docs/${docId}/tables/${tableId}/columns`, { columns });
  }

  async deleteColumn(docId: string, tableId: string, colId: string): Promise<void> {
    await this._delete(`/api/docs/${docId}/tables/${tableId}/columns/${colId}`);
  }

  // --- Record operations ---

  async getRecords(docId: string, tableId: string, opts?: RecordQueryOpts): Promise<GristRecord[]> {
    const params = new URLSearchParams();
    if (opts?.sort) { params.set("sort", opts.sort); }
    if (opts?.limit) { params.set("limit", String(opts.limit)); }
    if (opts?.filter) { params.set("filter", JSON.stringify(opts.filter)); }
    const qs = params.toString() ? `?${params.toString()}` : "";
    const resp = await this._get<{ records: GristRecord[] }>(
      `/api/docs/${docId}/tables/${tableId}/records${qs}`
    );
    return resp.records;
  }

  async addRecords(
    docId: string,
    tableId: string,
    records: NewRecord[],
  ): Promise<{ records: Array<{ id: number }> }> {
    return this._post(`/api/docs/${docId}/tables/${tableId}/records`, { records });
  }

  async updateRecords(docId: string, tableId: string, records: RecordPatch[]): Promise<void> {
    await this._patch(`/api/docs/${docId}/tables/${tableId}/records`, { records });
  }

  async deleteRecords(docId: string, tableId: string, ids: number[]): Promise<void> {
    await this._post(`/api/docs/${docId}/tables/${tableId}/records/delete`, ids);
  }

  // --- Power operations ---

  async runSql(docId: string, sql: string, args?: unknown[]): Promise<SqlResult> {
    const body: Record<string, unknown> = { sql };
    if (args) { body.args = args; }
    return this._post(`/api/docs/${docId}/sql`, body);
  }

  async applyUserActions(docId: string, actions: UserAction[]): Promise<ApplyResult> {
    return this._post(`/api/docs/${docId}/apply`, actions);
  }
}
