import { startLogin } from "@/const";
import { trpc } from "@/lib/trpc";
import { useQueryClient } from "@tanstack/react-query";
import { getQueryKey } from "@trpc/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { authViewState, removePreviewFallbackToken, signOutAndClearCaches } from "./authCache";

type UseAuthOptions = {
  redirectOnUnauthenticated?: boolean;
  redirectPath?: string;
};

const authKey = getQueryKey(trpc.auth.me, undefined, "query");

export function useAuth(options?: UseAuthOptions) {
  // startLogin mints a nonce and writes the state cookie; call it only on navigation.
  const { redirectOnUnauthenticated = false, redirectPath } = options ?? {};
  const client = useQueryClient();
  const [signingOut, setSigningOut] = useState(false);
  const signingOutRef = useRef(false);
  const meQuery = trpc.auth.me.useQuery(undefined, {
    retry: false,
    // Recheck the cookie when returning to a shared browser tab.
    refetchOnWindowFocus: true,
    enabled: !signingOut,
  });
  const logoutMutation = trpc.auth.logout.useMutation();

  const logout = useCallback(async () => {
    if (signingOutRef.current) throw new Error("Sign-out is already in progress.");
    signingOutRef.current = true;
    setSigningOut(true);
    try {
      await signOutAndClearCaches(client, authKey, () => logoutMutation.mutateAsync(), removePreviewFallbackToken);
    } catch (error) {
      // The request might have reached the server even if its response was lost.
      // Hide private views until the session is checked again.
      void meQuery.refetch();
      throw error;
    } finally {
      signingOutRef.current = false;
      setSigningOut(false);
    }
  }, [client, logoutMutation, meQuery.refetch]);

  const state = useMemo(() => {
    // A cached identity is not enough while a session recheck is in flight or failed.
    const loading = meQuery.isLoading || meQuery.isFetching || signingOut;
    const view = authViewState(meQuery.data, loading, meQuery.isError);
    return {
      ...view,
      loading,
      error: meQuery.error ?? null,
      isAuthenticated: Boolean(view.user),
    };
  }, [meQuery.data, meQuery.error, meQuery.isError, meQuery.isFetching, meQuery.isLoading, signingOut]);

  useEffect(() => {
    if (!redirectOnUnauthenticated || state.loading || state.error || state.user) return;
    if (typeof window === "undefined") return;
    if (redirectPath && window.location.pathname === redirectPath) return;

    if (redirectPath) window.location.href = redirectPath;
    else startLogin();
  }, [redirectOnUnauthenticated, redirectPath, state.loading, state.error, state.user]);

  return {
    ...state,
    signingOut,
    refresh: () => meQuery.refetch(),
    logout,
  };
}
