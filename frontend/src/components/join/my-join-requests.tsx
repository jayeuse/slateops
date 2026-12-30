"use client";

import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import {
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { toast } from "@/components/ui/toast";
import { useWorkspaceInteractionSuspended } from "@/components/systems/shared/runtime/workspace-identity";
import { ApiError } from "@/lib/api";
import { apiErrorReference } from "@/lib/api-errors";
import {
  listMyJoinRequests,
  removeMyJoinRequest,
  type MyJoinRequest,
} from "@/lib/auth-api";

import { joinDeclinedMessage } from "./join-rules";

const myJoinRequestsKey = ["auth", "my-join-requests"] as const;

/** The person's own join requests, as a group of the open organization menu. */
export function MyJoinRequests() {
  const queryClient = useQueryClient();
  const suspended = useWorkspaceInteractionSuspended();
  const [removingId, setRemovingId] = useState<string | null>(null);
  const requests = useQuery({
    queryKey: myJoinRequestsKey,
    queryFn: async ({ signal }) => {
      try {
        return await listMyJoinRequests(signal);
      } catch (error) {
        if (error instanceof ApiError && error.status === 404)
          return { items: [] };
        throw error;
      }
    },
    enabled: !suspended,
  });
  const items = requests.data?.items ?? [];
  if (items.length === 0 && !requests.isError) return null;

  async function remove(item: MyJoinRequest) {
    if (removingId) return;
    setRemovingId(item.id);
    try {
      await removeMyJoinRequest(item.id);
      await queryClient.invalidateQueries({ queryKey: myJoinRequestsKey });
    } catch (error) {
      toast.add({
        title:
          item.status === "declined"
            ? "Could not hide request"
            : "Could not withdraw request",
        description: "Try again.",
        type: "error",
        reference: apiErrorReference(error),
      });
    } finally {
      setRemovingId(null);
    }
  }

  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuGroup>
        <DropdownMenuLabel className="text-muted-foreground px-2 py-1 text-xs font-medium">
          Join requests
        </DropdownMenuLabel>
        {requests.isError ? (
          <>
            <p
              className="text-muted-foreground px-2 py-2 text-sm"
              role="status"
            >
              Requests could not be loaded.
            </p>
            <DropdownMenuItem
              closeOnClick={false}
              onClick={() => void requests.refetch()}
            >
              Try again
            </DropdownMenuItem>
          </>
        ) : (
          items.map((item) => {
            const declined = item.status === "declined";
            const busy = removingId === item.id;
            return (
              <div
                key={item.id}
                className="flex min-w-0 items-center gap-2 px-2 py-2"
              >
                <span className="min-w-0 flex-1 text-sm">
                  <span className="block wrap-anywhere">
                    {declined
                      ? joinDeclinedMessage(item.organization_name)
                      : item.organization_name}
                  </span>
                  {declined ? null : (
                    <span className="text-muted-foreground block text-xs">
                      Waiting
                    </span>
                  )}
                </span>
                <DropdownMenuItem
                  closeOnClick={false}
                  className="border-border shrink-0 border px-3"
                  aria-label={
                    declined
                      ? `Hide declined request from ${item.organization_name}`
                      : `Withdraw request to ${item.organization_name}`
                  }
                  aria-busy={busy || undefined}
                  disabled={removingId !== null}
                  onClick={() => void remove(item)}
                >
                  {declined
                    ? busy
                      ? "Hiding…"
                      : "Hide"
                    : busy
                      ? "Withdrawing…"
                      : "Withdraw"}
                </DropdownMenuItem>
              </div>
            );
          })
        )}
      </DropdownMenuGroup>
    </>
  );
}
