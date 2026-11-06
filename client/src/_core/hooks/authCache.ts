import { hashKey, type QueryClient, type QueryKey } from "@tanstack/react-query";

const legacyUserKey = "manus-runtime-user-info";
// A constant signal, never an account identifier, token, or session value.
const logoutSignalKey = "workrival-logout";
const logoutSignal = "1";

/** Reset observers before removal, so mounted views cannot keep displaying old data. */
export function clearUserCaches(client: QueryClient, authKey: QueryKey) {
  const authHash = hashKey(authKey);
  const cache = client.getQueryCache();
  for (const query of cache.getAll()) {
    if (query.queryHash === authHash) continue;
    // reset() cancels in-flight queries and clears the result held by observers.
    query.reset();
    cache.remove(query);
  }
  // Mutation variables/results can also contain private profile or résumé data.
  client.getMutationCache().clear();
}

type AuthUser = { id: number | string } | null;

/** Separate displayable identity from the identity of a concealed mounted view. */
export function authViewState<T extends { id: number | string }>(
  data: T | null | undefined,
  checking: boolean,
  failed: boolean,
) {
  const retainedUser = data ?? null;
  const conceal = checking || failed;
  return {
    user: conceal ? null : retainedUser,
    // Only for preserving a concealed view, never for authorization decisions.
    retainedUser,
    identityKey: retainedUser ? `user:${typeof retainedUser.id}:${retainedUser.id}` : "guest",
    conceal,
  };
}

export function removePreviewFallbackToken() {
  // Preview may forward this token when third-party cookies are blocked.
  sessionStorage.removeItem("manus-cookie");
}

function notifyOtherTabs() {
  try {
    // Set then remove so each logout generates an event with no durable signal.
    localStorage.setItem(logoutSignalKey, logoutSignal);
    localStorage.removeItem(logoutSignalKey);
  } catch { /* Other tabs revalidate independently when storage is unavailable. */ }
}

/** Install once, before rendering, so a new identity never renders with the old cache. */
export function installAuthCacheGuard(client: QueryClient, authKey: QueryKey) {
  // Delete data left by older versions on startup, even before auth.me succeeds.
  try { localStorage.removeItem(legacyUserKey); } catch { /* Storage is optional. */ }
  const authHash = hashKey(authKey);
  const current = client.getQueryData<AuthUser>(authKey);
  let lastIdentity: number | string | null | undefined = current?.id ?? (current === null ? null : undefined);

  const unsubscribe = client.getQueryCache().subscribe(event => {
    if (event.type !== "updated" || event.action.type !== "success" || event.query.queryHash !== authHash) return;
    const user = event.query.state.data as AuthUser;
    const identity = user?.id ?? null;
    if (identity === lastIdentity) return;
    lastIdentity = identity;
    clearUserCaches(client, authKey);
  });
  const onStorage = (event: StorageEvent) => {
    if (event.key !== logoutSignalKey || event.newValue !== logoutSignal) return;
    try {
      if (event.storageArea !== window.localStorage) return;
    } catch { return; }
    // Cancellation starts synchronously; do not await before hiding identity.
    void client.cancelQueries({ queryKey: authKey, exact: true });
    try { removePreviewFallbackToken(); } catch { /* Storage may be blocked. */ }
    client.setQueryData(authKey, null);
    clearUserCaches(client, authKey);
  };
  if (typeof window !== "undefined") window.addEventListener("storage", onStorage);
  return () => {
    unsubscribe();
    if (typeof window !== "undefined") window.removeEventListener("storage", onStorage);
  };
}

/** Do not claim logout or discard the fallback token if the server request fails. */
export async function signOutAndClearCaches(
  client: QueryClient,
  authKey: QueryKey,
  performLogout: () => Promise<{ success: boolean }>,
  clearFallbackToken: () => void,
) {
  // Stop old private and auth queries before the network round trip.
  clearUserCaches(client, authKey);
  await client.cancelQueries({ queryKey: authKey, exact: true });
  try {
    const result = await performLogout();
    if (!result.success) throw new Error("Sign-out was not confirmed.");
    // Cancel again in case another observer started a refresh during logout.
    await client.cancelQueries({ queryKey: authKey, exact: true });
    try {
      clearFallbackToken();
    } finally {
      // A confirmed server logout must hide state and notify other tabs, even
      // if this tab's sessionStorage is unavailable.
      client.setQueryData(authKey, null);
      clearUserCaches(client, authKey);
      notifyOtherTabs();
    }
  } finally {
    // Even an unsuccessful attempt must not retain cached private data.
    clearUserCaches(client, authKey);
  }
}
