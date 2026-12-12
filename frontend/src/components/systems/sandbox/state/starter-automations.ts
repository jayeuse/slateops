import {
  createModuleAutomation,
  listModuleAutomations,
} from "@/components/systems/openview/adapters/rules-api";
import type { Design } from "../domain/model";
import {
  createStarterAutomations,
  type StarterAutomationClient,
  type StarterAutomationResult,
} from "../domain/starter-automations";
import type { SandboxBinding } from "./lifecycle-api";

/**
 * The OpenView create route always starts an automation off (D12), so no
 * `enabled` field is sent with a starter. The read lists every name the
 * module holds (the route caps a module at 50 automations) so a starter that
 * already exists is never created twice (AP-10).
 */
const client: StarterAutomationClient = {
  async listModuleAutomations(moduleId) {
    const page = await listModuleAutomations(moduleId, {
      limit: 100,
      deleted: "exclude",
    });
    return page.items.map((item) => ({ name: item.name }));
  },
  createModuleAutomation: (input) => createModuleAutomation(input),
};

/** Creates the published template's starter automations, off (AP-10, AC-25). */
export function addStarterAutomations(
  design: Design,
  bindings: readonly SandboxBinding[],
): Promise<StarterAutomationResult> {
  return createStarterAutomations({ design, bindings, client });
}
