"use client";

import { queryOptions } from "@tanstack/react-query";

import {
  getServerJobs,
  getServerNotificationUnreadCount,
  getServerStatus,
  getServerUsage,
  listServerErrors,
  listServerHealthPeriods,
  listServerNotifications,
} from "./server-api";

export const SERVER_ERRORS_PAGE_SIZE = 25;
export const SERVER_NOTIFICATIONS_PAGE_SIZE = 20;

export const serverKeys = {
  all: ["server"] as const,
  status: () => ["server", "status"] as const,
  healthPeriods: () => ["server", "health-periods"] as const,
  usage: () => ["server", "usage"] as const,
  errors: () => ["server", "errors"] as const,
  errorsPage: (limit: number, offset: number) =>
    ["server", "errors", { limit, offset }] as const,
  jobs: () => ["server", "jobs"] as const,
  notifications: () => ["server", "notifications"] as const,
  notificationCount: () => ["server", "notifications", "unread-count"] as const,
  notificationList: (limit: number, offset: number, status?: "unread") =>
    [
      "server",
      "notifications",
      "list",
      { limit, offset, status: status ?? "all" },
    ] as const,
};

/** Status polls every 60 seconds while the tab is visible; no SSE in cloud server mode. */
export const serverStatusOptions = () =>
  queryOptions({
    queryKey: serverKeys.status(),
    queryFn: ({ client, queryKey, signal }) => {
      const state = client.getQueryState(queryKey);
      const opening =
        !state || state.dataUpdateCount + state.errorUpdateCount === 0;
      return getServerStatus(opening ? "person" : "background", signal);
    },
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
  });

export const serverHealthPeriodsSource = {
  queryKey: serverKeys.healthPeriods(),
  list: listServerHealthPeriods,
};

export const serverLiveUsageSource = {
  queryKey: serverKeys.usage(),
  read: getServerUsage,
  jobsHref: "/server?view=jobs" as const,
  jobsHeading: "Across all organizations",
  emptyJobsText: "No active jobs.",
  notAllowedText: "This page is not available.",
  showRetry: true,
};

export const serverErrorsOptions = (limit: number, offset: number) =>
  queryOptions({
    queryKey: serverKeys.errorsPage(limit, offset),
    queryFn: ({ signal }) => listServerErrors({ limit, offset }, signal),
  });

export const serverJobsOptions = () =>
  queryOptions({
    queryKey: serverKeys.jobs(),
    queryFn: ({ signal }) => getServerJobs(signal),
  });

/** Unread count polls every 60 seconds while the tab is visible. */
export const serverNotificationCountOptions = () =>
  queryOptions({
    queryKey: serverKeys.notificationCount(),
    queryFn: ({ signal }) => getServerNotificationUnreadCount(signal),
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
  });

export const serverNotificationsOptions = (
  limit = SERVER_NOTIFICATIONS_PAGE_SIZE,
  offset = 0,
  status?: "unread",
) =>
  queryOptions({
    queryKey: serverKeys.notificationList(limit, offset, status),
    queryFn: ({ signal }) =>
      listServerNotifications({ limit, offset, status }, signal),
  });
