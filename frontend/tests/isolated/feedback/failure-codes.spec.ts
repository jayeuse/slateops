import { expect, test } from "@playwright/test";

import { CalculatedFieldDeleteContent } from "../../../src/components/systems/openview/components/calculated-field-delete-dialog";
import { CalculatedFieldEditorBody } from "../../../src/components/systems/openview/components/calculated-field-editor";
import { ConnectionSimpleFields } from "../../../src/components/systems/openview/components/calculated-link-simple-body";
import { GuardDeleteContent } from "../../../src/components/systems/openview/components/guard-editor";
import { pickerStatus } from "../../../src/components/systems/openview/components/sheet-link-picker";
import { GroupChips } from "../../../src/components/systems/access/components/people-row-parts";
import { TemplateDepartmentForm } from "../../../src/components/systems/sandbox/components/template-department-dialog";
import { templateDepartmentGroups } from "../../../src/components/systems/sandbox/domain/template-merge";
import { LiveRecordInspector } from "../../../src/components/systems/openview/components/record-sheet";
import { staticMarkup } from "../sandbox/static-markup";

const requestId = "019a4c2e-7b1d-7c3e-9f00-4f9c2e1a0b2c";
const code = "2e1a0b2c";
const message = "The action failed. Try again.";

const templateGroups = templateDepartmentGroups();
const salesDepartment = templateGroups
  .flatMap((group) => group.departments)
  .find((item) => item.name === "Sales")!;

const samplePeopleRow = {
  user: {
    id: "00000000-0000-4000-8000-000000000001",
    email: "member@example.test",
    username: "member",
    status: "active" as const,
    role: "member" as const,
    display_name: "Member",
    job_title: null,
    sponsor_user_id: null,
    expires_at: null,
    invitation_sent_at: null,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    deleted_at: null,
    is_deleted: false,
    performed_by: null,
    avatar_url: null,
    active_session_count: 0,
    mfa_verified_totp: null,
    mfa_observed_at: null,
    last_sign_in_at: null,
    last_active_at: null,
  },
  name: "Member",
  state: {
    id: "active" as const,
    label: "Active",
    tone: "success" as const,
    expiresSoon: false,
  },
  groups: [],
  departments: [],
  allDepartments: false,
};

const cases: {
  name: string;
  render: (reference: string | undefined) => string;
}[] = [
  {
    name: "CalculatedFieldDeleteContent",
    render: (errorReference) =>
      staticMarkup(CalculatedFieldDeleteContent, {
        fieldName: "Tax rate",
        moduleName: "Paylist",
        dependents: null,
        error: message,
        errorReference,
        deleting: false,
        onCancel: () => undefined,
        onConfirm: () => undefined,
        onEditDependent: () => undefined,
        titleAsPlainHeading: true,
      }),
  },
  {
    name: "GuardDeleteContent",
    render: (errorReference) =>
      staticMarkup(GuardDeleteContent, {
        guardName: "Non-negative budget",
        moduleName: "Receivable",
        error: message,
        errorReference,
        deleting: false,
        onCancel: () => undefined,
        onConfirm: () => undefined,
        titleAsPlainHeading: true,
      }),
  },
  {
    name: "CalculatedFieldEditorBody",
    render: (formErrorReference) =>
      staticMarkup(CalculatedFieldEditorBody, {
        mode: "create",
        moduleName: "Paylist",
        titleText: "New calculation for everyone on Paylist",
        descriptionText:
          "Everyone who can open a Paylist record sees this value.",
        name: "Bonus",
        onNameChange: () => undefined,
        nameError: null,
        expression: "{Salary} * 0.1",
        onExpressionChange: () => undefined,
        onExpressionKeyDown: () => undefined,
        markedNames: [],
        operandFields: [],
        fieldsLoading: false,
        fieldsError: false,
        resultLine: null,
        warnings: [],
        expressionRefusal: null,
        expressionInvalid: false,
        formError: message,
        formErrorReference,
        staleConflict: false,
        onReloadField: () => undefined,
        saving: false,
        onCancel: () => undefined,
        onSubmit: () => undefined,
        titleAsPlainHeading: true,
      }),
  },
  {
    name: "ConnectionSimpleFields",
    render: (formErrorReference) =>
      staticMarkup(ConnectionSimpleFields, {
        moduleName: "Paylist",
        ownerName: "Paylist",
        autoName: "Receivable",
        picked: false,
        onPick: () => undefined,
        onSwap: () => undefined,
        name: "",
        onNameChange: () => undefined,
        nameError: null,
        targetModuleId: "",
        onTargetModuleChange: () => undefined,
        targetModules: [],
        modulesLoading: false,
        modulesError: false,
        multipleTargets: false,
        multipleSources: true,
        formError: message,
        formErrorReference,
        saving: false,
      }),
  },
  {
    name: "pickerStatus",
    render: (reference) =>
      staticMarkup(
        (props: { reference: string | undefined }) =>
          pickerStatus({
            searching: false,
            empty: false,
            failed: true,
            noMatch: "No records match.",
            failure: message,
            reference: props.reference,
          }),
        { reference },
      ),
  },
  {
    name: "TemplateDepartmentForm",
    render: (failureReference) =>
      staticMarkup(TemplateDepartmentForm, {
        formId: "template",
        groups: templateGroups,
        department: salesDepartment,
        name: "Sales 2",
        takenLine: null,
        nameRefusal: null,
        limitReason: null,
        holdReason: null,
        failure: message,
        failureReference,
        onChoose: () => undefined,
        onNameChange: () => undefined,
        onAdd: () => undefined,
        onCancel: () => undefined,
      }),
  },
  {
    name: "GroupChips",
    render: (reference) =>
      staticMarkup(GroupChips, {
        row: {
          ...samplePeopleRow,
          membership: {
            groups: [],
            departments: [],
            loaded: 0,
            total: 0,
            hasMore: false,
            loading: false,
            loadingMore: false,
            recovering: false,
            denied: false,
            error: message,
            reference,
            retryFirstPage: true,
            loadMore: async () => undefined,
            retry: async () => undefined,
          },
        },
      }),
  },
  {
    name: "LiveRecordInspector",
    render: (inspectionErrorReference) =>
      staticMarkup(LiveRecordInspector, {
        region: undefined,
        actionsSlot: null,
        menuItems: null,
        record: null,
        recordLoading: false,
        recordError: "",
        recordErrorReference: undefined,
        inspectionLoading: false,
        inspectionError: message,
        inspectionErrorReference,
        fields: [],
        onRetryRecord: () => undefined,
      }),
  },
];

for (const entry of cases) {
  test(`${entry.name} shows the error code only when a reference is present`, () => {
    const withReference = entry.render(requestId);
    expect(withReference).toContain(message);
    expect(withReference).toContain(`aria-label="Copy error code ${code}"`);

    const withoutReference = entry.render(undefined);
    expect(withoutReference).toContain(message);
    expect(withoutReference).not.toContain("Copy error code");
  });
}
