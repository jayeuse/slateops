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
  name: string;
  position: number;
  /** A non-null value puts the field in repair (section 3). */
  repair?: Record<string, unknown> | null;
};

export type CalculatedFieldsApiOptions = {
  viewer?: keyof typeof calculatedFieldViewers;
  calculated?: readonly SeededCalculatedField[];
  /** Makes DELETE answer `409 field_in_use` with this reader. */
  dependentForDelete?: { id: string; name: string } | null;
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
  const seeded = (options.calculated ?? []).map((field) =>
    wireField({
      id: field.id,
      module_id: calculatedFieldIds.module,
      name: field.name,
      type: "calculated",
      position: field.position,
      config: {
        // The stored form the server keeps: ids, not names (section 2).
        expression: `{f:${calculatedFieldIds.salary}} - {f:${calculatedFieldIds.tax}}`,
        kind: "formula",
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
    ...(options.calculated ?? []).map((field) => ({
      field_id: field.id,
      // A calculated column's expected type is its result type (section 5).
      expected_type: "decimal" as const,
    })),
  ];
  const columnIds = columns.map((column) => column.field_id);
  const state = {
    /** Every live field the catalog returns; a create appends to it. */
    fields: [...baseFields, ...seeded],
    checks: [] as { name?: string; expression: string }[],
    creates: [] as { name: string; expression: string }[],
    deletes: [] as string[],
  };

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

  const storedExpression = (expression: string) =>
    expression.replace(/\{([^}]*)\}/g, (whole, token: string) => {
      const field = fieldForToken(token);
      return field ? `{f:${field.id}}` : whole;
    });

  const calculatedValues = () => {
    const values: Record<string, unknown> = {};
    for (const field of state.fields) {
      if (field.type !== "calculated") continue;
      if (field.config.repair !== null && field.config.repair !== undefined)
        continue;
      // Salary 23000 less Tax 5250.
      values[field.id] = "17750";
    }
    return values;
  };

  const record = () =>
    wireRecord({
      id: calculatedFieldIds.record,
      module_id: calculatedFieldIds.module,
      data: {
        [calculatedFieldIds.employee]: "Lina Ford",
        [calculatedFieldIds.salary]: 23000,
        [calculatedFieldIds.tax]: 5250,
      },
      calculated: calculatedValues(),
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
          ],
          { limit: 100 },
        ),
      });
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
          ],
          { limit: 100 },
        ),
      });
    if (path === `/api/views/data-sources/${calculatedFieldIds.module}/fields`)
      return route.fulfill({
        json: pageOf(state.fields, {
          limit: Number(url.searchParams.get("limit") ?? 100),
          offset: Number(url.searchParams.get("offset") ?? 0),
        }),
      });
    if (path === "/api/views" && method === "GET")
      return route.fulfill({ json: pageOf([view], { limit: 100 }) });
    if (path === `/api/views/${calculatedFieldIds.view}` && method === "GET")
      return route.fulfill({ json: view });
    if (path === "/api/fields" && method === "GET")
      return route.fulfill({ json: pageOf([], { limit: 100 }) });
    const singleField =
      /^\/api\/fields\/([0-9a-f-]{36})$/.exec(path)?.[1] ?? null;
    if (singleField && method === "GET") {
      const field = state.fields.find((item) => item.id === singleField);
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
        limit?: number;
        offset?: number;
      };
      return route.fulfill({
        json: pageOf([record()], {
          limit: body.limit ?? 25,
          offset: body.offset ?? 0,
          total: 1,
        }),
      });
    }
    if (
      path ===
        `/api/modules/${calculatedFieldIds.module}/calculated-field-checks` &&
      method === "POST"
    ) {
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
          expression: body.expression,
          kind: "formula",
          result_type: "decimal",
          preview: { record_id: calculatedFieldIds.record, value: "17750" },
          warnings: [],
        },
      });
    }
    if (
      path === `/api/modules/${calculatedFieldIds.module}/calculated-fields` &&
      method === "POST"
    ) {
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
        module_id: calculatedFieldIds.module,
        name: body.name,
        type: "calculated",
        position: state.fields.length,
        config: {
          expression: storedExpression(body.expression),
          kind: "formula",
          result_type: "decimal",
          repair: null,
        },
        added_by_department_id: calculatedFieldIds.department,
      });
      state.fields.push(field);
      return route.fulfill({ status: 201, json: detail(field) });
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
