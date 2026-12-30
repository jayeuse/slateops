import {
  expect as baseExpect,
  test as base,
  type BrowserContext,
  type Locator,
  type Page,
  type Route,
} from "@playwright/test";
import { wireWorkspace } from "../../helpers/wire";
import { developmentLicense } from "./license";

// The shared `test` for HTTP specs. The auth gate reads `/api/auth/session`
// and the app navigation reads `/api/auth/me` on every signed-in page, and the
// synthetic dev server has no backend, so each browser context answers both
// with a signed-in administrator by default. A spec overrides them with
// `signedInAs(...)`, `signedInSession(...)`, or its own `page.route(...)` /
// `context.route(...)`: page routes win over context routes, and a later
// context route wins over this one. Contexts a spec opens itself with
// `browser.newContext()` get no default.

type AccessLevel = "read" | "write" | "manage";
type AccountRole = "admin" | "member" | "guest";
type AccessRow = {
  department_id: string;
  module_id: string | null;
  level: AccessLevel;
};
type MembershipBody = {
  org_id: string;
  name: string;
  slug: string;
  role: AccountRole;
};

/**
 * The organization every default identity belongs to. Its id is the default
 * `/api/workspace` id, so the shell's organization and membership agree.
 */
export const defaultOrganization = {
  org_id: "00000000-0000-4000-8000-000000000102",
  name: "Slate Operations",
  slug: "slateops",
} as const;

/** The `/api/auth/me` body: one account and its group access rows. */
export type SignedInIdentity = {
  id: string;
  role: AccountRole;
  access?: readonly AccessRow[];
  /** Owns the installation; defaults to true for an administrator. */
  operator?: boolean;
  /** Deployment mode reported by /api/auth/me; defaults to on_premise. */
  deployment_mode?: "on_premise" | "cloud";
};

/**
 * Builds the complete `/api/auth/me` body from an account's id, its role and
 * access in the current organization, and any other account fields. By
 * default the account belongs to `defaultOrganization` alone and has it open;
 * pass `memberships`, `pending_invitations` or `current_organization` (null
 * for none) to describe another situation. Every `/auth/me` mock uses it.
 */
export function authMeBody(
  identity: {
    id: string;
    // Loose on purpose: journeys keep their own literal types.
    role: string | null;
    access?: readonly unknown[];
    default_organization_blocked?:
      "mfa_required" | "ip_not_allowed" | "organization_required" | null;
    deployment_mode?: "on_premise" | "cloud";
    memberships?: readonly MembershipBody[];
    pending_invitations?: readonly (MembershipBody & {
      id: string;
      expires_at: string;
    })[];
    current_organization?:
      (MembershipBody & { access: unknown[]; owner?: boolean }) | null;
  } & Record<string, unknown>,
) {
  const {
    id,
    role,
    access = [],
    default_organization_blocked = null,
    deployment_mode = "on_premise",
    memberships,
    pending_invitations = [],
    current_organization,
    ...account
  } = identity;
  const organization = role ? { ...defaultOrganization, role } : null;
  const open =
    current_organization !== undefined
      ? current_organization
      : organization && { ...organization, access: [...access] };
  const current = open && {
    // A journey's administrator installed Slate Operations: it owns both levels.
    owner: open.role === "admin",
    ...open,
  };
  return {
    username: "signed_in_person",
    operator: role === "admin",
    deployment_mode,
    device_recovery_at: null,
    display_name: null,
    avatar_file_id: null,
    ...account,
    id,
    role: current ? current.role : null,
    access: current ? current.access : [],
    default_organization_blocked,
    memberships: memberships ?? (organization ? [organization] : []),
    pending_invitations,
    current_organization: current,
  };
}

export const defaultSignedInIdentity = authMeBody({
  id: "00000000-0000-4000-8000-000000000001",
  role: "admin",
});

/** Matches the event stream with or without its `org` parameter. */
export const eventStreamUrl = (url: URL) => url.pathname === "/api/events";
/**
 * The sidebar's department read (OpenView part A, DA2): every signed-in page
 * reads the departments in Sandbox order for the Departments section. Specs
 * that count a page's own department reads leave it out.
 */
export const isSidebarDepartmentRead = (url: URL) =>
  url.pathname === "/api/departments" &&
  url.searchParams.get("sort_by") === "created_at";
/** Matches the public look read with or without its `org` parameter. */
export const appearanceUrl = (url: URL) =>
  url.pathname === "/api/workspace/appearance";

/**
 * Answers the session read as signed out, for pages a signed-out person uses
 * (sign in, invitation setup, recovery). The base fixture's default is signed
 * in. A browser without session cookies has its refresh rejected, so the
 * refresh answers 401 as well.
 */
export async function signedOut(target: Page | BrowserContext): Promise<void> {
  await target.route("**/api/auth/session", (route) =>
    route.fulfill({ json: { authenticated: false } }),
  );
  await target.route("**/api/auth/refresh", (route) =>
    route.fulfill({ status: 401, json: { detail: "Unauthenticated" } }),
  );
}

/**
 * Answers `/api/auth/session` with a signed-in session for `userId`. Use it
 * alone when the spec owns `/api/auth/me` separately or keeps the default
 * identity; otherwise use `signedInAs`. Stateful, held, counted, or failing
 * session reads stay inline in the spec. The session admits
 * `defaultOrganization`, as the server does for anyone who can open a
 * workspace page; pass `organizationId: null` for an undecided person.
 */
export async function signedInSession(
  target: Page | BrowserContext,
  userId: string,
  options: { setupRequired?: boolean; organizationId?: string | null } = {},
): Promise<void> {
  await target.route("**/api/auth/session", (route) =>
    route.fulfill({
      json: {
        authenticated: true,
        user_id: userId,
        organization_id:
          options.organizationId === undefined
            ? defaultOrganization.org_id
            : options.organizationId,
        default_organization_blocked: null,
        setup_required: options.setupRequired ?? false,
      },
    }),
  );
}

/** Signs `identity` in: its session and its `/api/auth/me` identity. */
export async function signedInAs(
  target: Page | BrowserContext,
  identity: SignedInIdentity,
  options: { setupRequired?: boolean; organizationId?: string | null } = {},
): Promise<void> {
  await signedInSession(target, identity.id, {
    organizationId: defaultOrganization.org_id,
    ...options,
  });
  await target.route("**/api/auth/me", (route) =>
    route.fulfill({ json: authMeBody(identity) }),
  );
}

/**
 * Signs in the cloud server admin (operator with deployment_mode "cloud", no
 * organization, and optional MFA assurance level).
 */
export async function signedInAsServerAdmin(
  target: Page | BrowserContext,
  options: {
    id?: string;
    assuranceLevel?: "aal1" | "aal2";
    factors?: readonly {
      id: string;
      factor_type: string;
      status: "verified" | "unverified";
    }[];
  } = {},
): Promise<void> {
  const userId = options.id ?? "00000000-0000-4000-8000-000000000901";
  let assuranceLevel = options.assuranceLevel ?? "aal2";
  const factors = options.factors ?? [
    {
      id: "00000000-0000-4000-8000-000000000902",
      factor_type: "totp",
      status: "verified" as const,
    },
  ];
  await signedInSession(target, userId, { organizationId: null });
  await target.route("**/api/auth/me", (route) =>
    route.fulfill({
      json: authMeBody({
        id: userId,
        username: "server_admin",
        role: null,
        operator: true,
        deployment_mode: "cloud",
        memberships: [],
        pending_invitations: [],
        current_organization: null,
        default_organization_blocked: null,
      }),
    }),
  );
  await target.route("**/api/auth/mfa", (route) =>
    route.fulfill({
      headers: { "Cache-Control": "no-store" },
      json: {
        user_id: userId,
        assurance_level: assuranceLevel,
        required: true,
        policy_required: true,
        required_since: null,
        enrollment_deadline: null,
        factors: [...factors],
      },
    }),
  );
  await target.route("**/api/auth/mfa/factors/*/verification", (route) => {
    assuranceLevel = "aal2";
    return route.fulfill({
      json: { verified: true, access_token: null },
    });
  });
}

/**
 * A session that a journey changes while it runs: switch the signed-in
 * account, sign it out, fail its identity read, or hold its session reads.
 * Fixed sessions use `signedInAs`, `signedInSession` or `signedOut` instead.
 * Pass `identityRead: false` when the spec answers `/api/auth/me` itself.
 */
export async function controlledSession(
  target: Page | BrowserContext,
  identity: SignedInIdentity,
  options: { identityRead?: boolean } = {},
) {
  const session = {
    identity,
    signedIn: true,
    /** Any other status answers `/api/auth/me` with a private detail. */
    identityStatus: 200,
    /** While set, each session read waits for its release. */
    hold: null as ReturnType<typeof heldResponse> | null,
    /** Session reads that arrived while signed out. */
    signedOutReads: 0,
  };
  await target.route("**/api/auth/session", async (route) => {
    if (!session.signedIn) session.signedOutReads += 1;
    const hold = session.hold;
    if (hold) {
      hold.enter();
      await hold.released;
    }
    await route.fulfill({
      json: session.signedIn
        ? {
            authenticated: true,
            user_id: session.identity.id,
            organization_id: defaultOrganization.org_id,
            default_organization_blocked: null,
            setup_required: false,
          }
        : { authenticated: false },
    });
  });
  if (options.identityRead !== false)
    await target.route("**/api/auth/me", (route) =>
      session.identityStatus === 200
        ? route.fulfill({ json: authMeBody(session.identity) })
        : route.fulfill({
            status: session.identityStatus,
            json: { detail: "Private database detail must never be displayed" },
          }),
    );
  return session;
}

/**
 * Signs in an administrator of two organizations, `defaultOrganization` and
 * `other`, for journeys that switch between them. The identity read answers
 * for the organization the tab names, as the server does, and otherwise for
 * the session's active one. The journey may change `userId` or `hold`.
 */
export async function installMultiOrgSession(
  target: Page | BrowserContext,
  options: {
    other: Omit<MembershipBody, "role">;
    userId?: string;
  },
) {
  const home = { ...defaultOrganization, role: "admin" as const };
  const other = { ...options.other, role: "admin" as const };
  const session = {
    userId: options.userId ?? defaultSignedInIdentity.id,
    home,
    other,
    /** The session's active organization. */
    organization: home as typeof home | typeof other,
    /** The organizations picked, in order. */
    selected: [] as unknown[],
    /** While set, each session read waits for its release. */
    hold: null as ReturnType<typeof heldResponse> | null,
  };
  const identity = (tab?: string) => ({
    json: authMeBody({
      id: session.userId,
      role: "admin",
      memberships: [home, other],
      current_organization: {
        ...([home, other].find(({ org_id }) => org_id === tab) ??
          session.organization),
        access: [],
      },
    }),
  });
  await target.route("**/api/auth/me", (route) =>
    route.fulfill(identity(route.request().headers()["x-org"])),
  );
  await target.route("**/api/auth/session", async (route) => {
    if (session.hold) {
      session.hold.enter();
      await session.hold.released;
    }
    await route.fulfill({
      json: {
        authenticated: true,
        user_id: session.userId,
        organization_id: session.organization.org_id,
        default_organization_blocked: null,
        setup_required: false,
      },
    });
  });
  await target.route("**/api/auth/session/organization", (route) => {
    const picked: unknown = route.request().postDataJSON().org_id;
    session.selected.push(picked);
    session.organization = picked === other.org_id ? other : home;
    return route.fulfill(identity());
  });
  return session;
}

export const test = base.extend({
  context: async ({ context }, provide) => {
    // Registered first, so every other route wins: a request no route answers
    // gets the server's own 500, with its request ID. The synthetic server's
    // plain 500 has none, which means "the server did not answer" and shows
    // the shell banner (D3.2); only a spec's explicit abort or header-less
    // 500, 502 or 504 does that now.
    await context.route("**/api/**", (route) =>
      route.fulfill({
        status: 500,
        headers: answeredHeaders,
        contentType: "text/plain",
        body: "Internal Server Error",
      }),
    );
    await context.route("**/api/auth/session", (route) =>
      route.fulfill({
        json: {
          authenticated: true,
          user_id: defaultSignedInIdentity.id,
          organization_id: defaultOrganization.org_id,
          default_organization_blocked: null,
          setup_required: false,
        },
      }),
    );
    await context.route("**/api/auth/me", (route) =>
      route.fulfill({ json: defaultSignedInIdentity }),
    );
    // R16: the rules routes exist only in the cloud; on premise they answer 404.
    await context.route("**/api/auth/password-rules", (route) =>
      route.fulfill({ status: 404, json: { detail: "Not Found" } }),
    );
    await context.route("**/api/auth/session-rules", (route) =>
      route.fulfill({ status: 404, json: { detail: "Not Found" } }),
    );
    // The plan route too (docs/specs/cloud-accounts.md, P8).
    await context.route("**/api/auth/me/plan", (route) =>
      route.fulfill({ status: 404, json: { detail: "Not Found" } }),
    );
    // A signed-in tab saves its organization as the session's active one.
    await context.route("**/api/auth/session/organization", (route) => {
      const body: unknown = route.request().postDataJSON();
      const orgId =
        typeof body === "object" && body !== null && "org_id" in body
          ? String(body.org_id)
          : "";
      return orgId === defaultOrganization.org_id
        ? route.fulfill({ json: defaultSignedInIdentity })
        : route.fulfill({
            status: 403,
            json: {
              detail: {
                code: "organization_required",
                message: "An active organization membership is required",
              },
            },
          });
    });
    await context.route(appearanceUrl, (route) =>
      route.fulfill({
        headers: { "Cache-Control": "no-store" },
        json: { theme: "slate" },
      }),
    );
    // The shell reads the edition once (spec editions.md); the default is a
    // development installation with every feature. Edition specs use
    // `mockLicense(page, ...)`, whose page route wins.
    await context.route("**/api/license", (route) =>
      route.request().method() === "GET"
        ? route.fulfill({ json: developmentLicense() })
        : route.fallback(),
    );
    // Saved navigation branding uses the existing workspace read. Page-specific
    // routes still own their role-filtered profile and all workspace writes.
    await context.route("**/api/workspace", (route) =>
      route.request().method() === "GET"
        ? route.fulfill({
            json: wireWorkspace({
              id: "00000000-0000-4000-8000-000000000102",
              locale: "en-PH",
              timezone: "Asia/Manila",
              currency: "PHP",
              today: "2026-10-06",
              purge_enabled: false,
            }),
          })
        : route.fallback(),
    );
    // Settings → Sessions reads the own sign-in history (S4-C2); by default
    // none is recorded. Journeys that show events route it at page level.
    await context.route(
      (url) => url.pathname === "/api/auth/sign-in-events",
      (route) => {
        const url = new URL(route.request().url());
        return route.fulfill({
          headers: { "Cache-Control": "no-store" },
          json: {
            items: [],
            pagination: {
              limit: Number(url.searchParams.get("limit") ?? 10),
              offset: Number(url.searchParams.get("offset") ?? 0),
              count: 0,
              total: 0,
              has_more: false,
              total_is_capped: false,
            },
          },
        });
      },
    );
    // System health reads its 30-day timeline beside the status (S5-C3); by
    // default nothing is recorded yet. Journeys that show periods route it at
    // page level.
    await context.route(
      (url) => url.pathname === "/api/system/health-periods",
      (route) => {
        const url = new URL(route.request().url());
        return route.fulfill({
          headers: { "Cache-Control": "no-store" },
          json: {
            items: [],
            pagination: {
              limit: Number(url.searchParams.get("limit") ?? 5),
              offset: Number(url.searchParams.get("offset") ?? 0),
              count: 0,
              total: 0,
              has_more: false,
              total_is_capped: false,
            },
            oldest_sample_at: null,
          },
        });
      },
    );
    // An administrator's shell reads the system status for the email notice
    // (DEC-0042) on every signed-in route; by default email is set up, so no
    // notice shows. System health and Manage → Email journeys route it at
    // page level.
    await context.route(
      (url) => url.pathname === "/api/system/status",
      (route) =>
        route.fulfill({
          headers: { "Cache-Control": "no-store" },
          json: {
            parts: [
              { key: "data", status: "working" },
              { key: "signing_in", status: "working" },
              { key: "files", status: "working" },
              { key: "email", status: "set_up" },
            ],
            version: "0.1.0",
            checked_at: "2026-10-06T08:00:00Z",
            organization: null,
            installation: null,
          },
        }),
    );
    await context.route("**/api/notifications/unread-count", (route) =>
      route.fulfill({ json: { unread_count: 0 } }),
    );
    // The shell's Comms badge and the leader tab's alert check read these on
    // every signed-in route; journeys that vary them override at page level.
    await context.route(
      (url) => url.pathname === "/api/notifications",
      (route) => {
        const url = new URL(route.request().url());
        return route.request().method() === "GET"
          ? route.fulfill({
              json: {
                items: [],
                pagination: {
                  limit: Number(url.searchParams.get("limit") ?? 25),
                  offset: Number(url.searchParams.get("offset") ?? 0),
                  count: 0,
                  total: 0,
                  has_more: false,
                  total_is_capped: false,
                },
              },
            })
          : route.fallback();
      },
    );
    // The sidebar's Departments section reads these on every signed-in route
    // (docs/specs/openview-department-pages.md). By default the person reads
    // no module, so the section stays hidden; journeys that show departments
    // or open a module page route them at page level.
    const emptyPage = (url: URL) => ({
      items: [],
      pagination: {
        limit: Number(url.searchParams.get("limit") ?? 100),
        offset: Number(url.searchParams.get("offset") ?? 0),
        count: 0,
        total: 0,
        has_more: false,
        total_is_capped: false,
      },
    });
    await context.route(
      (url) =>
        url.pathname === "/api/departments" ||
        url.pathname === "/api/views/data-sources",
      (route) =>
        route.request().method() === "GET"
          ? route.fulfill({ json: emptyPage(new URL(route.request().url())) })
          : route.fallback(),
    );
    // The module page's quick filter counts its first choice field (OD14);
    // by default there are no counts, so the strip stays hidden.
    await context.route("**/api/records/aggregate-query", (route) => {
      const page = new URL(route.request().frame().url());
      const section = page.searchParams.get("section");
      if (page.pathname !== "/openview" || (section && section !== "views"))
        return route.fallback();
      const body = route.request().postDataJSON() as {
        limit?: number;
        offset?: number;
      };
      return route.fulfill({
        json: {
          items: [],
          pagination: {
            limit: body.limit ?? 12,
            offset: body.offset ?? 0,
            count: 0,
            total: 0,
            has_more: false,
            total_is_capped: false,
          },
        },
      });
    });
    // Only off Comms: there an unmocked bootstrap selects the sample runtime.
    await context.route("**/api/comms/bootstrap", (route) =>
      new URL(route.request().frame().url()).pathname.startsWith("/comms")
        ? route.fallback()
        : route.fulfill({
            headers: { "Cache-Control": "no-store" },
            json: {
              org_id:
                route.request().headers()["x-org"] ??
                defaultOrganization.org_id,
              user_id: defaultSignedInIdentity.id,
              categories: [],
              conversations: [],
            },
          }),
    );
    // The synthetic server has no event stream: proxied, it fails at a random
    // moment and the resync reloads whatever the journey is doing. Holding the
    // request keeps it connecting; specs that drive the stream override it.
    await context.route(eventStreamUrl, () => undefined);
    // Preferences are read under the verified session ID, which individual
    // journeys may override independently of this default navigation identity.
    // Full preferences mirror the strict preferences DTO; each context owns its state.
    type Preference = {
      theme: "light" | "dark" | "system";
      appearance: { motion: "system" | "reduce"; keyboard_shortcuts: boolean };
    };
    const preferences = new Map<string, Preference>();
    await context.route(
      /\/api\/users\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/preferences$/,
      async (route) => {
        const userId = new URL(route.request().url()).pathname.split("/")[3];
        let current: Preference = preferences.get(userId) ?? {
          theme: "light",
          appearance: { motion: "system", keyboard_shortcuts: true },
        };
        if (route.request().method() === "PATCH") {
          const body: unknown = route.request().postDataJSON();
          const object = (value: unknown): value is Record<string, unknown> =>
            typeof value === "object" &&
            value !== null &&
            !Array.isArray(value);
          if (
            !object(body) ||
            Object.keys(body).some(
              (key) => !["theme", "appearance"].includes(key),
            ) ||
            ("theme" in body &&
              !["light", "dark", "system"].includes(String(body.theme))) ||
            ("appearance" in body &&
              (!object(body.appearance) ||
                Object.keys(body.appearance).some(
                  (key) => !["motion", "keyboard_shortcuts"].includes(key),
                ) ||
                ("motion" in body.appearance &&
                  !["system", "reduce"].includes(
                    String(body.appearance.motion),
                  )) ||
                ("keyboard_shortcuts" in body.appearance &&
                  typeof body.appearance.keyboard_shortcuts !== "boolean")))
          ) {
            await route.fulfill({
              status: 422,
              json: { detail: "Invalid preference" },
            });
            return;
          }
          const appearance = object(body.appearance) ? body.appearance : {};
          current = {
            theme: (body.theme ?? current.theme) as Preference["theme"],
            appearance: {
              motion: (appearance.motion ??
                current.appearance
                  .motion) as Preference["appearance"]["motion"],
              keyboard_shortcuts: (appearance.keyboard_shortcuts ??
                current.appearance.keyboard_shortcuts) as boolean,
            },
          };
          preferences.set(userId, current);
        } else if (route.request().method() !== "GET") {
          await route.fulfill({
            status: 405,
            json: { detail: "Method not allowed" },
          });
          return;
        }
        await route.fulfill({
          headers: { "Cache-Control": "no-store" },
          json: { user_id: userId, ...current },
        });
      },
    );
    await provide(context);
  },
});

export { expect } from "@playwright/test";
export type { BrowserContext, Locator, Page, Route } from "@playwright/test";

/**
 * The event stream stays held by the context route above. A spec's catch-all
 * `/api/**` page route takes precedence over it, so it hands the stream back
 * with `route.fallback()`; answering it instead makes the stream fail at a
 * random moment, and its resync reloads whatever the journey is doing.
 */
/**
 * The administrator shell's system status read (DEC-0042 email notice).
 * Catch-all mocks pass it to the base fixture's answer, so no journey gets a
 * refused read it did not ask for.
 */
export function isSystemStatusRead(route: Route): boolean {
  return new URL(route.request().url()).pathname === "/api/system/status";
}

export function isEventStream(route: Route): boolean {
  return new URL(route.request().url()).pathname === "/api/events";
}

/**
 * Whether the page blocks a browser exit now: dispatches a cancelable
 * `beforeunload` and reports whether a listener prevented it.
 */
export function exitGuarded(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });
}

/**
 * Waits `frames` animation frames, so React commits the updates and effect
 * cleanups that already-settled promise handlers scheduled. Use it before a
 * check that must not run ahead of those commits; it waits for no event.
 */
export async function settleReact(page: Page, frames = 2): Promise<void> {
  await page.evaluate(
    (count) =>
      new Promise<void>((resolve) => {
        const step = (left: number): void => {
          if (left === 0) resolve();
          else requestAnimationFrame(() => step(left - 1));
        };
        step(count);
      }),
    frames,
  );
}

/**
 * A held mock response. The route handler calls `enter()` and awaits
 * `released`; the test awaits `entered`, acts, then calls `release()`.
 */
export function heldResponse() {
  let enter = () => {};
  let release = () => {};
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    entered,
    released,
    enter: () => enter(),
    release: () => release(),
  };
}

/**
 * Every response of Slate Operations' server carries `X-Request-ID`, of any
 * status; a 500, 502 or 504 without it came from something in front of the
 * server, and the shell shows its banner (D3.2, docs/specs/system-health.md).
 * The default context route answers an unmocked `/api` request as the server
 * does, with this ID. A mock of an error that the server answered sends
 * `answeredHeaders`; its message then shows the error code `answeredReference`
 * (S1).
 */
export const answeredRequestId = "019a4a3c-7d2e-7b10-8c4f-5e6d7f8a9b0c";
export const answeredHeaders = { "X-Request-ID": answeredRequestId } as const;
/** The last eight characters of `answeredRequestId`, as the message shows them. */
export const answeredReference = "7f8a9b0c";

/**
 * The announcer every modal dialog, sheet and alert dialog holds
 * (ServerConnectionAnnouncer, D4 item 11): an `sr-only` atomic status span
 * that speaks the banner's changes while the shell is inert.
 */
const connectionAnnouncer = 'span.sr-only[role="status"][aria-atomic="true"]';

/**
 * The status messages of a modal dialog or sheet, without its connection
 * announcer, so a check reads the modal's own message.
 */
export function modalStatus(modal: Locator): Locator {
  return modal
    .getByRole("status")
    .and(modal.locator(`:not(${connectionAnnouncer})`));
}

/**
 * The shell banner while the server does not answer (D3.1). Found by its role
 * attribute, not the accessibility tree: an open modal sheet hides the shell
 * from assistive technology, and the banner still shows on screen. The
 * modal's announcer says the same words and is left out.
 */
export function serverBanner(page: Page) {
  return page.locator(`[role="status"]:not(${connectionAnnouncer})`).filter({
    hasText:
      "Slate Operations cannot reach its server. Changes you make now may not save. It tries again on its own.",
  });
}

/** The error code of the answered request, the control that copies it. */
export function answeredCode(container: Locator): Locator {
  return container.getByRole("button", {
    name: `Copy error code ${answeredReference}`,
    exact: true,
  });
}

/** `container` shows the error code of the answered request (S1-C4). */
export async function expectAnsweredReference(
  container: Locator,
): Promise<void> {
  await baseExpect(answeredCode(container)).toBeVisible();
}

/** The page does not scroll sideways at the current viewport. */
export async function expectNoHorizontalScroll(page: Page): Promise<void> {
  baseExpect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth <=
        document.documentElement.clientWidth,
    ),
  ).toBe(true);
}

/** The page itself does not scroll at the current viewport; panels may. */
/**
 * The different heights of the rows in the open menus: one value when every
 * row follows the rule (DESIGN.md "Dialogs, sheets, and menus"). A row with
 * two lines grows, so measure menus with one-line rows.
 */
export async function menuRowHeights(page: Page): Promise<number[]> {
  const rows = page.locator('[role="menu"] [role^="menuitem"]');
  await baseExpect(rows.first()).toBeVisible();
  // offsetHeight ignores the scale of the opening motion.
  const heights = await rows.evaluateAll((items) =>
    items.map((item) => (item as HTMLElement).offsetHeight),
  );
  return [...new Set(heights)];
}

export async function expectNoPageScroll(page: Page): Promise<void> {
  baseExpect(
    await page.evaluate(() => {
      const main = document.getElementById("main-content");
      const root = document.documentElement;
      return {
        document: root.scrollHeight <= root.clientHeight,
        main: main ? main.scrollHeight <= main.clientHeight : true,
      };
    }),
  ).toEqual({ document: true, main: true });
}

/**
 * Replaces the browser `EventSource` with one that never connects or emits,
 * for journeys that drive the session gate and must not see a stream resync.
 */
export async function quietEventSource(page: Page): Promise<void> {
  await page.addInitScript(() => {
    class QuietEventSource extends EventTarget {
      close() {}
    }
    Object.defineProperty(window, "EventSource", { value: QuietEventSource });
  });
}

/** Asks the auth gate to verify the current session again, as a focus or retry does. */
export async function recheckSession(page: Page): Promise<void> {
  await page.evaluate(() =>
    window.dispatchEvent(new Event("slateops:session-recheck")),
  );
}
