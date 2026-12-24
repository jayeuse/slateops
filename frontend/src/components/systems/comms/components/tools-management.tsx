"use client";
import { useRef, useState } from "react";
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
} from "@/components/ui/card";
import { ToolAdvanced } from "./tool-advanced";
import { Alert } from "@/components/ui/alert";
import { Separator } from "@/components/ui/separator";
import { Button } from "@/components/ui/button";
import { DisabledReason } from "@/components/ui/disabled-reason";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import {
  Field,
  FieldDescription,
  FieldLabel,
  FieldSet,
  FieldLegend,
} from "@/components/ui/field";
import type * as C from "../contract/types";
import {
  DEFAULT_COMMS_SETTINGS,
  settingsView,
  type CommsSettingKey,
} from "../domain/configuration";
import { parseTemplateImport } from "../domain/template-import";
import {
  ConfigurationFrame,
  type ConfigurationFrameProps,
} from "./configuration-frame";
import { SettingsFields, SETTINGS_LABELS } from "./settings-fields";
import { useCommsWorkspaceView } from "../state/use-comms-workspace";
import { useCommsClient } from "../state/client-context";
import {
  useCommsRead,
  useCommsCommands,
  messageFromCommsError,
  isCommsConflict,
  STALE_PREVIEW_MESSAGE,
} from "../state/runtime";
import { complete } from "../state/workspace-view";
import { wireSettingKey, wireSettings } from "../state/settings-wire";
import { useErrorText } from "@/lib/use-error-text";
import { saveFile } from "@/lib/save-file";

export function ManagementTools({
  embedded,
  channelId,
  opener,
  onClose,
}: {
  embedded?: ConfigurationFrameProps["embedded"];
  channelId?: string;
  opener: HTMLElement | null;
  onClose: () => void;
}) {
  const workspace = useCommsWorkspaceView();
  const { channels, people, configuration: config } = workspace;
  const { run, isPending } = useCommsCommands();
  // Only an organization admin manages the workspace.
  const canManage = useCommsClient().managedDepartmentIds === "all";
  const [active, setActive] = useState("");
  const version = useRef<string | null>(null);
  const acceptedTemplate = useRef<C.Versioned<C.Template> | null>(null);
  const [name, setName] = useState("New template");
  const [description, setDescription] = useState("");
  const [json, setJson] = useState("{}");
  const [keys, setKeys] = useState<CommsSettingKey[]>([]);
  const [targets, setTargets] = useState<string[]>(
    channelId ? [channelId] : [],
  );
  const [edited, setEdited] = useState(false);
  const [errorFailure, setError] = useErrorText();
  const error = errorFailure?.message ?? "";
  const [status, setStatus] = useState("");
  const [filter, setFilter] = useState("");
  const [fieldSearch, setFieldSearch] = useState("");
  const [preview, setPreview] = useState<{
    templateId: string;
    request: C.TemplateApplyRequest;
    response: C.Versioned<C.TemplateApplyPreview>;
  }>();
  const resource = useCommsRead(
    `management:${targets.join(":")}`,
    async (client, signal) => {
      const templates = await complete((offset) =>
        client.listTemplates({ limit: 100, offset }, { signal }),
      );
      return { templates };
    },
  );
  const noTemplates = resource.data?.templates.length === 0;
  function parse() {
    return parseTemplateImport(
      `{"name":${JSON.stringify(name)},"description":${JSON.stringify(description)},"settings":${json}}`,
    );
  }
  let parsed: C.TemplateImport["settings"] = {};
  try {
    parsed = parse().settings;
  } catch {
    /* Invalid JSON stays editable; commands refuse it. */
  }
  const values = { ...DEFAULT_COMMS_SETTINGS, ...settingsView(parsed) };
  const fields = (
    Object.keys(DEFAULT_COMMS_SETTINGS) as CommsSettingKey[]
  ).filter(
    (key) =>
      key !== "dmRule" &&
      SETTINGS_LABELS[key].toLowerCase().includes(fieldSearch.toLowerCase()),
  );
  function changeJson(value: string) {
    setJson(value);
    setPreview(undefined);
    setEdited(true);
  }
  async function load(id: string) {
    setError("");
    try {
      const template = await run(`template-read:${id}`, (client, signal) =>
        client.getTemplate(id, { signal }),
      );
      setActive(id);
      version.current = template.etag;
      acceptedTemplate.current = template;
      setName(template.data.name);
      setDescription(template.data.description);
      setJson(JSON.stringify(template.data.settings, null, 2));
      setKeys(
        Object.keys(settingsView(template.data.settings)) as CommsSettingKey[],
      );
      setEdited(false);
      setPreview(undefined);
    } catch (failure) {
      setError(
        messageFromCommsError(failure, "The template could not be loaded."),
        failure,
      );
    }
  }
  async function saveTemplate() {
    setError("");
    setStatus("");
    try {
      const request = parse();
      const template = await run("template-save", async (client, signal) => {
        const id = active || acceptedTemplate.current?.data.id;
        const etag = version.current ?? acceptedTemplate.current?.etag;
        const result =
          id && etag
            ? await client.saveTemplate(id, request, { signal, if_match: etag })
            : await client.createTemplate(request, { signal });
        acceptedTemplate.current = result;
        version.current = result.etag;
        return result;
      });
      setActive(template.data.id);
      setEdited(false);
      setStatus("Template saved.");
      resource.reload();
      return true;
    } catch (failure) {
      setError(
        messageFromCommsError(
          failure,
          "The template could not be saved. Your draft is still here.",
        ),
        failure,
      );
      return false;
    }
  }
  async function previewChanges() {
    if (edited || !active) {
      setError("Save the template before previewing changes.");
      return;
    }
    if (!targets.length || !keys.length) {
      setError("Select channels and at least one setting.");
      return;
    }
    setError("");
    try {
      const request = {
        conversation_ids: targets,
        keys: keys.map(wireSettingKey),
        capability_keys: [],
      };
      const response = await run("template-preview", (client, signal) =>
        client.previewTemplateApply(active, request, { signal }),
      );
      setPreview({ templateId: active, request, response });
    } catch (failure) {
      setError(
        messageFromCommsError(failure, "The changes could not be previewed."),
        failure,
      );
    }
  }
  async function apply() {
    if (!preview) return;
    setError("");
    try {
      await run("template-apply", async (client, signal) => {
        await client.applyTemplate(preview.templateId, preview.request, {
          signal,
          if_match: preview.response.etag,
        });
        setPreview(undefined);
      });
      setStatus("Selected settings applied.");
      resource.reload();
    } catch (failure) {
      if (isCommsConflict(failure)) setPreview(undefined);
      setError(
        messageFromCommsError(
          failure,
          "The settings could not be applied. Preview the current state again.",
          STALE_PREVIEW_MESSAGE,
        ),
        failure,
      );
    }
  }
  function resetDefaults() {
    const reset = Object.fromEntries(
      [...new Set([...Object.keys(settingsView(parsed)), ...keys])].map(
        (key) => [key, DEFAULT_COMMS_SETTINGS[key as CommsSettingKey]],
      ),
    );
    changeJson(JSON.stringify(wireSettings(reset), null, 2));
    setStatus(
      "Default values staged. Save the template before previewing changes.",
    );
  }
  const editor = (
    <ToolAdvanced tool="templates" count={Number(edited)}>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          disabled={edited || isPending()}
          onClick={() => {
            setActive("");
            version.current = null;
            acceptedTemplate.current = null;
            setName("New template");
            setDescription("");
            changeJson("{}");
            setKeys([]);
          }}
        >
          New template
        </Button>
      </div>
      <Field>
        <FieldLabel htmlFor="tools-template-name">Template name</FieldLabel>
        <Input
          id="tools-template-name"
          value={name}
          onChange={(event) => {
            setName(event.target.value);
            setEdited(true);
            setPreview(undefined);
          }}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor="tools-template-description">
          Description
        </FieldLabel>
        <Input
          id="tools-template-description"
          value={description}
          onChange={(event) => {
            setDescription(event.target.value);
            setEdited(true);
            setPreview(undefined);
          }}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor="tools-settings-json">Settings JSON</FieldLabel>
        <Textarea
          id="tools-settings-json"
          className="min-h-40 font-mono text-xs"
          value={json}
          onChange={(event) => changeJson(event.target.value)}
          spellCheck={false}
        />
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          onClick={() => {
            try {
              setKeys(
                Object.keys(
                  settingsView(parse().settings),
                ) as CommsSettingKey[],
              );
              setStatus(
                "Settings imported into your draft. Save before applying.",
              );
              setError("");
            } catch {
              setError(
                "Settings JSON is invalid or contains unsupported fields.",
              );
            }
          }}
        >
          Validate import
        </Button>
        <Button
          variant="outline"
          onClick={() => {
            try {
              saveFile(
                new Blob([JSON.stringify(parse().settings, null, 2)], {
                  type: "application/json",
                }),
                "opencomms-settings.json",
              );
            } catch {
              setError(
                "Settings JSON is invalid or contains unsupported fields.",
              );
            }
          }}
        >
          Export settings
        </Button>
      </div>
      <Field>
        <FieldLabel htmlFor="tools-find-settings">Find settings</FieldLabel>
        <Input
          id="tools-find-settings"
          value={fieldSearch}
          onChange={(event) => setFieldSearch(event.target.value)}
        />
      </Field>
      <FieldSet className="bg-popover rounded-container grid max-h-56 grid-cols-1 gap-2 overflow-auto border p-3 shadow-xs sm:grid-cols-2">
        <FieldLegend>Fields to apply</FieldLegend>
        {fields.map((key) => (
          <Field
            key={key}
            className="min-h-11 flex-row items-center gap-2 xl:min-h-8"
          >
            <Checkbox
              id={`tools-field-${key}`}
              checked={keys.includes(key)}
              disabled={config.lockedSettings.includes(key)}
              onCheckedChange={(checked) => {
                setKeys(
                  checked
                    ? [...keys, key]
                    : keys.filter((item) => item !== key),
                );
                if (checked && !Object.hasOwn(parsed, wireSettingKey(key)))
                  changeJson(
                    JSON.stringify(
                      { ...parsed, ...wireSettings({ [key]: values[key] }) },
                      null,
                      2,
                    ),
                  );
                setPreview(undefined);
              }}
            />
            <FieldLabel
              htmlFor={`tools-field-${key}`}
              className="flex min-h-11 items-center xl:min-h-8"
            >
              {SETTINGS_LABELS[key]}
              {config.lockedSettings.includes(key)
                ? " · Locked by workspace"
                : ""}
            </FieldLabel>
          </Field>
        ))}
      </FieldSet>
      <SettingsFields
        keys={keys}
        values={values}
        overrides={settingsView(parsed)}
        locked={config.lockedSettings}
        workspace={false}
        people={people}
        onChange={(key, value) =>
          changeJson(
            JSON.stringify(
              { ...parsed, ...wireSettings({ [key]: value }) },
              null,
              2,
            ),
          )
        }
      />
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          disabled={!canManage || isPending()}
          onClick={resetDefaults}
        >
          Reset to default
        </Button>
      </div>
    </ToolAdvanced>
  );
  return (
    <ConfigurationFrame
      embedded={embedded}
      scroll={false}
      className="max-sm:[&_button]:min-h-11 max-sm:[&_button]:min-w-11"
      title="Channel templates"
      description="Copy chosen settings from a saved template to several channels. Messages and members stay as they are."
      opener={opener}
      onClose={onClose}
      dirty={edited}
      onSave={edited ? saveTemplate : undefined}
      saveLabel="Save template"
      disabled={!canManage || isPending()}
      disabledReason={
        canManage
          ? "Finish the current change first."
          : "Only a workspace manager can save templates."
      }
    >
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain xl:overflow-hidden">
        {(edited || !canManage || error || resource.error || status) && (
          <div className="flex shrink-0 flex-col gap-3 px-5 pt-4 sm:px-6">
            {edited && (
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  onClick={() => {
                    if (active) void load(active);
                    else {
                      setName("New template");
                      setDescription("");
                      setJson("{}");
                      setKeys([]);
                      setEdited(false);
                    }
                  }}
                >
                  Discard template draft
                </Button>
              </div>
            )}
            {!canManage && (
              <Alert role="alert" variant="warning">
                Workspace management access is required to change these
                settings.
              </Alert>
            )}
            {(error || resource.error) && (
              <Alert
                role="alert"
                variant="destructive"
                reference={error ? errorFailure?.reference : resource.reference}
              >
                {error || "Templates could not be loaded."}
                {resource.error && (
                  <Button variant="outline" onClick={resource.reload}>
                    Try again
                  </Button>
                )}
              </Alert>
            )}
            {status && (
              <Alert role="status" variant="success">
                {status}
              </Alert>
            )}
          </div>
        )}
        <div className="grid min-h-0 flex-1 grid-cols-1 xl:grid-cols-2 xl:overflow-hidden">
          <section
            aria-label="Template and target channels"
            data-slot="tool-pane"
            className="xl:border-border flex min-w-0 flex-col gap-4 p-5 sm:p-6 xl:min-h-0 xl:overflow-y-auto xl:overscroll-contain xl:border-r"
          >
            <Field>
              <FieldLabel htmlFor="tools-template">Template</FieldLabel>
              <NativeSelect
                id="tools-template"
                aria-describedby={
                  noTemplates ? "tools-template-empty" : undefined
                }
                className="w-full"
                value={active}
                disabled={edited || isPending()}
                onChange={(event) => void load(event.target.value)}
              >
                <NativeSelectOption value="">
                  Choose a template
                </NativeSelectOption>
                {resource.data?.templates.map((template) => (
                  <NativeSelectOption key={template.id} value={template.id}>
                    {template.name}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
              {noTemplates && (
                <FieldDescription id="tools-template-empty">
                  No templates yet. Create one in Advanced settings.
                </FieldDescription>
              )}
            </Field>
            <Field>
              <FieldLabel htmlFor="tools-find-channels">
                Find channels
              </FieldLabel>
              <Input
                id="tools-find-channels"
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
              />
            </Field>
            <FieldSet className="flex flex-col gap-2">
              <FieldLegend>Target channels</FieldLegend>
              {channels
                .filter((channel) =>
                  channel.name.toLowerCase().includes(filter.toLowerCase()),
                )
                .map((channel) => (
                  <Field
                    key={channel.id}
                    className="min-h-11 flex-row items-center gap-2 xl:min-h-8"
                  >
                    <Checkbox
                      id={`tools-target-${channel.id}`}
                      checked={targets.includes(channel.id)}
                      onCheckedChange={(checked) => {
                        setTargets(
                          checked
                            ? [...targets, channel.id]
                            : targets.filter((id) => id !== channel.id),
                        );
                        setPreview(undefined);
                      }}
                    />
                    <FieldLabel
                      htmlFor={`tools-target-${channel.id}`}
                      className="flex min-h-11 flex-1 items-center xl:min-h-8"
                    >
                      #{channel.name}
                      {channel.archived ? " · Archived" : ""}
                    </FieldLabel>
                  </Field>
                ))}
            </FieldSet>
            {/* Without a template there is nothing to preview; the hint says why. */}
            <div className="flex flex-wrap gap-2">
              <DisabledReason
                reason={
                  noTemplates
                    ? "No templates yet. Create one in Advanced settings."
                    : undefined
                }
                reasonId="tools-template-empty"
              >
                <Button
                  variant="outline"
                  disabled={isPending()}
                  onClick={() => void previewChanges()}
                >
                  Preview changes
                </Button>
              </DisabledReason>
            </div>
            {editor}
          </section>
          <section
            aria-label="Change preview"
            data-slot="tool-pane"
            className="border-border flex min-w-0 flex-col gap-4 border-t p-5 sm:p-6 xl:min-h-0 xl:overflow-y-auto xl:overscroll-contain xl:border-t-0"
          >
            <h3 data-slot="section-title" className="text-sm font-semibold">
              Change preview
            </h3>
            {!preview ? (
              <p className="text-muted-foreground text-sm">
                Preview changes shows what changes in each channel. Messages and
                members stay as they are.
              </p>
            ) : (
              <Card
                aria-label="Change preview"
                className="bg-popover w-full shadow-xs"
              >
                <CardHeader>
                  <CardTitle>Change preview</CardTitle>
                  <CardDescription>
                    {preview.response.data.items.length} channels ·{" "}
                    {keys.length} selected fields. Membership stays unchanged.
                  </CardDescription>
                </CardHeader>
                <CardContent className="flex flex-col gap-3">
                  {preview.response.data.items.map((item) => (
                    <div key={item.conversation_id}>
                      <p className="font-medium">
                        #
                        {
                          channels.find(
                            (channel) => channel.id === item.conversation_id,
                          )?.name
                        }
                      </p>
                      {preview.request.keys.map((key) => (
                        <p key={key} className="text-xs break-words">
                          {key.replaceAll("_", " ")}:{" "}
                          {JSON.stringify(item.before[key]) ?? "Inherited"} →{" "}
                          {JSON.stringify(item.after[key])}
                          {item.skipped_locked_keys.includes(key)
                            ? " · Locked by workspace"
                            : ""}
                        </p>
                      ))}
                    </div>
                  ))}
                  <Separator />
                  {/* TASK-0061 rules 4 and 6. */}
                  <div className="flex flex-wrap gap-2">
                    <DisabledReason
                      stable
                      reason={
                        isPending("template-apply")
                          ? null
                          : !canManage
                            ? "Only a workspace manager can apply these settings."
                            : isPending()
                              ? "Finish the current change first."
                              : null
                      }
                    >
                      <Button
                        onClick={() => void apply()}
                        pending={isPending("template-apply")}
                        pendingLabel="Applying…"
                        disabled={!canManage || isPending()}
                      >
                        Apply selected settings
                      </Button>
                    </DisabledReason>
                  </div>
                </CardContent>
              </Card>
            )}
          </section>
        </div>
      </div>
    </ConfigurationFrame>
  );
}
