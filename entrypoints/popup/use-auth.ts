import { useCallback, useEffect, useRef, useState } from "react";
import { browser } from "wxt/browser";
import { authSessionStorage } from "@/lib/auth/storage";
import type {
  AuthSession,
  StartLoginResponse,
  SyncMeResponse,
} from "@/lib/auth/types";

export function useExtensionAuth() {
  const [session, setSession] = useState<AuthSession | null>(null);
  const [isHydrating, setIsHydrating] = useState(true);
  const [isStartingLogin, setIsStartingLogin] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [error, setError] = useState<string>();
  const [sessionExpired, setSessionExpired] = useState(false);
  const requestSeqRef = useRef(0);
  const mountedRef = useRef(true);

  const runSyncMe = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    setIsSyncing(true);
    setError(undefined);

    try {
      const response = (await browser.runtime.sendMessage({
        type: "AUTH_SYNC_ME",
      })) as SyncMeResponse | undefined;

      if (!mountedRef.current || seq !== requestSeqRef.current || !response) {
        return;
      }

      if (response.expired) {
        setSessionExpired(true);
        setError(response.error ?? "Your session expired. Please sign in again.");
      } else if (!response.ok && response.error) {
        setError(response.error);
      } else {
        setSessionExpired(false);
        setError(undefined);
      }
    } catch {
      if (mountedRef.current && seq === requestSeqRef.current) {
        setError("Could not reach the background service.");
      }
    } finally {
      if (mountedRef.current && seq === requestSeqRef.current) {
        setIsSyncing(false);
      }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    const unwatch = authSessionStorage.watch((nextSession) => {
      if (!mountedRef.current) return;
      setSession(nextSession);
      if (nextSession) {
        setSessionExpired(false);
      }
    });

    authSessionStorage.getValue().then((initial) => {
      if (!mountedRef.current) return;
      setSession(initial);
      setIsHydrating(false);
      if (initial) {
        void runSyncMe();
      }
    });

    return () => {
      mountedRef.current = false;
      unwatch();
    };
  }, [runSyncMe]);

  async function login() {
    if (isStartingLogin) return;
    setIsStartingLogin(true);
    setError(undefined);
    setSessionExpired(false);

    try {
      const res = (await browser.runtime.sendMessage({
        type: "AUTH_START_LOGIN",
      })) as StartLoginResponse | undefined;
      if (!mountedRef.current) return;
      if (!res?.ok) {
        setError(res?.error ?? "Could not start sign-in.");
      }
    } catch {
      if (mountedRef.current) {
        setError("Could not start sign-in.");
      }
    } finally {
      if (mountedRef.current) {
        setIsStartingLogin(false);
      }
    }
  }

  async function logout() {
    requestSeqRef.current += 1;
    setIsSyncing(false);
    setError(undefined);
    setSessionExpired(false);
    setSession(null);

    try {
      await browser.runtime.sendMessage({ type: "AUTH_LOGOUT" });
    } catch {
      // Storage removal in background is best-effort; UI is already signed out.
    }
  }

  function markSessionExpired(message = "Your session expired. Please sign in again.") {
    requestSeqRef.current += 1;
    setIsSyncing(false);
    setSessionExpired(true);
    setError(message);
  }

  return {
    user: session?.user ?? null,
    isHydrating,
    isStartingLogin,
    isSyncing,
    error,
    sessionExpired,
    login,
    logout,
    retrySync: runSyncMe,
    markSessionExpired,
  };
}
