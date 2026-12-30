"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { flushSync } from "react-dom";
import type { Route } from "next";
import {
  Search,
  LogOut,
  Menu,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  RotateCcw,
  Settings2,
  Sheet as SheetIcon,
  SlidersHorizontal,
  UserCircle,
  X,
} from "lucide-react";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";

import { useUserPreferences } from "@/components/theme-provider";
import { useOrganizationTheme } from "@/components/organization-theme-provider";
import { OrganizationMenu } from "@/components/organization-menu";
import { PersonAvatar } from "@/components/person-avatar";
import { authMeOptions } from "@/components/systems/openview/adapters/openview-queries";
import { NotificationBell } from "@/components/systems/platform/components/notification-bell";
import {
  CommsAttention,
  useCommsUnreadCount,
} from "@/components/systems/comms/components/comms-attention";
import {
  AppNavigation,
  navigationNoActiveFill,
  navigationActiveInk,
  navigationIconStroke,
  navigationRowSize,
  type NavigationSurface,
} from "@/components/app-navigation";
import { AppBreadcrumbs } from "@/components/app-breadcrumbs";
import { ServerConnectionBanner } from "@/components/server-connection-banner";
import { ShellAccountChecks } from "@/components/shell-account-checks";
import { isModulePage } from "@/components/department-navigation-model";
import { isMySheetsPage, isSheetPage } from "@/components/workspace-navigation";
import { HelpPanel } from "@/components/help/help-panel";
import {
  GuardedWorkspaceLink,
  WorkspaceNavigationGuardProvider,
  useWorkspaceNavigationRequest,
} from "@/components/workspace-navigation-guard";
import { releaseAllLocalAttachments } from "@/components/systems/shared/runtime/local-attachments";
import {
  clearVerifiedWorkspaceSessionSnapshot,
  registerWorkspaceSessionClear,
  WorkspaceSignOutProvider,
  useVerifiedWorkspaceUserId,
  useWorkspaceInteractionSuspended,
} from "@/components/systems/shared/runtime/workspace-identity";
import { WorkspaceLogo } from "@/components/systems/shared/runtime/workspace-logo";
import {
  workspaceBrandOptions,
  workspaceLogoOptions,
  subscribeWorkspaceBrand,
  manageKeys,
} from "@/components/systems/manage/adapters/manage-queries";
import { WorkspaceLogoBindingChanged } from "@/components/systems/manage/adapters/workspace-logo-api";
import type { WorkspaceBrand } from "@/components/systems/manage/adapters/workspace-api";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";
import { toast } from "@/components/ui/toast";
import { Button } from "@/components/ui/button";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
} from "@/components/ui/sidebar";
import { cn } from "@/lib/utils";
import { SkeletonMark, SkeletonAvatar } from "@/components/ui/skeleton-parts";
import {
  isCloud,
  membershipRoleLabels,
  requestSessionRecheck,
  signOut,
  type AuthMe,
} from "@/lib/auth-api";
import { subscribeWorkspaceUpdates } from "@/components/systems/shared/adapters/invalidation-events";
import { ApiError } from "@/lib/api";
import { apiErrorReference } from "@/lib/api-errors";
import { isSearchWorkspaceKey } from "@/lib/shortcuts";
import {
  SIDEBAR_COLLAPSED_KEY,
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_PREVIOUS_DEFAULT_WIDTH,
  SIDEBAR_WIDTH_KEY,
  SidebarResizeHandle,
  clampSidebarWidth,
  type SidebarResizeState,
} from "@/components/shell-sidebar-resize";

// Loaded only when the person opens "Create an organization" in the cloud.
const CreateOrganizationDialog = lazy(() =>
  import("@/components/create-organization-dialog").then((module) => ({
    default: module.CreateOrganizationDialog,
  })),
);
// Loaded only while a cloud lost-device wait runs or was stopped here.
const DeviceRecoveryBanner = lazy(() =>
  import("@/components/mfa-recovery/device-recovery-banner").then((module) => ({
    default: module.DeviceRecoveryBanner,
  })),
);

export function ShellDeviceRecoveryBanner({
  verifiedUserId,
  subscribe = true,
}: {
  verifiedUserId: string | null;
  subscribe?: boolean;
}) {
  const suspended = useWorkspaceInteractionSuspended();
  const queryClient = useQueryClient();
  const identity = useQuery({ ...authMeOptions(), enabled: !suspended });
  const self =
    !suspended && identity.data?.id === verifiedUserId
      ? identity.data
      : undefined;
  const cloud = isCloud(self);
  const deviceRecoveryAt = cloud ? (self?.deviceRecoveryAt ?? null) : null;
  const [stoppedFor, setStoppedFor] = useState<string | null>(null);
  const stopped =
    stoppedFor !== null &&
    (deviceRecoveryAt === null || deviceRecoveryAt === stoppedFor);

  useEffect(() => {
    if (!cloud || suspended || !subscribe) return;
    const refresh = () => {
      void queryClient.invalidateQueries({
        queryKey: authMeOptions().queryKey,
      });
    };
    return subscribeWorkspaceUpdates((event) => {
      if (
        event.type === "resync" ||
        event.entity === "in_app_notifications" ||
        event.entity === "users"
      )
        refresh();
    }, refresh);
  }, [cloud, suspended, subscribe, queryClient]);

  if (!cloud || (!deviceRecoveryAt && !stopped)) return null;
  return (
    <Suspense fallback={null}>
      <DeviceRecoveryBanner
        deviceRecoveryAt={deviceRecoveryAt}
        stopped={stopped}
        hasWorkspace={subscribe}
        onStopped={() => {
          setStoppedFor(deviceRecoveryAt);
          void queryClient.invalidateQueries({
            queryKey: authMeOptions().queryKey,
          });
        }}
      />
    </Suspense>
  );
}

export function AppShell({
  children,
  verifiedUserId,
  organizationId,
  onSwitchOrganization,
  onCreatedOrganization,
  onSignOutAccepted,
}: {
  children: ReactNode;
  verifiedUserId: string | null;
  organizationId: string | null;
  onSwitchOrganization: (orgId: string) => Promise<void>;
  onCreatedOrganization?: (created: AuthMe) => Promise<void>;
  onSignOutAccepted: () => void;
}) {
  const { device } = useUserPreferences();
  const [sidebarRemSize, setSidebarRemSize] = useState(16);
  useLayoutEffect(() => {
    setSidebarRemSize(
      parseFloat(getComputedStyle(document.documentElement).fontSize),
    );
  }, [device.textSize]);
  const sidebarScale = sidebarRemSize / 16;
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const router = useRouter();
  const isComms = pathname === "/comms";
  const isAccess = pathname === "/access";
  // A sheet's page is still at every width, the phone included: only its
  // grid pane scrolls (docs/specs/sheets.md P3, P5).
  const isSheet = isSheetPage(pathname, searchParams);
  // On desktop (1280px and up) the Sandbox fills the viewport and never
  // scrolls; its panels do. Phones and tablets scroll the page.
  const isSandbox = pathname === "/sandbox";
  const isManage = pathname === "/manage";
  // A module page and a department dashboard are still pages like Manage
  // (OD6, EXIT-B2).
  // My sheets is a still page too (docs/specs/sheets.md Screens 7).
  const isModule =
    isModulePage(pathname, searchParams) ||
    isMySheetsPage(pathname, searchParams) ||
    (pathname === "/openview" &&
      (searchParams.get("section") === "dashboards" ||
        searchParams.get("section") === "automations"));
  // Boards is a still page from 1280px too; only its panels scroll (BR8).
  const isBoards = pathname === "/boards";
  // Profile, Account settings and Preferences keep their panes in the viewport from 1280px.
  const isAccountPane =
    pathname === "/profile" ||
    pathname.startsWith("/settings") ||
    pathname === "/preferences";
  // The top bar and the server banner publish their height, so a phone
  // notice and a viewport-bound panel sit below them (D3.5,
  // docs/specs/system-health.md).
  // A stable ref, so the observer attaches once per mounted top area.
  const topArea = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    const root = document.documentElement;
    const publish = () =>
      root.style.setProperty(
        "--app-top-height",
        `${node.getBoundingClientRect().height}px`,
      );
    publish();
    const observer = new ResizeObserver(publish);
    observer.observe(node);
    return () => {
      observer.disconnect();
      root.style.removeProperty("--app-top-height");
    };
  }, []);
  const suspended = useWorkspaceInteractionSuspended();
  const queryClient = useQueryClient();
  const brandQuery = useQuery({
    ...workspaceBrandOptions(),
    // The shell shows the organization's identity on every route, Comms too.
    enabled: !suspended,
  });
  const savedLogoQuery = useQuery({
    ...workspaceLogoOptions(brandQuery.data?.logo_file_id ?? ""),
    enabled:
      !suspended &&
      !brandQuery.isError &&
      Boolean(brandQuery.data?.logo_file_id),
  });
  const brandDenied = [brandQuery.error, savedLogoQuery.error].some(
    (error) =>
      error instanceof ApiError &&
      (error.status === 401 || error.status === 403),
  );
  const brandDenialReported = useRef(false);
  useEffect(() => {
    if (!brandDenied) brandDenialReported.current = false;
    else if (!suspended && !brandDenialReported.current) {
      brandDenialReported.current = true;
      requestSessionRecheck();
    }
  }, [brandDenied, suspended]);
  useLayoutEffect(() => {
    if (!suspended) return;
    void queryClient.cancelQueries({ queryKey: manageKeys.brand() });
    void queryClient.cancelQueries({ queryKey: manageKeys.logos() });
  }, [suspended, queryClient]);
  useEffect(() => {
    if (suspended || brandDenied) return;
    return subscribeWorkspaceBrand(queryClient);
  }, [suspended, brandDenied, queryClient]);
  useEffect(() => {
    if (
      savedLogoQuery.error instanceof WorkspaceLogoBindingChanged &&
      !suspended
    )
      void queryClient.invalidateQueries({ queryKey: manageKeys.brand() });
  }, [savedLogoQuery.error, suspended, queryClient]);
  const brand = suspended || brandDenied ? undefined : brandQuery.data;
  // The signed-in organization's look replaces the public (signed-out) one.
  const { hold: holdTheme, releaseHold: releaseTheme } = useOrganizationTheme();
  const themeOwner = useRef(Symbol("signed-in-organization"));
  const brandTheme = brand?.theme;
  useEffect(() => {
    if (brandTheme) holdTheme(themeOwner.current, brandTheme);
  }, [brandTheme, holdTheme]);
  useEffect(() => {
    const owner = themeOwner.current;
    return () => releaseTheme(owner);
  }, [releaseTheme]);
  const logoBlob =
    suspended || brandDenied || brandQuery.isError || savedLogoQuery.isError
      ? undefined
      : savedLogoQuery.data;
  const retryLogo = () => {
    if (suspended) return;
    if (brandQuery.isError || !brandQuery.data) void brandQuery.refetch();
    else void savedLogoQuery.refetch();
  };
  const logoFailed =
    !suspended && (brandQuery.isError || savedLogoQuery.isError);
  const [savedSidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [commsSidebarCollapsed, setCommsSidebarCollapsed] = useState(true);
  const sidebarCollapsed = isComms
    ? commsSidebarCollapsed
    : savedSidebarCollapsed;
  const [sidebarWidth, setSidebarWidth] = useState(SIDEBAR_DEFAULT_WIDTH);
  const [resizing, setResizing] = useState(false);
  const resizeStart = useRef<SidebarResizeState>(null);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [createUsed, setCreateUsed] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [signOutCleanup, setSignOutCleanup] = useState<
    "active" | "clearing" | "failed"
  >("active");
  const cleanupPending = useRef(false);
  const [preferencesReady, setPreferencesReady] = useState(false);
  const mobileCloseRef = useRef<HTMLButtonElement>(null);
  const navigationReturnFocus = useRef<HTMLElement | null>(null);
  const navigationSearchParams = new URLSearchParams(searchParams.toString());

  useLayoutEffect(() => {
    if (verifiedUserId === null) return;
    toast.resumeWorkspace();
    const unregister = registerWorkspaceSessionClear(
      verifiedUserId,
      toast.clearWorkspace,
    );
    return () => {
      unregister();
      toast.clearWorkspace();
    };
  }, [verifiedUserId]);

  useEffect(() => {
    try {
      const storedWidth = window.localStorage.getItem(SIDEBAR_WIDTH_KEY);
      if (
        storedWidth !== null &&
        Number.isFinite(Number(storedWidth)) &&
        Number(storedWidth) !== SIDEBAR_PREVIOUS_DEFAULT_WIDTH
      ) {
        setSidebarWidth(clampSidebarWidth(Number(storedWidth)));
      }
      setSidebarCollapsed(
        window.localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "true",
      );
    } catch {
      // Keep defaults when browser storage is unavailable.
    } finally {
      setPreferencesReady(true);
    }
  }, []);

  useEffect(() => {
    if (!preferencesReady) return;
    try {
      window.localStorage.setItem(SIDEBAR_WIDTH_KEY, String(sidebarWidth));
      window.localStorage.setItem(
        SIDEBAR_COLLAPSED_KEY,
        String(savedSidebarCollapsed),
      );
    } catch {
      // Preference storage is best effort; navigation remains usable when it is unavailable.
    }
  }, [preferencesReady, savedSidebarCollapsed, sidebarWidth]);

  useEffect(() => {
    setMobileOpen(false);
    setAccountOpen(false);
  }, [pathname]);

  function openMobileNavigation(opener: HTMLElement) {
    navigationReturnFocus.current = opener;
    setAccountOpen(false);
    setMobileOpen(true);
  }

  function closeMobileNavigation() {
    setMobileOpen(false);
    setAccountOpen(false);
  }

  function setSidebarOpen(open: boolean) {
    resizeStart.current = null;
    setResizing(false);
    if (isComms) setCommsSidebarCollapsed(!open);
    else setSidebarCollapsed(!open);
  }

  async function finishSignOut() {
    if (cleanupPending.current) return;
    cleanupPending.current = true;
    toast.clearWorkspace();
    const cleanup = clearVerifiedWorkspaceSessionSnapshot(verifiedUserId);
    flushSync(() => {
      onSignOutAccepted();
      setSignOutCleanup("clearing");
    });
    releaseAllLocalAttachments();
    try {
      if (!(await cleanup)) {
        setSignOutCleanup("failed");
        return;
      }
      router.replace("/login");
    } catch {
      setSignOutCleanup("failed");
    } finally {
      cleanupPending.current = false;
    }
  }

  async function logout() {
    try {
      await signOut();
    } catch (error) {
      toast.add({
        title: "Could not sign out",
        description: "You are still signed in. Try again.",
        type: "error",
        reference: apiErrorReference(error),
      });
      return;
    }
    await finishSignOut();
  }

  const sidebarStyle = {
    "--sidebar-width": `${sidebarWidth / 16}rem`,
    // The rail scales with the text size, like the sidebar width.
    "--sidebar-width-icon": "3.5rem",
  } as CSSProperties;

  if (signOutCleanup !== "active")
    return (
      <main className="bg-background text-foreground grid min-h-screen place-items-center">
        <div className="max-w-md px-6 text-center">
          <h1 data-slot="page-title" className="text-xl font-semibold">
            Signed out
          </h1>
          {signOutCleanup === "failed" ? (
            <>
              <p className="mt-3 text-sm" role="alert">
                We could not clear saved Access drafts or other workspace drafts
                in this tab. Close this tab before another person signs in, or
                clear this site&apos;s session data. You can retry cleanup here.
              </p>
              <Button className="mt-5" onClick={() => void finishSignOut()}>
                Retry clearing drafts
              </Button>
            </>
          ) : (
            <p className="mt-3 text-sm" role="status">
              Clearing saved drafts…
            </p>
          )}
        </div>
      </main>
    );

  const openCreateOrganization = onCreatedOrganization
    ? () => {
        setCreateUsed(true);
        setCreateOpen(true);
      }
    : undefined;

  return (
    <WorkspaceNavigationGuardProvider
      onAcceptedNavigation={closeMobileNavigation}
      onOpenOrganization={onSwitchOrganization}
      userId={verifiedUserId}
      organizationId={organizationId}
    >
      <WorkspaceSignOutProvider complete={finishSignOut}>
        <SidebarProvider
          open={!sidebarCollapsed}
          onOpenChange={setSidebarOpen}
          className={cn(
            "app-shell bg-background text-foreground",
            isAccess
              ? "fixed inset-0 h-screen min-h-0 overflow-hidden"
              : isSandbox
                ? "min-h-screen xl:fixed xl:inset-0 xl:h-screen xl:min-h-0 xl:overflow-hidden"
                : "min-h-screen",
          )}
          style={sidebarStyle}
          data-sidebar-resizing={resizing || undefined}
        >
          <a
            href="#main-content"
            className="focus:bg-primary focus:text-primary-foreground sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-[70] focus:rounded-md focus:px-4 focus:py-2"
          >
            Skip to content
          </a>

          <Sidebar
            collapsible="icon"
            role="complementary"
            id="primary-sidebar"
            aria-label="Primary sidebar"
            className="z-30"
          >
            <AppSidebarHeader
              collapsed={sidebarCollapsed}
              organizationId={organizationId}
              onSwitchOrganization={onSwitchOrganization}
              onCreateOrganization={openCreateOrganization}
              brand={brand}
              brandPending={brandQuery.isPending}
              blob={logoBlob}
              concealed={suspended || brandDenied}
              failed={logoFailed}
              onRetry={retryLogo}
            />
            <SidebarContent className="app-sidebar-scroll px-2 pt-1 pb-2 group-data-[collapsible=icon]:px-1 xl:group-data-[collapsible=icon]:px-3">
              <AppNavigation
                pathname={pathname}
                searchParams={navigationSearchParams}
                collapsed={sidebarCollapsed}
                onExpandSidebar={() => setSidebarOpen(true)}
              />
            </SidebarContent>
            <AppSidebarFooter surface="sidebar" collapsed={sidebarCollapsed} />
            {!sidebarCollapsed ? (
              <SidebarResizeHandle
                sidebarWidth={sidebarWidth}
                sidebarScale={sidebarScale}
                resizeStartRef={resizeStart}
                onWidthChange={setSidebarWidth}
                onResizingChange={setResizing}
              />
            ) : null}
          </Sidebar>

          <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
            <SheetContent
              side="left"
              id="mobile-navigation"
              initialFocus={mobileCloseRef}
              finalFocus={() => navigationReturnFocus.current}
              className="flex h-full w-72 max-w-[calc(100vw-2rem)] flex-col gap-0 overflow-hidden p-0"
            >
              <SheetTitle className="sr-only">
                Slate Operations navigation
              </SheetTitle>
              <div className="flex min-h-15 shrink-0 items-center justify-between gap-1 border-b px-2 py-1">
                <GuardedWorkspaceLink
                  href={"/openview" as Route}
                  aria-label={`${brandQuery.isPending ? "Organization" : (brand?.display_name ?? "Slate Operations")} workspace`}
                  onAcceptedNavigate={closeMobileNavigation}
                  className="flex size-11 shrink-0 items-center justify-center rounded-md focus-visible:outline-2 focus-visible:outline-offset-2"
                >
                  {brandQuery.isPending ? (
                    <SkeletonMark size={32} />
                  ) : (
                    <WorkspaceLogo
                      blob={logoBlob}
                      name={brand?.display_name ?? "Slate Operations"}
                      mark={brand?.mark ?? "SO"}
                      hidden={suspended || brandDenied}
                      className="rounded-concentric [--r-inset:6px] [--r-parent:var(--radius-md)]"
                    />
                  )}
                </GuardedWorkspaceLink>
                <OrganizationMenu
                  name={brand?.display_name ?? "Slate Operations"}
                  namePending={brandQuery.isPending}
                  organizationId={organizationId}
                  onSwitchOrganization={onSwitchOrganization}
                  onCreateOrganization={openCreateOrganization}
                  onAccepted={closeMobileNavigation}
                  compact
                />
                {logoFailed ? (
                  <Button
                    type="button"
                    variant="ghost"
                    className="shrink-0"
                    aria-label="Try again: logo"
                    onClick={retryLogo}
                  >
                    <RotateCcw aria-hidden="true" className="size-4" />
                  </Button>
                ) : null}
                <button
                  ref={mobileCloseRef}
                  type="button"
                  aria-label="Close navigation"
                  onClick={closeMobileNavigation}
                  className="text-sidebar-muted hover:bg-sidebar-accent hover:text-sidebar-foreground grid size-11 place-items-center rounded-md focus-visible:outline-2 focus-visible:outline-offset-2"
                >
                  <X className="size-4" aria-hidden="true" />
                </button>
              </div>
              <div className="app-sidebar-scroll flex min-h-0 flex-1 flex-col overflow-y-auto px-2 pt-2 pb-2">
                <AppNavigation
                  pathname={pathname}
                  searchParams={navigationSearchParams}
                  surface="drawer"
                />
              </div>
              <AppSidebarFooter surface="drawer" collapsed={false} />
            </SheetContent>
          </Sheet>

          {/* A flex column: the top bar and the server banner (D3,
              docs/specs/system-health.md) take their height, and main takes
              the rest, so a fixed-height page gets shorter by the banner and
              never starts to scroll. */}
          <div
            className={cn(
              "flex min-w-0 flex-1 flex-col",
              isComms || isAccess || isSheet
                ? "h-dvh min-h-0"
                : isSandbox || isManage || isModule || isBoards || isAccountPane
                  ? "min-h-screen xl:h-dvh xl:min-h-0"
                  : "min-h-screen",
            )}
          >
            {/* The banner stays in view with the top bar on a phone. */}
            <div ref={topArea} className="sticky top-0 z-20 shrink-0">
              <header
                data-skin="topbar"
                className="border-card-edge bg-card shadow-card flex h-14 items-center justify-between gap-3 border-b px-4 sm:px-5"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <Button
                    variant="ghost"
                    size="icon"
                    className="shrink-0 lg:hidden"
                    aria-label="Open navigation"
                    aria-expanded={mobileOpen}
                    aria-controls="mobile-navigation"
                    onClick={(event) =>
                      openMobileNavigation(event.currentTarget)
                    }
                  >
                    <Menu aria-hidden="true" />
                  </Button>
                  <AppBreadcrumbs />
                </div>
                <AppHeaderActions
                  verifiedUserId={verifiedUserId}
                  organizationId={organizationId}
                  accountOpen={accountOpen}
                  onAccountOpenChange={setAccountOpen}
                  onLogout={logout}
                />
              </header>
              <ServerConnectionBanner />
              <ShellDeviceRecoveryBanner verifiedUserId={verifiedUserId} />
              <ShellAccountChecks />
            </div>
            <main
              id="main-content"
              data-skin="page"
              data-page-spacing={isComms ? "excluded" : undefined}
              className={cn(
                isComms || isAccess || isSheet
                  ? "flex min-h-0 flex-1 flex-col overflow-hidden"
                  : isSandbox
                    ? "flex-1 p-4 sm:px-5 sm:py-7 xl:flex xl:min-h-0 xl:flex-col xl:overflow-hidden"
                    : isManage || isModule || isBoards
                      ? "flex-1 p-3 sm:px-5 sm:py-3 xl:flex xl:min-h-0 xl:flex-col xl:overflow-hidden"
                      : isAccountPane
                        ? "flex-1 p-4 sm:px-5 sm:py-7 xl:flex xl:min-h-0 xl:flex-col xl:overflow-hidden"
                        : "flex-1 p-4 sm:px-5 sm:py-7",
              )}
            >
              {children}
            </main>
          </div>
          {createUsed && onCreatedOrganization ? (
            <Suspense fallback={null}>
              <CreateOrganizationDialog
                open={createOpen}
                onOpenChange={setCreateOpen}
                onCreated={onCreatedOrganization}
                onAlreadyOwned={() => {
                  void queryClient.invalidateQueries({
                    queryKey: authMeOptions().queryKey,
                  });
                }}
              />
            </Suspense>
          ) : null}
        </SidebarProvider>
      </WorkspaceSignOutProvider>
    </WorkspaceNavigationGuardProvider>
  );
}

function AppSidebarHeader({
  collapsed,
  organizationId,
  onSwitchOrganization,
  onCreateOrganization,
  brand,
  brandPending,
  blob,
  concealed,
  failed,
  onRetry,
}: {
  collapsed: boolean;
  organizationId: string | null;
  onSwitchOrganization: (orgId: string) => Promise<void>;
  onCreateOrganization?: () => void;
  brand: WorkspaceBrand | undefined;
  /** While the brand reads, the name and mark hold skeleton slots. */
  brandPending: boolean;
  blob: Blob | undefined;
  concealed: boolean;
  failed: boolean;
  onRetry: () => void;
}) {
  const name = brand?.display_name ?? "Slate Operations";
  const toggleLabel = collapsed ? "Expand sidebar" : "Collapse sidebar";
  const logo = brandPending ? (
    <SkeletonMark size={24} />
  ) : (
    <WorkspaceLogo
      blob={blob}
      name={name}
      mark={brand?.mark ?? "SO"}
      hidden={concealed}
      // 9px holds a three-letter mark ("HOG") in 24px; the 12px badge size
      // clips it by 2px, and no smaller type token exists (PD65).
      className="rounded-concentric size-6 text-[0.5625rem] [--r-inset:4px] [--r-parent:var(--radius-md)]"
    />
  );
  return (
    <SidebarHeader className="shrink-0 gap-1 px-2 pt-2 pb-1 group-data-[collapsible=icon]:px-1 xl:group-data-[collapsible=icon]:px-3">
      <div
        className={cn(
          "flex min-h-11 min-w-0 items-center gap-1 xl:min-h-10",
          collapsed && "flex-col",
        )}
      >
        {collapsed ? (
          // The rail: the mark opens the organization menu, whose first item
          // is the workspace home (PD26).
          <OrganizationMenu
            name={name}
            namePending={brandPending}
            organizationId={organizationId}
            onSwitchOrganization={onSwitchOrganization}
            onCreateOrganization={onCreateOrganization}
            mark={logo}
          />
        ) : (
          <>
            <GuardedWorkspaceLink
              href={"/openview" as Route}
              aria-label={`${brandPending ? "Organization" : name} workspace`}
              className="flex size-11 shrink-0 items-center justify-center rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 xl:size-8"
            >
              {logo}
            </GuardedWorkspaceLink>
            <OrganizationMenu
              name={name}
              namePending={brandPending}
              organizationId={organizationId}
              onSwitchOrganization={onSwitchOrganization}
              onCreateOrganization={onCreateOrganization}
            />
          </>
        )}
        <SidebarTrigger
          type="button"
          aria-label={toggleLabel}
          title={toggleLabel}
          aria-expanded={!collapsed}
          aria-controls="primary-sidebar"
          className="text-sidebar-muted hover:bg-sidebar-accent hover:text-sidebar-foreground size-11 shrink-0 justify-center xl:size-8"
        >
          {collapsed ? (
            <PanelLeftOpen aria-hidden="true" />
          ) : (
            <PanelLeftClose aria-hidden="true" />
          )}
        </SidebarTrigger>
      </div>
      {failed ? (
        <Button
          type="button"
          variant="ghost"
          aria-label="Try again: logo"
          onClick={onRetry}
        >
          {collapsed ? (
            <RotateCcw aria-hidden="true" className="size-4" />
          ) : (
            "Try again"
          )}
        </Button>
      ) : null}
    </SidebarHeader>
  );
}

const commsDescription = "Messages and channels";
const mySheetsDescription = "Sheets you own and sheets shared with you";
const mySheetsHref = "/openview?section=sheets" as Route;

/**
 * My sheets, above OpenComms in the foot, for every account whatever its
 * access (docs/specs/sheets.md P4). The link carries no sheet code: the page
 * loads with OpenView.
 */
function AppMySheetsLink({ surface, collapsed }: ShellRowProps) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const router = useRouter();
  const active = isMySheetsPage(pathname, searchParams);
  const descriptionId = useId();
  const drawer = surface === "drawer";

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton
          render={
            <GuardedWorkspaceLink
              href={mySheetsHref}
              prefetch={false}
              onPointerEnter={() => router.prefetch(mySheetsHref)}
              onFocus={() => router.prefetch(mySheetsHref)}
            />
          }
          isActive={active}
          aria-current={active ? "page" : undefined}
          aria-label="My sheets"
          aria-describedby={drawer ? descriptionId : undefined}
          aria-description={drawer ? undefined : mySheetsDescription}
          title={
            drawer
              ? undefined
              : collapsed
                ? `My sheets — ${mySheetsDescription}`
                : mySheetsDescription
          }
          className={cn(
            navigationRowSize(surface),
            navigationActiveInk,
            navigationIconStroke,
            navigationNoActiveFill,
            drawer && "h-auto py-1",
          )}
        >
          <SheetIcon aria-hidden="true" />
          <span className="flex min-w-0 flex-col">
            <span className="truncate">My sheets</span>
            {drawer ? (
              <span
                id={descriptionId}
                className="text-sidebar-muted truncate text-xs font-normal"
              >
                {mySheetsDescription}
              </span>
            ) : null}
          </span>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

type ShellRowProps = { surface: NavigationSurface; collapsed: boolean };

function AppCommsLink({ surface, collapsed }: ShellRowProps) {
  const pathname = usePathname();
  const router = useRouter();
  const active = pathname === "/comms" || pathname.startsWith("/comms/");
  const descriptionId = useId();
  const unread = useCommsUnreadCount();
  const label = unread ? `OpenComms, ${unread} unread` : "OpenComms";
  const drawer = surface === "drawer";

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton
          render={
            <GuardedWorkspaceLink
              href={"/comms" as Route}
              prefetch={false}
              onPointerEnter={() => router.prefetch("/comms" as Route)}
              onFocus={() => router.prefetch("/comms" as Route)}
            />
          }
          isActive={active}
          aria-current={active ? "page" : undefined}
          aria-label={label}
          aria-describedby={drawer ? descriptionId : undefined}
          aria-description={drawer ? undefined : commsDescription}
          title={
            drawer
              ? undefined
              : collapsed
                ? `${label} — ${commsDescription}`
                : commsDescription
          }
          className={cn(
            navigationRowSize(surface),
            navigationActiveInk,
            navigationIconStroke,
            navigationNoActiveFill,
            drawer && "h-auto py-1",
          )}
        >
          <MessageSquare aria-hidden="true" />
          <span className="flex min-w-0 flex-col">
            <span className="truncate">OpenComms</span>
            {drawer ? (
              <span
                id={descriptionId}
                className="text-sidebar-muted truncate text-xs font-normal"
              >
                {commsDescription}
              </span>
            ) : null}
          </span>
          {unread && collapsed ? (
            <span
              aria-hidden="true"
              className="bg-primary ring-sidebar absolute top-1 right-1 size-2 rounded-full ring-2"
            />
          ) : unread ? (
            <span
              aria-hidden="true"
              className="bg-primary text-primary-foreground ml-auto min-w-4 shrink-0 rounded-full px-1 text-center text-xs leading-4 tabular-nums"
            >
              {unread > 99 ? "99+" : unread}
            </span>
          ) : null}
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

/**
 * The signed-in person: their avatar, name and role in this organization.
 * The row is a link to their own profile and is current only there: on
 * /profile, or on /profile?person= with their own id.
 */
function AppAccountRow({ surface, collapsed }: ShellRowProps) {
  const pathname = usePathname();
  const person = useSearchParams().get("person");
  const userId = useVerifiedWorkspaceUserId();
  const suspended = useWorkspaceInteractionSuspended();
  const identity = useQuery({ ...authMeOptions(), enabled: !suspended });
  const self =
    !suspended && identity.data?.id === userId ? identity.data : undefined;
  const name = self ? (self.displayName ?? self.username) : undefined;
  const role = self?.currentOrganization?.role;
  const label = name ? `Your profile, ${name}` : "Your profile";
  const active =
    pathname === "/profile" &&
    (!person || person.toLowerCase() === userId.toLowerCase());
  const drawer = surface === "drawer";

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton
          render={<GuardedWorkspaceLink href={"/profile" as Route} />}
          isActive={active}
          aria-current={active ? "page" : undefined}
          aria-label={label}
          aria-description={role ? membershipRoleLabels[role] : undefined}
          title={collapsed ? label : undefined}
          className={cn(
            "h-auto gap-2 py-1 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:p-1!",
            drawer ? "min-h-12" : navigationRowSize(surface),
            !drawer && "xl:min-h-10 xl:group-data-[collapsible=icon]:min-h-8",
            navigationActiveInk,
            navigationNoActiveFill,
          )}
        >
          {identity.isLoading ? (
            <SkeletonAvatar size={drawer ? 32 : 24} />
          ) : self ? (
            <PersonAvatar
              id={self.id}
              name={name ?? ""}
              avatarUrl={
                self.avatarFileId ? `/api/users/${self.id}/avatar` : null
              }
              size={drawer ? 32 : 24}
            />
          ) : (
            <PersonAvatar
              id={null}
              name=""
              avatarUrl={null}
              size={drawer ? 32 : 24}
            />
          )}
          <span className="grid min-w-0 flex-1 group-data-[collapsible=icon]:hidden">
            <span className="truncate text-sm leading-4.5">
              {name ?? "Your profile"}
            </span>
            {role ? (
              <span className="text-sidebar-muted truncate text-xs leading-4 font-normal">
                {membershipRoleLabels[role]}
              </span>
            ) : null}
          </span>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

function AppSidebarFooter({ surface, collapsed }: ShellRowProps) {
  return (
    <SidebarFooter className="shrink-0 gap-1 border-t border-(--sidebar-border) px-2 py-2 group-data-[collapsible=icon]:px-1 xl:group-data-[collapsible=icon]:px-3">
      <AppMySheetsLink surface={surface} collapsed={collapsed} />
      <AppCommsLink surface={surface} collapsed={collapsed} />
      <AppAccountRow surface={surface} collapsed={collapsed} />
    </SidebarFooter>
  );
}

// The search panel loads on its first open, so no page's cold load carries
// it (DR-4.2).
const SearchPanel = lazy(() =>
  import("@/components/systems/platform/components/search-panel").then(
    (module) => ({ default: module.SearchPanel }),
  ),
);

function AppHeaderActions({
  verifiedUserId,
  organizationId,
  accountOpen,
  onAccountOpenChange,
  onLogout,
}: {
  verifiedUserId: string | null;
  organizationId: string | null;
  accountOpen: boolean;
  onAccountOpenChange: (open: boolean) => void;
  onLogout: () => Promise<void>;
}) {
  const requestNavigation = useWorkspaceNavigationRequest();
  const suspended = useWorkspaceInteractionSuspended();
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchUsed, setSearchUsed] = useState(false);
  const searchButton = useRef<HTMLButtonElement>(null);
  // The same "Use shortcuts" check as Find in OpenComms.
  const { keyboardShortcuts, disabled } = useUserPreferences();
  const shortcut = keyboardShortcuts === true && !disabled;
  useEffect(() => {
    if (!shortcut || suspended) return;
    const handler = (event: KeyboardEvent) => {
      // In OpenComms, Ctrl or Command K focuses Find (DR-4.1).
      if (
        !isSearchWorkspaceKey(event) ||
        window.location.pathname.startsWith("/comms") ||
        document.querySelector('[role="dialog"], [role="alertdialog"]')
      )
        return;
      event.preventDefault();
      setSearchUsed(true);
      setSearchOpen(true);
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [shortcut, suspended]);
  const identity = useQuery({ ...authMeOptions(), enabled: !suspended });
  const self =
    !suspended && identity.data?.id === verifiedUserId
      ? identity.data
      : undefined;

  function requestLogout() {
    const logout = () => {
      onAccountOpenChange(false);
      void onLogout();
    };
    if (requestNavigation("/login", logout, "session")) logout();
  }

  return (
    <div className="flex shrink-0 items-center gap-1 sm:gap-2">
      {/* A quiet control that opens the search panel over the page (PD21,
          DR-4.1). */}
      <button
        ref={searchButton}
        type="button"
        aria-label="Search workspace"
        aria-haspopup="dialog"
        aria-expanded={searchOpen}
        aria-keyshortcuts={shortcut ? "Control+K Meta+K" : undefined}
        title="Search workspace"
        disabled={suspended}
        onClick={() => {
          setSearchUsed(true);
          setSearchOpen(true);
        }}
        className="text-muted-foreground hover:text-foreground focus-visible:outline-ring hover:over-tint-hover sm:bg-muted sm:shadow-well sm:ring-border flex size-11 shrink-0 items-center justify-center gap-2 rounded-md text-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-50 sm:w-auto sm:px-3 sm:ring-1 xl:h-8"
      >
        <Search className="size-4" aria-hidden="true" />
        <span className="hidden sm:inline">Search</span>
      </button>
      {searchUsed ? (
        <Suspense fallback={null}>
          <SearchPanel
            open={searchOpen && !suspended}
            onOpenChange={setSearchOpen}
            returnFocus={searchButton}
            userId={verifiedUserId}
            organizationId={organizationId}
          />
        </Suspense>
      ) : null}
      <NotificationBell accountId={verifiedUserId} />
      <CommsAttention />
      <HelpPanel />
      <DropdownMenu open={accountOpen} onOpenChange={onAccountOpenChange}>
        <DropdownMenuTrigger
          render={<Button variant="ghost" size="icon" aria-label="Account" />}
        >
          {identity.isLoading ? (
            <SkeletonAvatar size={24} />
          ) : self ? (
            <PersonAvatar
              id={self.id}
              name={self.displayName ?? self.username}
              avatarUrl={
                self.avatarFileId ? `/api/users/${self.id}/avatar` : null
              }
              size={24}
            />
          ) : (
            <PersonAvatar id={null} name="" avatarUrl={null} size={24} />
          )}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" aria-label="Account">
          <DropdownMenuGroup>
            <DropdownMenuItem
              render={
                <GuardedWorkspaceLink
                  href={"/profile" as Route}
                  onAcceptedNavigate={() => onAccountOpenChange(false)}
                />
              }
            >
              <UserCircle aria-hidden="true" />
              Your profile
            </DropdownMenuItem>
            <DropdownMenuItem
              render={
                <GuardedWorkspaceLink
                  href={"/settings" as Route}
                  onAcceptedNavigate={() => onAccountOpenChange(false)}
                />
              }
            >
              <Settings2 aria-hidden="true" />
              Account settings
            </DropdownMenuItem>
            <DropdownMenuItem
              render={
                <GuardedWorkspaceLink
                  href={"/preferences" as Route}
                  onAcceptedNavigate={() => onAccountOpenChange(false)}
                />
              }
            >
              <SlidersHorizontal aria-hidden="true" />
              Preferences
            </DropdownMenuItem>
            <DropdownMenuItem onClick={requestLogout}>
              <LogOut aria-hidden="true" />
              Sign out
            </DropdownMenuItem>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
