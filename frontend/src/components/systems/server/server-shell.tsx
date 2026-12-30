"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  BadgeCheck,
  Building2,
  CircleAlert,
  Gauge,
  HardDriveDownload,
  ListChecks,
  LogOut,
  Mail,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Settings2,
  ShieldCheck,
  SlidersHorizontal,
  UserPlus,
  UsersRound,
  X,
  type LucideIcon,
} from "lucide-react";
import type { Route } from "next";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { flushSync } from "react-dom";
import {
  Suspense,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";

import {
  navigationActiveInk,
  navigationIconStroke,
  navigationNoActiveFill,
  navigationRowSize,
  type NavigationSurface,
} from "@/components/app-navigation";
import { ProductMark } from "@/components/brand/product-mark";
import { PersonAvatar } from "@/components/person-avatar";
import {
  SIDEBAR_COLLAPSED_KEY,
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_PREVIOUS_DEFAULT_WIDTH,
  SIDEBAR_WIDTH_KEY,
  SidebarResizeHandle,
  clampSidebarWidth,
  type SidebarResizeState,
} from "@/components/shell-sidebar-resize";
import { useUserPreferences } from "@/components/theme-provider";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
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
import { SkeletonAvatar } from "@/components/ui/skeleton-parts";
import { toast } from "@/components/ui/toast";
import { usePersonalDisplayRegion } from "@/components/use-display-region";
import {
  GuardedWorkspaceLink,
  WorkspaceNavigationGuardProvider,
  useWorkspaceNavigationRequest,
} from "@/components/workspace-navigation-guard";
import { WorkspaceRegionOverrideProvider } from "@/components/systems/manage/components/backup-time";
import { authMeOptions } from "@/components/systems/openview/adapters/openview-queries";
import { releaseAllLocalAttachments } from "@/components/systems/shared/runtime/local-attachments";
import {
  clearVerifiedWorkspaceSessionSnapshot,
  registerWorkspaceSessionClear,
  useWorkspaceInteractionSuspended,
  WorkspaceSignOutProvider,
} from "@/components/systems/shared/runtime/workspace-identity";
import { ApiError } from "@/lib/api";
import { apiErrorReference } from "@/lib/api-errors";
import { requestServerMfaGate, signOut } from "@/lib/auth-api";
import { cn } from "@/lib/utils";

import { ServerNotificationBell } from "./server-notifications";
import {
  SERVER_NAV_ITEMS,
  parseServerView,
  serverViewLabel,
  type ServerView,
} from "./server-view";

const VIEW_ICONS: Readonly<Record<ServerView, LucideIcon>> = {
  status: Activity,
  live: Gauge,
  errors: CircleAlert,
  jobs: ListChecks,
  accounts: UsersRound,
  registration: UserPlus,
  organizations: Building2,
  licenses: BadgeCheck,
  backups: HardDriveDownload,
  security: ShieldCheck,
  email: Mail,
  updates: RefreshCw,
};

function isMfaRequiredError(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.status === 403 &&
    error.code === "mfa_required"
  );
}

/**
 * Shell for the cloud server admin (/server, Account settings and Preferences): mirrors AppShell
 * sidebar/drawer/header primitives with no organization context, no SSE, and
 * no normal-app navigation or reads.
 */
export function ServerShell({
  children,
  verifiedUserId,
  onSignOutAccepted,
}: {
  children: ReactNode;
  verifiedUserId: string | null;
  onSignOutAccepted: () => void;
}) {
  const { device } = useUserPreferences();
  const personalRegion = usePersonalDisplayRegion();
  const queryClient = useQueryClient();
  const pathname = usePathname();
  const router = useRouter();
  const [sidebarRemSize, setSidebarRemSize] = useState(16);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [sidebarWidth, setSidebarWidth] = useState(SIDEBAR_DEFAULT_WIDTH);
  const [resizing, setResizing] = useState(false);
  const [preferencesReady, setPreferencesReady] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [signOutCleanup, setSignOutCleanup] = useState<
    "active" | "clearing" | "failed"
  >("active");
  const resizeStart = useRef<SidebarResizeState>(null);
  const cleanupPending = useRef(false);
  const mobileCloseRef = useRef<HTMLButtonElement>(null);
  const navigationReturnFocus = useRef<HTMLElement | null>(null);
  const isServerPage = pathname === "/server";

  useLayoutEffect(() => {
    setSidebarRemSize(
      parseFloat(getComputedStyle(document.documentElement).fontSize),
    );
  }, [device.textSize]);
  const sidebarScale = sidebarRemSize / 16;

  // Route any 403 mfa_required from part A or part B server requests directly
  // to AppPage's two-step gate instead of looping on an error state.
  useEffect(() => {
    const stopQueries = queryClient.getQueryCache().subscribe((event) => {
      if (
        event.type === "updated" &&
        event.action.type === "error" &&
        isMfaRequiredError(event.action.error)
      )
        requestServerMfaGate();
    });
    const stopMutations = queryClient.getMutationCache().subscribe((event) => {
      if (
        event.type === "updated" &&
        event.action.type === "error" &&
        isMfaRequiredError(event.action.error)
      )
        requestServerMfaGate();
    });
    return () => {
      stopQueries();
      stopMutations();
    };
  }, [queryClient]);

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
        String(sidebarCollapsed),
      );
    } catch {
      // Preference storage is best effort.
    }
  }, [preferencesReady, sidebarCollapsed, sidebarWidth]);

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
                We could not clear saved data in this tab. Close this tab before
                another person signs in, or clear this site&apos;s session data.
                You can retry cleanup here.
              </p>
              <Button className="mt-5" onClick={() => void finishSignOut()}>
                Retry clearing data
              </Button>
            </>
          ) : (
            <p className="mt-3 text-sm" role="status">
              Clearing saved data…
            </p>
          )}
        </div>
      </main>
    );

  return (
    <WorkspaceRegionOverrideProvider region={personalRegion}>
      <WorkspaceNavigationGuardProvider
        onAcceptedNavigation={closeMobileNavigation}
        userId={verifiedUserId}
      >
        <WorkspaceSignOutProvider complete={finishSignOut}>
          <SidebarProvider
            open={!sidebarCollapsed}
            onOpenChange={(open) => {
              resizeStart.current = null;
              setResizing(false);
              setSidebarCollapsed(!open);
            }}
            className="app-shell bg-background text-foreground min-h-screen"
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
              aria-label="Server sidebar"
              className="z-30"
            >
              <ServerSidebarHeader collapsed={sidebarCollapsed} />
              <SidebarContent className="app-sidebar-scroll px-2 pt-1 pb-2 group-data-[collapsible=icon]:px-1 xl:group-data-[collapsible=icon]:px-3">
                <Suspense fallback={null}>
                  <ServerNavigation
                    surface="sidebar"
                    collapsed={sidebarCollapsed}
                  />
                </Suspense>
              </SidebarContent>
              <ServerSidebarFooter
                surface="sidebar"
                verifiedUserId={verifiedUserId}
              />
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
                  Slate Operations server navigation
                </SheetTitle>
                <div className="flex min-h-15 shrink-0 items-center justify-between gap-2 border-b px-3 py-2">
                  <GuardedWorkspaceLink
                    href={"/server" as Route}
                    onAcceptedNavigate={closeMobileNavigation}
                    className="flex min-w-0 items-center gap-2 rounded-md focus-visible:outline-2 focus-visible:outline-offset-2"
                  >
                    <ProductMark />
                    <span className="grid min-w-0 leading-tight">
                      <span className="truncate text-sm font-semibold">
                        Slate Operations
                      </span>
                      <span className="text-muted-foreground truncate text-xs">
                        Server
                      </span>
                    </span>
                  </GuardedWorkspaceLink>
                  <button
                    ref={mobileCloseRef}
                    type="button"
                    aria-label="Close navigation"
                    onClick={closeMobileNavigation}
                    className="text-sidebar-muted hover:bg-sidebar-accent hover:text-sidebar-foreground grid size-11 shrink-0 place-items-center rounded-md focus-visible:outline-2 focus-visible:outline-offset-2"
                  >
                    <X className="size-4" aria-hidden="true" />
                  </button>
                </div>
                <div className="app-sidebar-scroll flex min-h-0 flex-1 flex-col overflow-y-auto px-2 pt-2 pb-2">
                  <Suspense fallback={null}>
                    <ServerNavigation
                      surface="drawer"
                      collapsed={false}
                      onNavigate={closeMobileNavigation}
                    />
                  </Suspense>
                </div>
                <ServerSidebarFooter
                  surface="drawer"
                  verifiedUserId={verifiedUserId}
                />
              </SheetContent>
            </Sheet>

            <div className="flex min-h-screen min-w-0 flex-1 flex-col xl:h-dvh xl:min-h-0">
              <div className="sticky top-0 z-20 shrink-0">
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
                    <Suspense fallback={null}>
                      <ServerTopbarCrumb pathname={pathname} />
                    </Suspense>
                  </div>
                  <ServerHeaderActions
                    verifiedUserId={verifiedUserId}
                    accountOpen={accountOpen}
                    onAccountOpenChange={setAccountOpen}
                    onLogout={logout}
                  />
                </header>
              </div>
              <main
                id="main-content"
                data-skin="page"
                className={cn(
                  isServerPage
                    ? "flex-1 p-3 sm:px-5 sm:py-4 xl:flex xl:min-h-0 xl:flex-col xl:overflow-hidden"
                    : "flex-1 p-4 sm:px-5 sm:py-7 xl:flex xl:min-h-0 xl:flex-col xl:overflow-hidden",
                )}
              >
                {children}
              </main>
            </div>
          </SidebarProvider>
        </WorkspaceSignOutProvider>
      </WorkspaceNavigationGuardProvider>
    </WorkspaceRegionOverrideProvider>
  );
}

function ServerSidebarHeader({ collapsed }: { collapsed: boolean }) {
  const toggleLabel = collapsed ? "Expand sidebar" : "Collapse sidebar";
  return (
    <SidebarHeader className="shrink-0 gap-1 px-2 pt-2 pb-1 group-data-[collapsible=icon]:px-1 xl:group-data-[collapsible=icon]:px-3">
      <div
        className={cn(
          "flex min-h-11 min-w-0 items-center gap-2 xl:min-h-10",
          collapsed && "flex-col gap-1",
        )}
      >
        <GuardedWorkspaceLink
          href={"/server" as Route}
          aria-label="Slate Operations Server"
          className={cn(
            "flex min-w-0 items-center gap-2 rounded-md focus-visible:outline-2 focus-visible:outline-offset-2",
            collapsed
              ? "size-11 shrink-0 justify-center xl:size-8"
              : "flex-1 px-1 py-1",
          )}
        >
          <ProductMark className="rounded-concentric size-6 text-[0.5625rem] [--r-inset:4px] [--r-parent:var(--radius-md)]" />
          {!collapsed ? (
            <span className="grid min-w-0 leading-tight">
              <span className="truncate text-sm font-semibold">
                Slate Operations
              </span>
              <span className="text-sidebar-muted truncate text-xs">
                Server
              </span>
            </span>
          ) : null}
        </GuardedWorkspaceLink>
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
    </SidebarHeader>
  );
}

function ServerNavigation({
  surface,
  collapsed,
  onNavigate,
}: {
  surface: NavigationSurface;
  collapsed: boolean;
  onNavigate?: () => void;
}) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const activeView =
    pathname === "/server" ? parseServerView(searchParams.get("view")) : null;

  return (
    <nav aria-label="Server navigation">
      <SidebarMenu>
        {SERVER_NAV_ITEMS.map((item) => {
          const Icon = VIEW_ICONS[item.view];
          const active = activeView === item.view;
          return (
            <SidebarMenuItem key={item.view}>
              <SidebarMenuButton
                render={
                  <GuardedWorkspaceLink
                    href={item.href}
                    prefetch={false}
                    onAcceptedNavigate={onNavigate}
                  />
                }
                isActive={active}
                aria-current={active ? "page" : undefined}
                aria-label={item.label}
                title={collapsed ? item.label : undefined}
                className={cn(
                  navigationRowSize(surface),
                  navigationActiveInk,
                  navigationIconStroke,
                  navigationNoActiveFill,
                )}
              >
                <Icon aria-hidden="true" />
                <span className="truncate">{item.label}</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          );
        })}
      </SidebarMenu>
    </nav>
  );
}

function ServerSidebarFooter({
  surface,
  verifiedUserId,
}: {
  surface: NavigationSurface;
  verifiedUserId: string | null;
}) {
  const suspended = useWorkspaceInteractionSuspended();
  const identity = useQuery({ ...authMeOptions(), enabled: !suspended });
  const self =
    !suspended && identity.data?.id === verifiedUserId
      ? identity.data
      : undefined;
  const name = self ? (self.displayName ?? self.username) : "Server admin";
  const drawer = surface === "drawer";

  return (
    <SidebarFooter className="shrink-0 border-t border-(--sidebar-border) px-2 py-2 group-data-[collapsible=icon]:px-1 xl:group-data-[collapsible=icon]:px-3">
      <div
        className={cn(
          "flex min-w-0 items-center gap-2 px-2 py-1 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:px-0",
          drawer ? "min-h-12" : "min-h-10",
        )}
      >
        {identity.isLoading ? (
          <SkeletonAvatar size={drawer ? 32 : 24} />
        ) : (
          <PersonAvatar
            id={self?.id ?? null}
            name={self ? name : ""}
            avatarUrl={
              self?.avatarFileId ? `/api/users/${self.id}/avatar` : null
            }
            size={drawer ? 32 : 24}
          />
        )}
        <span className="grid min-w-0 flex-1 group-data-[collapsible=icon]:hidden">
          <span className="truncate text-sm leading-4.5 font-medium">
            {name}
          </span>
          <span className="text-sidebar-muted truncate text-xs leading-4">
            Server admin
          </span>
        </span>
      </div>
    </SidebarFooter>
  );
}

const ACCOUNT_PAGE_NAMES: Record<string, string> = {
  "/preferences": "Preferences",
  "/settings": "Account settings",
};

function ServerTopbarCrumb({ pathname }: { pathname: string }) {
  const searchParams = useSearchParams();
  const accountPage = ACCOUNT_PAGE_NAMES[pathname];
  if (accountPage)
    return (
      <nav
        aria-label="Breadcrumb"
        className="flex min-w-0 items-center gap-2 text-sm"
      >
        <span aria-current="page" className="truncate font-medium">
          {accountPage}
        </span>
      </nav>
    );
  const view = parseServerView(searchParams.get("view"));
  return (
    <nav
      aria-label="Breadcrumb"
      className="flex min-w-0 items-center gap-2 text-sm"
    >
      <span className="text-muted-foreground hidden sm:inline">Server</span>
      <span
        aria-hidden="true"
        className="text-muted-foreground hidden sm:inline"
      >
        /
      </span>
      <span aria-current="page" className="truncate font-medium">
        {serverViewLabel(view)}
      </span>
    </nav>
  );
}

function ServerHeaderActions({
  verifiedUserId,
  accountOpen,
  onAccountOpenChange,
  onLogout,
}: {
  verifiedUserId: string | null;
  accountOpen: boolean;
  onAccountOpenChange: (open: boolean) => void;
  onLogout: () => Promise<void>;
}) {
  const requestNavigation = useWorkspaceNavigationRequest();
  const suspended = useWorkspaceInteractionSuspended();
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
      <ServerNotificationBell accountId={verifiedUserId} />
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
