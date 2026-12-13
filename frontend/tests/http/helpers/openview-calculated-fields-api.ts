import {
  isEventStream,
  isSystemStatusRead,
  signedInAs,
  type Page,
  type Route,
  type SignedInIdentity,
} from "./test";
import { installOpenViewEventSource } from "./openview-event-source";
import { keysetPageOf, pageOf } from "../../helpers/pagination";
import { emptyWireQuery } from "../../helpers/query-definitions";
import { wireField, wireRecord, wireView } from "../../helpers/wire";

// The Paylist module for the calculated-field screens
// (docs/specs/automations-calculated-fields-ui.md): a department manager, two
// non-managers, one live record, a table view, and the calculated-field routes
// the editor calls. Refusals keep the server's shapes: a 422
// `expression_invalid` names the typed field it marks, and a 409 `field_in_use`
// names the calculated fields that read the one being deleted.

export const calculatedFieldIds = {
  user: "00000000-0000-4000-8000-000000000c01",
  department: "00000000-0000-4000-8000-000000000c02",
  module: "00000000-0000-4000-8000-000000000c03",
  view: "00000000-0000-4000-8000-000000000c04",
  record: "00000000-0000-4000-8000-000000000c05",
  employee: "00000000-0000-4000-8000-000000000c11",
  salary: "00000000-0000-4000-8000-000000000c12",
  tax: "00000000-0000-4000-8000-000000000c13",
  takeHome: "00000000-0000-4000-8000-000000000c14",
  created: "00000000-0000-4000-8000-000000000c15",
  netPay: "00000000-0000-4000-8000-000000000c16",
  receivableModule: "00000000-0000-4000-8000-000000000c20",
  receivableView: "00000000-0000-4000-8000-000000000c21",
  receivableRecord: "00000000-0000-4000-8000-000000000c22",
  paylistRecordTwo: "00000000-0000-4000-8000-000000000c23",
  receivableName: "00000000-0000-4000-8000-000000000c24",
  budget: "00000000-0000-4000-8000-000000000c25",
  remaining: "00000000-0000-4000-8000-000000000c26",
  paylistLink: "00000000-0000-4000-8000-000000000c27",
  createdLink: "00000000-0000-4000-8000-000000000c28",
  /** S8: a second department (Finance) with a Disbursement module. */
  financeDepartment: "00000000-0000-4000-8000-000000000c30",
  financeModule: "00000000-0000-4000-8000-000000000c34",
} as const;

export const calculatedFieldViewers: Record<
  "manager" | "writer" | "moduleManager",
  SignedInIdentity
> = {
  // Department-level manage: the one level that counts without a module id.
  manager: {
    id: calculatedFieldIds.user,
    role: "member",
    access: [
      {
        department_id: calculatedFieldIds.department,
        module_id: null,
        level: "manage",
      },
    ],
  },
  // Department write: can change records, never calculated fields.
  writer: {
    id: calculatedFieldIds.user,
    role: "member",
    access: [
      {
        department_id: calculatedFieldIds.department,
        module_id: null,
        level: "write",
      },
    ],
  },
  // Module-level manage alone is not department manage (AC-4).
  moduleManager: {
    id: calculatedFieldIds.user,
    role: "member",
    access: [
      {
        department_id: calculatedFieldIds.department,
        module_id: calculatedFieldIds.module,
        level: "manage",
      },
    ],
  },
};

type FieldWire = ReturnType<typeof wireField>;

export type SeededCalculatedField = {
  id: string;
  moduleId?: string;
  name: string;
  position: number;
  expression?: string;
  kind?: "formula" | "rollup" | "lookup";
  /** A non-null value puts the field in repair (section 3). */
  repair?: Record<string, unknown> | null;
};

export type SeededDepartmentLink = {
  id: string;
  moduleId: string;
  name: string;
  position?: number;
  targetModuleId: string;
  multipleTargets?: boolean;
  multipleSources?: boolean;
  addedByDepartmentId?: string | null;
};

export type CalculatedFieldsApiOptions = {
  viewer?: keyof typeof calculatedFieldViewers;
  calculated?: readonly SeededCalculatedField[];
  extraFields?: readonly FieldWire[];
  /** Makes DELETE answer `409 field_in_use` with this reader. */
  dependentForDelete?: { id: string; name: string } | null;
  /** S2: include Receivable module alongside Paylist in Payroll department. */
  includeReceivable?: boolean;
  /** S8: include a Finance department with a Disbursement module. */
  financeDepartment?: boolean;
  /** S2: active module views/data-sources default or both. */
  links?: readonly SeededDepartmentLink[];
  /** S2: D9 warnings returned by calculated-field-checks / create / update. */
  d9Warnings?: readonly {
    code: "readers_cannot_read_source";
    module_id: string;
    module_name: string;
  }[];
  /** S2: custom GET /api/records/{id}/calculated JSON payload. */
  recordCalculated?: Record<string, Record<string, unknown>>;
  /** S2: custom preview value returned by calculated-field-checks. */
  checkPreviewValue?: string | null;
  /** S2: POST /api/modules/{id}/links refusal response. */
  linkRefusal?: { status: 409 | 422; detail: Record<string, unknown> } | null;
  /** S2: makes DELETE /api/links/{id} answer 409 field_in_use with these dependents. */
  linkDeleteInUse?:
    readonly { kind: string; id: string; name: string }[] | null;
};

const timestamp = "2026-12-06T08:00:00Z";

export async function installCalculatedFieldsApi(
  page: Page,
  options: CalculatedFieldsApiOptions = {},
) {
  await installOpenViewEventSource(page);
  const baseFields: FieldWire[] = [
    wireField({
      id: calculatedFieldIds.employee,
      module_id: calculatedFieldIds.module,
      name: "Employee",
      type: "text",
      required: true,
      position: 0,
    }),
    wireField({
      id: calculatedFieldIds.salary,
      module_id: calculatedFieldIds.module,
      name: "Salary",
      type: "number",
      position: 1,
    }),
    wireField({
      id: calculatedFieldIds.tax,
      module_id: calculatedFieldIds.module,
      name: "Tax",
      type: "number",
      position: 2,
    }),
  ];
  const receivableFields: FieldWire[] = options.includeReceivable
    ? [
        wireField({
          id: calculatedFieldIds.receivableName,
          module_id: calculatedFieldIds.receivableModule,
          name: "Project",
          type: "text",
          required: true,
          position: 0,
        }),
        wireField({
          id: calculatedFieldIds.budget,
          module_id: calculatedFieldIds.receivableModule,
          name: "Budget",
          type: "number",
          position: 1,
        }),
      ]
    : [];
  const seeded = (options.calculated ?? []).map((field) =>
    wireField({
      id: field.id,
      module_id: field.moduleId ?? calculatedFieldIds.module,
      name: field.name,
      type: "calculated",
      position: field.position,
      config: {
        // The stored form the server keeps: ids, not names (section 2).
        expression:
          field.expression ??
          `{f:${calculatedFieldIds.salary}} - {f:${calculatedFieldIds.tax}}`,
        kind: field.kind ?? "formula",
        result_type: "decimal",
        repair: field.repair ?? null,
      },
      added_by_department_id: calculatedFieldIds.department,
    }),
  );
  const columns = [
    { field_id: calculatedFieldIds.employee, expected_type: "text" as const },
    { field_id: calculatedFieldIds.salary, expected_type: "number" as const },
    { field_id: calculatedFieldIds.tax, expected_type: "number" as const },
    ...(options.calculated ?? [])
      .filter((f) => !f.moduleId || f.moduleId === calculatedFieldIds.module)
      .map((field) => ({
        field_id: field.id,
        // A calculated column's expected type is its result type (section 5).
        expected_type: "decimal" as const,
      })),
  ];
  const columnIds = columns.map((column) => column.field_id);
  const seededLinks = (options.links ?? []).map((link, idx) => ({
    ...wireField({
      id: link.id,
      module_id: link.moduleId,
      name: link.name,
      type: "relationship",
      position: link.position ?? idx + 10,
      added_by_department_id:
        link.addedByDepartmentId === undefined
          ? calculatedFieldIds.department
          : link.addedByDepartmentId,
    }),
    relationship_target_module_id: link.targetModuleId,
    relationship_multiple_targets: link.multipleTargets ?? false,
    relationship_multiple_sources: link.multipleSources ?? true,
    is_deleted: false,
  }));
  const state = {
    /** Every live field the catalog returns; a create appends to it. */
    fields: [
      ...baseFields,
      ...receivableFields,
      ...(options.extraFields ?? []),
      ...seeded,
    ],
    links: seededLinks,
    checks: [] as { name?: string; expression: string }[],
    creates: [] as { name: string; expression: string }[],
    deletes: [] as string[],
    linkCreates: [] as {
      moduleId: string;
      name: string;
      target_module_id: string;
      multiple_targets: boolean;
      multiple_sources: boolean;
    }[],
    linkDeletes: [] as string[],
  };

  const receivableColumns = [
    {
      field_id: calculatedFieldIds.receivableName,
      expected_type: "text" as const,
    },
    { field_id: calculatedFieldIds.budget, expected_type: "number" as const },
    ...(options.calculated ?? [])
      .filter((f) => f.moduleId === calculatedFieldIds.receivableModule)
      .map((field) => ({
        field_id: field.id,
        expected_type: "decimal" as const,
      })),
  ];

  const receivableView = wireView({
    id: calculatedFieldIds.receivableView,
    module_id: calculatedFieldIds.receivableModule,
    name: "All receivables",
    is_default: true,
    definition: emptyWireQuery({ columns: receivableColumns }),
    presentation: {
      version: 1,
      layout: "table",
      column_field_ids: receivableColumns.map((c) => c.field_id),
      pinned_field_ids: [],
      density: "comfortable",
      wrap: false,
      card_size: "comfortable",
      primary_field_id: calculatedFieldIds.receivableName,
      secondary_field_id: null,
      group_by_field_id: null,
    },
    created_at: timestamp,
    updated_at: timestamp,
  });

  const view = wireView({
    id: calculatedFieldIds.view,
    module_id: calculatedFieldIds.module,
    name: "All paylists",
    is_default: true,
    definition: emptyWireQuery({ columns }),
    presentation: {
      version: 1,
      layout: "table",
      column_field_ids: columnIds,
      pinned_field_ids: [],
      density: "comfortable",
      wrap: false,
      card_size: "comfortable",
      primary_field_id: calculatedFieldIds.employee,
      secondary_field_id: null,
      group_by_field_id: null,
    },
    created_at: timestamp,
    updated_at: timestamp,
  });

  const fieldForToken = (token: string): FieldWire | undefined => {
    const trimmed = token.trim();
    if (trimmed.startsWith("f:")) {
      const id = trimmed.slice(2).trim().toLowerCase();
      return state.fields.find((field) => field.id.toLowerCase() === id);
    }
    const folded = trimmed.toLowerCase();
    return state.fields.find(
      (field) => field.name.trim().toLowerCase() === folded,
    );
  };

  const isNumericOperand = (field: FieldWire): boolean => {
    if (["number", "decimal", "int"].includes(field.type)) return true;
    return (
      field.type === "calculated" &&
      field.config.kind === "formula" &&
      field.config.repair === null
    );
  };

  /** The server's `422 expression_invalid` for a typed non-number field. */
  const refusalFor = (expression: string) => {
    for (const match of expression.matchAll(/\{([^}]*)\}/g)) {
      const field = fieldForToken(match[1]);
      if (field && !isNumericOperand(field))
        return {
          code: "expression_invalid",
          message: `{${field.name}} is not a number`,
          reason: "not_numeric",
          reference: `f:${field.id}`,
        };
    }
    return null;
  };

  const moduleNameById = new Map<string, string>([
    [calculatedFieldIds.module, "Paylist"],
    [calculatedFieldIds.receivableModule, "Receivable"],
  ]);

  const storedExpression = (expression: string, targetModuleId: string) =>
    expression.replace(/\{([^}]*)\}/g, (whole, token: string) => {
      const trimmed = token.trim();
      if (trimmed.includes(" → ")) {
        const [linkOrModRaw, fieldRaw] = trimmed.split(" → ");
        const linkOrMod = (linkOrModRaw ?? "").trim().toLowerCase();
        const fieldName = (fieldRaw ?? "").trim().toLowerCase();
        for (const link of state.links) {
          if (link.module_id === targetModuleId) {
            if (link.name.trim().toLowerCase() === linkOrMod) {
              const targetField = state.fields.find(
                (f) =>
                  f.module_id === link.relationship_target_module_id &&
                  f.name.trim().toLowerCase() === fieldName,
              );
              if (targetField) {
                return `{l:${link.id}:out:${targetField.id}}`;
              }
            }
          } else if (link.relationship_target_module_id === targetModuleId) {
            const sourceModName = (
              moduleNameById.get(link.module_id) ?? link.name
            )
              .trim()
              .toLowerCase();
            if (
              sourceModName === linkOrMod ||
              link.name.trim().toLowerCase() === linkOrMod
            ) {
              const sourceField = state.fields.find(
                (f) =>
                  f.module_id === link.module_id &&
                  f.name.trim().toLowerCase() === fieldName,
              );
              if (sourceField) {
                return `{l:${link.id}:in:${sourceField.id}}`;
              }
            }
          }
        }
        return whole;
      }
      const field = fieldForToken(token);
      if (field) return `{f:${field.id}}`;
      const folded = trimmed.toLowerCase();
      for (const link of state.links) {
        if (link.relationship_target_module_id === targetModuleId) {
          const sourceModName = (
            moduleNameById.get(link.module_id) ?? link.name
          )
            .trim()
            .toLowerCase();
          if (sourceModName === folded) {
            return `{l:${link.id}:in}`;
          }
        }
      }
      return whole;
    });

  const calculatedValues = (moduleId: string) => {
    const values: Record<string, unknown> = {};
    for (const field of state.fields) {
      if (field.module_id !== moduleId || field.type !== "calculated") continue;
      if (field.config.repair !== null && field.config.repair !== undefined)
        continue;
      // Salary 23000 less Tax 5250 for Paylist; 955000 remaining for Receivable.
      values[field.id] =
        moduleId === calculatedFieldIds.receivableModule ? "955000" : "17750";
    }
    return values;
  };

  const paylistRecord = () =>
    wireRecord({
      id: calculatedFieldIds.record,
      module_id: calculatedFieldIds.module,
      data: {
        [calculatedFieldIds.employee]: "Lina Ford",
        [calculatedFieldIds.salary]: 23000,
        [calculatedFieldIds.tax]: 5250,
      },
      calculated: calculatedValues(calculatedFieldIds.module),
      guard_warnings: [],
      created_at: timestamp,
      updated_at: timestamp,
      performed_by: calculatedFieldIds.user,
    });

  const receivableRecord = () =>
    wireRecord({
      id: calculatedFieldIds.receivableRecord,
      module_id: calculatedFieldIds.receivableModule,
      data: {
        [calculatedFieldIds.receivableName]: "Q4 Ops",
        [calculatedFieldIds.budget]: 1000000,
      },
      calculated: calculatedValues(calculatedFieldIds.receivableModule),
      guard_warnings: [],
      created_at: timestamp,
      updated_at: timestamp,
      performed_by: calculatedFieldIds.user,
    });

  const detail = (field: FieldWire) => ({
    ...field,
    created_at: timestamp,
    updated_at: timestamp,
    is_deleted: false,
  });

  await page.route("**/api/**", async (route: Route) => {
    if (isEventStream(route) || isSystemStatusRead(route))
      return route.fallback();
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method();
    if (path === "/api/license" && method === "GET") return route.fallback();
    if (path === "/api/departments")
      return route.fulfill({
        json: pageOf(
          [
            {
              id: calculatedFieldIds.department,
              department_name: "Payroll",
              created_at: timestamp,
              updated_at: timestamp,
              deleted_at: null,
              is_deleted: false,
              performed_by: calculatedFieldIds.user,
            },
            ...(options.financeDepartment
              ? [
                  {
                    id: calculatedFieldIds.financeDepartment,
                    department_name: "Finance",
                    created_at: timestamp,
                    updated_at: timestamp,
                    deleted_at: null,
                    is_deleted: false,
                    performed_by: calculatedFieldIds.user,
                  },
                ]
              : []),
          ],
          { limit: 100 },
        ),
      });
    if (path === "/api/modules" && method === "GET") {
      const modules = [
        {
          id: calculatedFieldIds.module,
          module_name: "Paylist",
          department_id: calculatedFieldIds.department,
          title_field_id: calculatedFieldIds.employee,
          is_deleted: false,
        },
        ...(options.includeReceivable
          ? [
              {
                id: calculatedFieldIds.receivableModule,
                module_name: "Receivable",
                department_id: calculatedFieldIds.department,
                title_field_id: calculatedFieldIds.receivableName,
                is_deleted: false,
              },
            ]
          : []),
        ...(options.financeDepartment
          ? [
              {
                id: calculatedFieldIds.financeModule,
                module_name: "Disbursement",
                department_id: calculatedFieldIds.financeDepartment,
                title_field_id: null,
                is_deleted: false,
              },
            ]
          : []),
      ];
      return route.fulfill({ json: pageOf(modules, { limit: 100 }) });
    }
    if (path === `/api/modules/${calculatedFieldIds.module}`)
      return route.fulfill({
        json: {
          id: calculatedFieldIds.module,
          module_name: "Paylist",
          department_id: calculatedFieldIds.department,
          title_field_id: calculatedFieldIds.employee,
          is_deleted: false,
        },
      });
    if (
      options.includeReceivable &&
      path === `/api/modules/${calculatedFieldIds.receivableModule}`
    )
      return route.fulfill({
        json: {
          id: calculatedFieldIds.receivableModule,
          module_name: "Receivable",
          department_id: calculatedFieldIds.department,
          title_field_id: calculatedFieldIds.receivableName,
          is_deleted: false,
        },
      });
    if (path === "/api/views/data-sources")
      return route.fulfill({
        json: pageOf(
          [
            {
              id: calculatedFieldIds.module,
              name: "Paylist",
              department_id: calculatedFieldIds.department,
              title_field_id: calculatedFieldIds.employee,
            },
            ...(options.includeReceivable
              ? [
                  {
                    id: calculatedFieldIds.receivableModule,
                    name: "Receivable",
                    department_id: calculatedFieldIds.department,
                    title_field_id: calculatedFieldIds.receivableName,
                  },
                ]
              : []),
            ...(options.financeDepartment
              ? [
                  {
                    id: calculatedFieldIds.financeModule,
                    name: "Disbursement",
                    department_id: calculatedFieldIds.financeDepartment,
                    title_field_id: null,
                  },
                ]
              : []),
          ],
          { limit: 100 },
        ),
      });
    const dsFieldsMatch =
      /^\/api\/views\/data-sources\/([0-9a-f-]{36})\/fields$/.exec(path);
    if (dsFieldsMatch) {
      const targetModuleId = dsFieldsMatch[1];
      return route.fulfill({
        json: pageOf(
          state.fields.filter((f) => f.module_id === targetModuleId),
          {
            limit: Number(url.searchParams.get("limit") ?? 100),
            offset: Number(url.searchParams.get("offset") ?? 0),
          },
        ),
      });
    }
    if (path === "/api/views" && method === "GET") {
      const moduleParam = url.searchParams.get("module_id");
      const views = options.includeReceivable ? [view, receivableView] : [view];
      const filtered = moduleParam
        ? views.filter((item) => item.module_id === moduleParam)
        : views;
      return route.fulfill({ json: pageOf(filtered, { limit: 100 }) });
    }
    if (path === `/api/views/${calculatedFieldIds.view}` && method === "GET")
      return route.fulfill({ json: view });
    if (
      options.includeReceivable &&
      path === `/api/views/${calculatedFieldIds.receivableView}` &&
      method === "GET"
    )
      return route.fulfill({ json: receivableView });
    if (path === "/api/fields" && method === "GET") {
      const typeParam = url.searchParams.get("type");
      const moduleParam = url.searchParams.get("module_id");
      if (typeParam === "relationship") {
        const filtered = moduleParam
          ? state.links.filter(
              (l) =>
                l.module_id === moduleParam ||
                l.relationship_target_module_id === moduleParam,
            )
          : state.links;
        return route.fulfill({ json: pageOf(filtered, { limit: 100 }) });
      }
      return route.fulfill({ json: pageOf([], { limit: 100 }) });
    }
    const singleField =
      /^\/api\/fields\/([0-9a-f-]{36})$/.exec(path)?.[1] ?? null;
    if (singleField && method === "GET") {
      const field =
        state.fields.find((item) => item.id === singleField) ??
        state.links.find((item) => item.id === singleField);
      return field
        ? route.fulfill({ json: detail(field) })
        : route.fulfill({ status: 404, json: { detail: "Not found" } });
    }
    if (path === "/api/relationships" && method === "GET")
      return route.fulfill({
        json: keysetPageOf([], { limit: 100, offset: 0, total: 0 }),
      });
    if (path === "/api/records/aggregate-query" && method === "POST") {
      const body = request.postDataJSON() as {
        limit?: number;
        offset?: number;
      };
      return route.fulfill({
        json: pageOf([], {
          limit: body.limit ?? 12,
          offset: body.offset ?? 0,
        }),
      });
    }
    if (path === "/api/records/query" && method === "POST") {
      const body = request.postDataJSON() as {
        module_id?: string;
        limit?: number;
        offset?: number;
      };
      const items: ReturnType<typeof wireRecord>[] =
        body.module_id === calculatedFieldIds.receivableModule
          ? [receivableRecord()]
          : [paylistRecord()];
      return route.fulfill({
        json: pageOf(items, {
          limit: body.limit ?? 25,
          offset: body.offset ?? 0,
          total: items.length,
        }),
      });
    }
    const recordCalcMatch =
      /^\/api\/records\/([0-9a-f-]{36})\/calculated$/.exec(path);
    if (recordCalcMatch && method === "GET") {
      const targetRecordId = recordCalcMatch[1];
      if (options.recordCalculated?.[targetRecordId]) {
        return route.fulfill({
          json: options.recordCalculated[targetRecordId],
        });
      }
      return route.fulfill({
        json: {
          record_id: targetRecordId,
          fields: state.fields
            .filter(
              (f) =>
                f.type === "calculated" &&
                f.module_id ===
                  (targetRecordId === calculatedFieldIds.receivableRecord
                    ? calculatedFieldIds.receivableModule
                    : calculatedFieldIds.module),
            )
            .map((f) => ({
              field_id: f.id,
              name: f.name,
              kind: (f.config.kind as string) ?? "formula",
              result_type: "decimal",
              value:
                f.config.repair === null
                  ? (calculatedValues(f.module_id)[f.id] ?? null)
                  : null,
              state: f.config.repair ? "needs_repair" : "ok",
              repair_reason: null,
              explanation: { operands: [], links: [] },
            })),
        },
      });
    }
    const calcCheckMatch =
      /^\/api\/modules\/([0-9a-f-]{36})\/calculated-field-checks$/.exec(path);
    if (calcCheckMatch && method === "POST") {
      const targetModuleId = calcCheckMatch[1];
      const body = request.postDataJSON() as {
        name?: string;
        expression: string;
      };
      state.checks.push(body);
      const refusal = refusalFor(body.expression);
      if (refusal)
        return route.fulfill({ status: 422, json: { detail: refusal } });
      return route.fulfill({
        json: {
          expression: storedExpression(body.expression, targetModuleId),
          kind:
            targetModuleId === calculatedFieldIds.receivableModule
              ? "rollup"
              : "formula",
          result_type: "decimal",
          preview: {
            record_id:
              targetModuleId === calculatedFieldIds.receivableModule
                ? calculatedFieldIds.receivableRecord
                : calculatedFieldIds.record,
            value:
              options.checkPreviewValue !== undefined
                ? options.checkPreviewValue
                : targetModuleId === calculatedFieldIds.receivableModule
                  ? "955000"
                  : "17750",
          },
          warnings: options.d9Warnings ?? [],
        },
      });
    }
    const moduleGuardsMatch = /^\/api\/modules\/([0-9a-f-]{36})\/guards$/.exec(
      path,
    );
    if (moduleGuardsMatch && method === "GET") {
      return route.fulfill({ json: pageOf([], { limit: 100 }) });
    }
    const calcCreateMatch =
      /^\/api\/modules\/([0-9a-f-]{36})\/calculated-fields$/.exec(path);
    if (calcCreateMatch && method === "POST") {
      const targetModuleId = calcCreateMatch[1];
      const body = request.postDataJSON() as {
        name: string;
        expression: string;
      };
      state.creates.push(body);
      const refusal = refusalFor(body.expression);
      if (refusal)
        return route.fulfill({ status: 422, json: { detail: refusal } });
      const field = wireField({
        id: calculatedFieldIds.created,
        module_id: targetModuleId,
        name: body.name,
        type: "calculated",
        position: state.fields.length,
        config: {
          expression: storedExpression(body.expression, targetModuleId),
          kind:
            targetModuleId === calculatedFieldIds.receivableModule
              ? "rollup"
              : "formula",
          result_type: "decimal",
          repair: null,
        },
        added_by_department_id: calculatedFieldIds.department,
      });
      state.fields.push(field);
      return route.fulfill({
        status: 201,
        json: detail(field),
      });
    }
    const linkCreateMatch = /^\/api\/modules\/([0-9a-f-]{36})\/links$/.exec(
      path,
    );
    if (linkCreateMatch && method === "POST") {
      const targetModuleId = linkCreateMatch[1];
      const body = request.postDataJSON() as {
        name: string;
        target_module_id: string;
        multiple_targets: boolean;
        multiple_sources: boolean;
      };
      state.linkCreates.push({ moduleId: targetModuleId, ...body });
      if (options.linkRefusal) {
        return route.fulfill({
          status: options.linkRefusal.status,
          json: { detail: options.linkRefusal.detail },
        });
      }
      const created = {
        ...wireField({
          id: calculatedFieldIds.createdLink,
          module_id: targetModuleId,
          name: body.name,
          type: "relationship",
          position: state.links.length + 10,
          added_by_department_id: calculatedFieldIds.department,
        }),
        relationship_target_module_id: body.target_module_id,
        relationship_multiple_targets: body.multiple_targets,
        relationship_multiple_sources: body.multiple_sources,
        is_deleted: false,
      };
      state.links.push(created);
      return route.fulfill({ status: 201, json: detail(created) });
    }
    const linkDeleteMatch = /^\/api\/links\/([0-9a-f-]{36})$/.exec(path);
    if (linkDeleteMatch && method === "DELETE") {
      const linkId = linkDeleteMatch[1];
      state.linkDeletes.push(linkId);
      if (options.linkDeleteInUse && options.linkDeleteInUse.length > 0) {
        const target = state.links.find((l) => l.id === linkId);
        return route.fulfill({
          status: 409,
          json: {
            detail: {
              code: "field_in_use",
              message: `${target?.name ?? "The link"} is used by calculated fields`,
              dependents: options.linkDeleteInUse,
            },
          },
        });
      }
      const idx = state.links.findIndex((l) => l.id === linkId);
      if (idx >= 0) state.links.splice(idx, 1);
      return route.fulfill({ status: 204 });
    }
    const calculatedField =
      /^\/api\/calculated-fields\/([0-9a-f-]{36})$/.exec(path)?.[1] ?? null;
    if (calculatedField && method === "DELETE") {
      state.deletes.push(calculatedField);
      if (options.dependentForDelete) {
        const target = state.fields.find(
          (field) => field.id === calculatedField,
        );
        return route.fulfill({
          status: 409,
          json: {
            detail: {
              code: "field_in_use",
              message: `${target?.name ?? "The field"} is used by other calculated fields`,
              dependents: [
                {
                  kind: "calculated_field",
                  id: options.dependentForDelete.id,
                  name: options.dependentForDelete.name,
                },
              ],
            },
          },
        });
      }
      const index = state.fields.findIndex(
        (field) => field.id === calculatedField,
      );
      if (index >= 0) state.fields.splice(index, 1);
      return route.fulfill({ status: 204 });
    }
    return route.fulfill({ status: 404, json: { detail: "Not found" } });
  });

  await signedInAs(page, calculatedFieldViewers[options.viewer ?? "manager"]);
  return { state };
}
