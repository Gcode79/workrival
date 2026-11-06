import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { getQueryKey } from "@trpc/react-query";
import { isValidElement, type ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { trpc } from "../../lib/trpc";
import { authViewState, installAuthCacheGuard, signOutAndClearCaches } from "./authCache";

const authKey = getQueryKey(trpc.auth.me, undefined, "query");
const profileKey = [["network", "profile", "me"], { type: "query" }] as const;
const resumeKey = [["network", "profile", "getResume"], { type: "query" }] as const;

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const unsubscribe = installAuthCacheGuard(client, authKey);
  client.setQueryData(authKey, { id: 1, name: "First user" });
  return { client, unsubscribe };
}

function addPrivateData(client: QueryClient) {
  client.setQueryData(profileKey, { displayName: "First user's private profile" });
  client.setQueryData(resumeKey, { filename: "private.pdf", contentBase64: "secret" });
  client.getMutationCache().build(client, { mutationKey: [["network", "profile", "uploadResume"]] });
}

describe("authentication cache isolation", () => {
  it("clears profile, résumé, and mutation caches synchronously when the account changes", () => {
    const { client, unsubscribe } = setup();
    addPrivateData(client);
    const observer = new QueryObserver(client, { queryKey: resumeKey, enabled: false });
    const stop = observer.subscribe(() => {});
    expect(observer.getCurrentResult().data).toEqual({ filename: "private.pdf", contentBase64: "secret" });

    client.setQueryData(authKey, { id: 2, name: "Second user" });
    expect(client.getQueryData(authKey)).toEqual({ id: 2, name: "Second user" });
    expect(client.getQueryData(profileKey)).toBeUndefined();
    expect(client.getQueryData(resumeKey)).toBeUndefined();
    expect(observer.getCurrentResult().data).toBeUndefined();
    expect(client.getMutationCache().getAll()).toHaveLength(0);
    stop(); unsubscribe();
  });

  it("keeps caches on a same-identity refresh, but clears them when the session becomes anonymous", () => {
    const { client, unsubscribe } = setup();
    addPrivateData(client);
    client.setQueryData(authKey, { id: 1, name: "Updated name" });
    expect(client.getQueryData(resumeKey)).toBeDefined();
    client.setQueryData(authKey, null);
    expect(client.getQueryData(resumeKey)).toBeUndefined();
    expect(client.getQueryData(profileKey)).toBeUndefined();
    expect(client.getMutationCache().getAll()).toHaveLength(0);
    unsubscribe();
  });

  it("prevents an in-flight old-user query from repopulating the cache", async () => {
    const { client, unsubscribe } = setup();
    let resolve!: (value: { filename: string }) => void;
    const pending = client.fetchQuery({ queryKey: resumeKey, queryFn: () => new Promise<{ filename: string }>(r => { resolve = r; }) }).catch(() => undefined);
    client.setQueryData(authKey, { id: 2, name: "Second user" });
    resolve({ filename: "old-user.pdf" });
    await pending;
    await Promise.resolve();
    expect(client.getQueryData(resumeKey)).toBeUndefined();
    unsubscribe();
  });

  it("clears caches and the fallback token on confirmed sign-out", async () => {
    const { client, unsubscribe } = setup();
    addPrivateData(client);
    const clearToken = vi.fn();
    await signOutAndClearCaches(client, authKey, async () => {
      expect(client.getQueryData(resumeKey)).toBeUndefined();
      expect(client.getMutationCache().getAll()).toHaveLength(0);
      return { success: true };
    }, clearToken);
    expect(clearToken).toHaveBeenCalledOnce();
    expect(client.getQueryData(authKey)).toBeNull();
    expect(client.getQueryData(profileKey)).toBeUndefined();
    expect(client.getQueryData(resumeKey)).toBeUndefined();
    expect(client.getMutationCache().getAll()).toHaveLength(0);
    unsubscribe();
  });

  it("cancels an older authentication refresh before setting the signed-out state", async () => {
    const { client, unsubscribe } = setup();
    let resolve!: (value: { id: number; name: string }) => void;
    const pending = client.fetchQuery({ queryKey: authKey, queryFn: () => new Promise<{ id: number; name: string }>(r => { resolve = r; }) }).catch(() => undefined);
    await signOutAndClearCaches(client, authKey, async () => ({ success: true }), () => {});
    resolve({ id: 1, name: "First user" });
    await pending;
    await Promise.resolve();
    expect(client.getQueryData(authKey)).toBeNull();
    unsubscribe();
  });

  it("does not claim sign-out or discard the fallback token when the request fails", async () => {
    const { client, unsubscribe } = setup();
    addPrivateData(client);
    const clearToken = vi.fn();
    await expect(signOutAndClearCaches(client, authKey, async () => { throw new Error("network error"); }, clearToken)).rejects.toThrow("network error");
    expect(clearToken).not.toHaveBeenCalled();
    expect(client.getQueryData(authKey)).toEqual({ id: 1, name: "First user" });
    expect(client.getQueryData(resumeKey)).toBeUndefined();
    expect(client.getMutationCache().getAll()).toHaveLength(0);
    unsubscribe();
  });

  it("does not claim an unconfirmed logout; a confirmed logout still hides state when token removal fails", async () => {
    const { client, unsubscribe } = setup();
    addPrivateData(client);
    const clearToken = vi.fn();
    await expect(signOutAndClearCaches(client, authKey, async () => ({ success: false }), clearToken)).rejects.toThrow();
    expect(clearToken).not.toHaveBeenCalled();
    expect(client.getQueryData(authKey)).toEqual({ id: 1, name: "First user" });
    await expect(signOutAndClearCaches(client, authKey, async () => ({ success: true }), () => { throw new Error("storage blocked"); })).rejects.toThrow("storage blocked");
    expect(client.getQueryData(authKey)).toBeNull();
    expect(client.getQueryData(resumeKey)).toBeUndefined();
    unsubscribe();
  });
});

describe("auth view identity", () => {
  it("conceals private identity without changing the mounted view key on same-account revalidation or failure", () => {
    const first = { id: 1, name: "First user", email: "private@example.test" };
    const verified = authViewState(first, false, false);
    const checking = authViewState(first, true, false);
    const failed = authViewState(first, false, true);
    const refreshed = authViewState({ ...first, name: "Updated" }, false, false);
    for (const pending of [checking, failed]) {
      expect(pending.user).toBeNull();
      expect(pending.conceal).toBe(true);
      expect(pending.retainedUser).toEqual(first);
      expect(pending.identityKey).toBe(verified.identityKey);
    }
    expect(refreshed.identityKey).toBe(verified.identityKey);
    expect(refreshed.conceal).toBe(false);
    expect(refreshed.user?.name).toBe("Updated");
  });

  it("changes the mounted view key on confirmed logout and account switch", () => {
    const old = authViewState({ id: 1 }, false, false);
    const switched = authViewState({ id: 2 }, false, false);
    const anonymous = authViewState(null, false, false);
    expect(switched.identityKey).not.toBe(old.identityKey);
    expect(anonymous.identityKey).not.toBe(old.identityKey);
    expect(authViewState({ id: "guest" }, false, false).identityKey).not.toBe(anonymous.identityKey);
    expect(anonymous.user).toBeNull();
    expect(anonymous.retainedUser).toBeNull();
  });
});

// These mocked events do not exercise real tabs, browser storage partitioning,
// suspended-tab delivery, or third-party-cookie behavior in Preview.
function storageEnvironment() {
  const listeners = new Set<(event: StorageEvent) => void>();
  const local = { setItem: vi.fn(), removeItem: vi.fn() } as unknown as Storage;
  const session = { removeItem: vi.fn() } as unknown as Storage;
  const win = {
    localStorage: local,
    addEventListener: (type: string, handler: (event: StorageEvent) => void) => {
      if (type === "storage") listeners.add(handler);
    },
    removeEventListener: (type: string, handler: (event: StorageEvent) => void) => {
      if (type === "storage") listeners.delete(handler);
    },
  };
  vi.stubGlobal("window", win);
  vi.stubGlobal("localStorage", local);
  vi.stubGlobal("sessionStorage", session);
  return {
    local,
    session,
    listeners,
    emit: (key: string, newValue: string | null, storageArea: Storage = local) => {
      for (const listener of listeners) listener({ key, newValue, storageArea } as StorageEvent);
    },
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("cross-tab logout hygiene", () => {
  it("removes the legacy identity mirror on installation without writing personal information", () => {
    const env = storageEnvironment();
    const { client, unsubscribe } = setup();
    expect(env.local.removeItem).toHaveBeenCalledWith("manus-runtime-user-info");
    expect(env.local.setItem).not.toHaveBeenCalled();
    client.setQueryData(authKey, { id: 2, name: "Second", email: "private@example.test", openId: "secret" });
    expect(env.local.setItem).not.toHaveBeenCalled();
    unsubscribe();
    expect(env.listeners.size).toBe(0);
  });

  it("sends only a constant non-identifying signal after confirmed logout, including repeated logouts", async () => {
    const env = storageEnvironment();
    const { client, unsubscribe } = setup();
    const clearToken = vi.fn();
    await signOutAndClearCaches(client, authKey, async () => ({ success: true }), clearToken);
    client.setQueryData(authKey, { id: 2, email: "another@example.test" });
    await signOutAndClearCaches(client, authKey, async () => ({ success: true }), clearToken);
    expect(env.local.setItem).toHaveBeenCalledTimes(2);
    expect(vi.mocked(env.local.setItem).mock.calls).toEqual([["workrival-logout", "1"], ["workrival-logout", "1"]]);
    expect(env.local.removeItem).toHaveBeenCalledWith("workrival-logout");
    expect(clearToken).toHaveBeenCalledTimes(2);
    unsubscribe();
  });

  it("does not notify other tabs or remove the fallback token for an unconfirmed logout", async () => {
    const env = storageEnvironment();
    const { client, unsubscribe } = setup();
    const clearToken = vi.fn();
    await expect(signOutAndClearCaches(client, authKey, async () => { throw new Error("offline"); }, clearToken)).rejects.toThrow("offline");
    expect(env.local.setItem).not.toHaveBeenCalled();
    expect(clearToken).not.toHaveBeenCalled();
    unsubscribe();
  });

  it("clears each receiving tab's identity, private caches, and preview token, and cancels an older auth response", async () => {
    const env = storageEnvironment();
    const { client, unsubscribe } = setup();
    addPrivateData(client);
    let resolve!: (value: { id: number; name: string }) => void;
    const pending = client.fetchQuery({ queryKey: authKey, queryFn: () => new Promise<{ id: number; name: string }>(r => { resolve = r; }) }).catch(() => undefined);
    env.emit("workrival-logout", "1");
    expect(client.getQueryData(authKey)).toBeNull();
    expect(client.getQueryData(profileKey)).toBeUndefined();
    expect(client.getQueryData(resumeKey)).toBeUndefined();
    expect(client.getMutationCache().getAll()).toHaveLength(0);
    expect(env.session.removeItem).toHaveBeenCalledWith("manus-cookie");
    resolve({ id: 1, name: "First user" });
    await pending;
    await Promise.resolve();
    expect(client.getQueryData(authKey)).toBeNull();
    unsubscribe();
  });

  it("ignores unrelated or removal storage events and events from another storage area", () => {
    const env = storageEnvironment();
    const { client, unsubscribe } = setup();
    addPrivateData(client);
    env.emit("unrelated", "1");
    env.emit("workrival-logout", null);
    env.emit("workrival-logout", "other");
    env.emit("workrival-logout", "1", {} as Storage);
    expect(client.getQueryData(authKey)).toEqual({ id: 1, name: "First user" });
    expect(client.getQueryData(resumeKey)).toBeDefined();
    expect(env.session.removeItem).not.toHaveBeenCalled();
    unsubscribe();
  });

  it("hides state even if the receiving tab's storage denies token removal", () => {
    const env = storageEnvironment();
    vi.mocked(env.session.removeItem).mockImplementation(() => { throw new Error("blocked"); });
    const { client, unsubscribe } = setup();
    addPrivateData(client);
    expect(() => env.emit("workrival-logout", "1")).not.toThrow();
    expect(client.getQueryData(authKey)).toBeNull();
    expect(client.getQueryData(resumeKey)).toBeUndefined();
    unsubscribe();
  });

  it("still signals and clears state when confirmed logout cannot remove the local token", async () => {
    const env = storageEnvironment();
    const { client, unsubscribe } = setup();
    addPrivateData(client);
    await expect(signOutAndClearCaches(client, authKey, async () => ({ success: true }), () => { throw new Error("blocked"); })).rejects.toThrow("blocked");
    expect(client.getQueryData(authKey)).toBeNull();
    expect(client.getQueryData(resumeKey)).toBeUndefined();
    expect(env.local.setItem).toHaveBeenCalledWith("workrival-logout", "1");
    unsubscribe();
  });

  it("cancels a new auth request started while local logout was in flight", async () => {
    const { client, unsubscribe } = setup();
    let finishLogout!: (value: { success: boolean }) => void;
    let markStarted!: () => void;
    const started = new Promise<void>(resolve => { markStarted = resolve; });
    const logout = signOutAndClearCaches(client, authKey, () => new Promise(resolve => { finishLogout = resolve; markStarted(); }), () => {});
    await started;
    let finishAuth!: (value: { id: number }) => void;
    const pending = client.fetchQuery({ queryKey: authKey, queryFn: () => new Promise<{ id: number }>(resolve => { finishAuth = resolve; }) }).catch(() => undefined);
    finishLogout({ success: true });
    await logout;
    finishAuth({ id: 1 });
    await pending;
    expect(client.getQueryData(authKey)).toBeNull();
    unsubscribe();
  });
});

function findElement(node: unknown, predicate: (element: ReactElement<any>) => boolean): ReactElement<any> | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElement(child, predicate);
      if (found) return found;
    }
  } else if (isValidElement<any>(node)) {
    if (predicate(node)) return node;
    return findElement(node.props.children, predicate);
  }
}

describe("Home draft boundary", () => {
  it("keeps the same authenticated component and key concealed during revalidation, then resets on switch/logout", async () => {
    const a = { id: 1, name: "First" };
    const b = { id: 2, name: "Second" };
    function auth(data: typeof a | null, checking = false, failed = false) {
      const view = authViewState(data, checking, failed);
      return { ...view, loading: checking, error: failed ? new Error("offline") : null, isAuthenticated: !!view.user,
        signingOut: false, refresh: vi.fn(), logout: vi.fn() };
    }
    let current = auth(a);
    let stateIndex = 0;
    let route: "none" | "challenge" | "project" = "none";
    const views = {
      Composer: () => null,
      ProfileScreen: () => null,
      ChallengeControls: () => null,
      ChallengeDetail: () => null,
      ProjectDetail: () => null,
    };
    vi.doMock("react", async () => {
      const actual = await vi.importActual<typeof import("react")>("react");
      return {
        ...actual,
        useState: (initial: unknown) => [stateIndex++ === 0 ? "create" : initial, () => {}],
        useEffect: () => {},
        useCallback: (fn: unknown) => fn,
      };
    });
    vi.doMock("@/_core/hooks/useAuth", () => ({ useAuth: () => current }));
    vi.doMock("@/components/NetworkViews", () => views);
    vi.doMock("@/components/ModerationPanel", () => ({ ModerationPanel: () => null }));
    vi.doMock("@/const", () => ({ startLogin: () => {} }));
    vi.doMock("@radix-ui/react-dialog", () => ({ Root: () => null, Trigger: () => null, Portal: () => null,
      Overlay: () => null, Content: () => null, Close: () => null, Title: () => null, Description: () => null }));
    vi.doMock("wouter", () => ({
      useLocation: () => [route === "none" ? "/" : `/${route}/42`, () => {}],
      useRoute: (pattern: string) => [pattern === `/${route}/:id`, pattern === `/${route}/:id` ? { id: "42" } : null],
    }));
    const emptyQuery = { data: undefined, isLoading: false, hasNextPage: false, isFetchingNextPage: false,
      fetchNextPage: vi.fn(), refetch: vi.fn() };
    vi.doMock("@/lib/trpc", () => ({ trpc: { network: {
      projects: { list: { useInfiniteQuery: () => emptyQuery } },
      challenges: { list: { useInfiniteQuery: () => emptyQuery } },
    } } }));
    try {
      vi.stubGlobal("React", await vi.importActual<typeof import("react")>("react"));
      const { default: Home } = await import("../../pages/Home");
      function snapshot(component: unknown) {
        stateIndex = 0;
        const tree = Home();
        const gate = findElement(tree, element => element.type === "div" && "inert" in element.props)!;
        const child = findElement(gate, element => element.type === component)!;
        expect(gate).toBeDefined();
        expect(child).toBeDefined();
        return { gate, child };
      }
      const initial = snapshot(views.Composer);
      expect(initial.gate.props.hidden).toBe(false);
      current = auth(a, true);
      const checking = snapshot(views.Composer);
      expect(checking.gate.props).toMatchObject({ hidden: true, inert: true, "aria-hidden": true, style: { display: "none" } });
      expect(checking.child.key).toBe(initial.child.key);
      expect(checking.child.props.auth).toMatchObject({ isAuthenticated: true, userId: 1 });
      current = auth(a, false, true);
      const failed = snapshot(views.Composer);
      expect(failed.gate.props.hidden).toBe(true);
      expect(failed.child.key).toBe(initial.child.key);
      current = auth(a);
      expect(snapshot(views.Composer).child.key).toBe(initial.child.key);
      current = auth(b);
      const switched = snapshot(views.Composer);
      expect(switched.gate.props.hidden).toBe(false);
      expect(switched.child.key).not.toBe(initial.child.key);
      expect(switched.child.props.auth.userId).toBe(2);
      current = auth(null);
      expect(snapshot(views.Composer).child.key).not.toBe(initial.child.key);

      // A challenge entry can contain a nested composer, so its outer key must
      // also survive a same-account recheck and reset on account change.
      route = "challenge";
      current = auth(a);
      const challenge = snapshot(views.ChallengeDetail);
      current = auth(a, true);
      expect(snapshot(views.ChallengeDetail).child.key).toBe(challenge.child.key);
      current = auth(b);
      expect(snapshot(views.ChallengeDetail).child.key).not.toBe(challenge.child.key);
    } finally {
      vi.doUnmock("react");
      vi.doUnmock("@/_core/hooks/useAuth");
      vi.doUnmock("@/components/NetworkViews");
      vi.doUnmock("@/components/ModerationPanel");
      vi.doUnmock("@/const");
      vi.doUnmock("@radix-ui/react-dialog");
      vi.doUnmock("wouter");
      vi.doUnmock("@/lib/trpc");
    }
  });
});
