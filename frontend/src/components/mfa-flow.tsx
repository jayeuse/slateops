"use client";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { ApiError } from "@/lib/api";
import {
  cancelMfaEnrollment,
  enrollMfa,
  getMfaStatus,
  removeMfa,
  verifyMfa,
  type MfaEnrollment,
  type MfaStatus,
} from "@/lib/mfa-api";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { useErrorText } from "@/lib/use-error-text";
type OwnedFactor = { userId: string; factorId: string };
type Mode = "hidden" | "workspace" | "gate";
const cleanupMessage =
  "Setup closed, but the unfinished authenticator could not be removed. Retry cleanup.";
export function useMfaController(onRecheck: () => void, onRemoved: () => void) {
  const [mode, setMode] = useState<Mode>("hidden");
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<MfaStatus | null>(null);
  const [credentials, setCredentials] = useState<MfaEnrollment | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const pendingRecheck = useRef(false);
  // Which call runs (TASK-0061 rule 4): only its own button shows busy.
  const [running, setRunning] = useState<
    "refresh" | "enroll" | "verify" | "remove" | null
  >(null);
  const pending = running !== null;
  const [errorFailure, setError] = useErrorText();
  const error = errorFailure?.message ?? "";
  const [cleanup, setCleanup] = useState<OwnedFactor | null>(null);
  const [cleanupFailure, setCleanupError] = useErrorText();
  const cleanupError = cleanupFailure?.message ?? "";
  const owner = useRef<string | null>(null);
  const owned = useRef<OwnedFactor | null>(null);
  const generation = useRef(0);
  const enrolling = useRef(false);
  const mounted = useRef(true);
  const callbacks = useRef({ onRecheck, onRemoved });
  useEffect(() => {
    callbacks.current = { onRecheck, onRemoved };
  }, [onRecheck, onRemoved]);

  const cleanOwned = useCallback(async (target: OwnedFactor) => {
    try {
      const current = await getMfaStatus();
      if (current.user_id !== target.userId) {
        if (mounted.current)
          setCleanupError(
            "The account changed before setup could be removed. Sign back in to check unfinished setup, or contact your administrator.",
          );
        return;
      }
      const factorId = target.factorId;
      const factor = current.factors.find((entry) => entry.id === factorId);
      if (factor?.status === "unverified") await cancelMfaEnrollment(factorId);
      if (mounted.current) {
        setCleanup(null);
        setCleanupError("");
      }
    } catch (failure) {
      if (mounted.current) {
        setCleanup(target);
        setCleanupError(cleanupMessage, failure);
      } else
        toast.addPublic({
          type: "error",
          title: "Authenticator cleanup could not finish",
          description:
            "Sign back in to check unfinished setup, or contact your administrator.",
        });
    }
  }, []);

  const cancel = useCallback(() => {
    generation.current += 1;
    const target = owned.current;
    owned.current = null;
    setCredentials(null);
    setRecoveryCodes(null);
    setOpen(false);
    setRunning(null);
    setError("");
    if (pendingRecheck.current) {
      pendingRecheck.current = false;
      callbacks.current.onRecheck();
    }
    if (target) void cleanOwned(target);
  }, [cleanOwned]);

  const acknowledgeRecoveryCodes = useCallback(() => {
    setRecoveryCodes(null);
    if (pendingRecheck.current) {
      pendingRecheck.current = false;
      callbacks.current.onRecheck();
    }
  }, []);

  const bind = useCallback(
    (userId: string, nextMode: Mode, current?: MfaStatus) => {
      if (owner.current !== userId) {
        const target = owned.current;
        generation.current += 1;
        owned.current = null;
        owner.current = userId;
        pendingRecheck.current = false;
        setCredentials(null);
        setRecoveryCodes(null);
        setOpen(false);
        setRunning(null);
        setError("");
        setStatus(current ?? null);
        setCleanup(null);
        setCleanupError("");
        if (target) void cleanOwned(target);
      } else if (current) setStatus(current);
      setMode(nextMode);
    },
    [cleanOwned],
  );

  const hide = useCallback(() => setMode("hidden"), []);
  const clear = useCallback(() => {
    pendingRecheck.current = false;
    cancel();
    owner.current = null;
    setStatus(null);
    setMode("hidden");
  }, [cancel]);

  const refresh = useCallback(async () => {
    const started = generation.current;
    setRunning("refresh");
    setError("");
    try {
      const current = await getMfaStatus();
      if (!mounted.current || started !== generation.current) return;
      if (current.user_id !== owner.current) {
        hide();
        callbacks.current.onRecheck();
        return;
      }
      setStatus(current);
    } catch (failure) {
      if (mounted.current && started === generation.current)
        setError(
          "We could not load your two-step verification settings. Try again.",
          failure,
        );
    } finally {
      if (mounted.current && started === generation.current) setRunning(null);
    }
  }, [hide]);

  const openManage = useCallback(() => {
    setOpen(true);
    void refresh();
  }, [refresh]);
  const enroll = useCallback(async () => {
    if (enrolling.current || owned.current || owner.current === null) return;
    const userId = owner.current;
    const started = generation.current;
    enrolling.current = true;
    setRunning("enroll");
    setError("");
    try {
      const result = await enrollMfa();
      const target = { userId, factorId: result.id };
      if (
        !mounted.current ||
        started !== generation.current ||
        owner.current !== userId
      ) {
        // Drop the credential payload before any asynchronous cleanup.
        result.totp.qr_code = "";
        result.totp.secret = "";
        result.totp.uri = "";
        await cleanOwned(target);
        return;
      }
      owned.current = target;
      setCredentials(result);
    } catch (failure) {
      if (mounted.current && started === generation.current)
        setError("The authenticator could not be set up. Try again.", failure);
    } finally {
      enrolling.current = false;
      if (mounted.current && started === generation.current) setRunning(null);
    }
  }, [cleanOwned]);

  const verify = useCallback(
    async (factorId: string, code: string) => {
      const started = generation.current;
      const userId = owner.current;
      let accepted = false;
      setRunning("verify");
      setError("");
      try {
        const result = await verifyMfa(factorId, code);
        accepted = true;
        if (
          !mounted.current ||
          started !== generation.current ||
          owner.current !== userId
        )
          return;
        owned.current = null;
        setCredentials(null);
        setStatus(null);
        if (result.recovery_codes && result.recovery_codes.length > 0) {
          pendingRecheck.current = true;
          setRecoveryCodes(result.recovery_codes);
        } else {
          pendingRecheck.current = false;
          callbacks.current.onRecheck();
        }
        const current = await getMfaStatus();
        if (
          !mounted.current ||
          started !== generation.current ||
          owner.current !== userId
        )
          return;
        if (current.user_id !== userId) {
          hide();
          callbacks.current.onRecheck();
          return;
        }
        setStatus(current);
      } catch (caught) {
        if (mounted.current && started === generation.current)
          setError(
            accepted
              ? "Verification succeeded, but your updated settings could not load. Try again."
              : caught instanceof ApiError && caught.status === 400
                ? "Verification code was not accepted. Enter a new code and try again."
                : "The code could not be verified. Try again.",
            caught,
          );
      } finally {
        if (mounted.current && started === generation.current) setRunning(null);
      }
    },
    [hide],
  );

  const removeVerified = useCallback(async (factorId: string) => {
    const started = generation.current;
    const userId = owner.current;
    setRunning("remove");
    setError("");
    try {
      await removeMfa(factorId);
      if (
        !mounted.current ||
        started !== generation.current ||
        owner.current !== userId
      )
        return;
      setCredentials(null);
      callbacks.current.onRemoved();
    } catch (failure) {
      if (mounted.current && started === generation.current)
        setError("The authenticator could not be removed. Try again.", failure);
    } finally {
      if (mounted.current && started === generation.current) setRunning(null);
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      generation.current += 1;
      const target = owned.current;
      owned.current = null;
      if (target) void cleanOwned(target);
    };
  }, [cleanOwned]);

  return {
    mode,
    open,
    status,
    credentials,
    recoveryCodes,
    pending,
    running,
    error,
    errorReference: errorFailure?.reference,
    cleanupError,
    cleanupReference: cleanupFailure?.reference,
    bind,
    hide,
    clear,
    openManage,
    cancel,
    acknowledgeRecoveryCodes,
    refresh,
    enroll,
    verify,
    removeVerified,
    retryCleanup: () => {
      if (cleanup) void cleanOwned(cleanup);
    },
    cleanupRetryable: cleanup !== null,
  };
}

export type MfaFlow = ReturnType<typeof useMfaController>;
export const MfaFlowContext = createContext<MfaFlow | null>(null);
export function useMfaFlow() {
  const flow = useContext(MfaFlowContext);
  if (!flow) throw new Error("MFA flow is unavailable");
  return flow;
}

export function MfaCleanupNotice({ flow }: { flow: MfaFlow }) {
  return flow.cleanupError ? (
    <Alert
      role="alert"
      variant="destructive"
      className="mb-5"
      reference={flow.cleanupReference}
    >
      <p>{flow.cleanupError}</p>
      {flow.cleanupRetryable && (
        <Button className="mt-3" variant="outline" onClick={flow.retryCleanup}>
          Retry cleanup
        </Button>
      )}
    </Alert>
  ) : null;
}
