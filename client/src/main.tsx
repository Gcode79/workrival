import { trpc } from "@/lib/trpc";
import { installAuthCacheGuard } from "@/_core/hooks/authCache";
import { COOKIE_NAME, UNAUTHED_ERR_MSG } from '@shared/const';
import { isLargeUploadPath } from "@shared/uploadPaths";
import { hashKey, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { httpBatchLink, httpLink, splitLink, TRPCClientError } from "@trpc/client";
import { getMutationKey, getQueryKey } from "@trpc/react-query";
import { createRoot } from "react-dom/client";
import superjson from "superjson";
import App from "./App";
import { startLogin } from "./const";
import "./index.css";

const queryClient = new QueryClient();
const authQueryKey = getQueryKey(trpc.auth.me, undefined, "query");
installAuthCacheGuard(queryClient, authQueryKey);
const authQueryHash = hashKey(authQueryKey);
const logoutMutationHash = hashKey(getMutationKey(trpc.auth.logout));

const redirectToLoginIfUnauthorized = (error: unknown) => {
  if (!(error instanceof TRPCClientError)) return;
  if (typeof window === "undefined") return;

  const isUnauthorized = error.message === UNAUTHED_ERR_MSG;

  if (!isUnauthorized) return;

  startLogin();
};

queryClient.getQueryCache().subscribe(event => {
  if (event.type === "updated" && event.action.type === "error") {
    const error = event.query.state.error;
    if (event.query.queryHash !== authQueryHash) redirectToLoginIfUnauthorized(error);
    console.error("[API Query Error]", error);
  }
});

queryClient.getMutationCache().subscribe(event => {
  if (event.type === "updated" && event.action.type === "error") {
    const error = event.mutation.state.error;
    // Settings must be able to report an unconfirmed logout instead of navigating away.
    if (hashKey(event.mutation.options.mutationKey ?? []) !== logoutMutationHash) redirectToLoginIfUnauthorized(error);
    console.error("[API Mutation Error]", error);
  }
});

const httpOptions = {
  url: "/api/trpc",
  transformer: superjson,
  headers() {
    // Preview can use the host-provided bearer when cross-site cookies are blocked.
    // A session cookie, when present, still takes precedence on the server.
    try {
      const raw = sessionStorage.getItem("manus-cookie");
      if (raw) {
        const prefix = `${COOKIE_NAME}=`;
        const pair = raw.split(";").find(s => s.trim().startsWith(prefix));
        const token = pair?.trim().slice(prefix.length);
        if (token) return { Authorization: `Bearer ${token}` };
      }
    } catch { /* sessionStorage unavailable */ }
    return {};
  },
  fetch: ((input, init) => globalThis.fetch(input, {
    ...(init ?? {}),
    credentials: "include",
  })) satisfies typeof globalThis.fetch,
};

const trpcClient = trpc.createClient({
  links: [splitLink({
    // The server intentionally rejects mixed upload batches. Send each large
    // upload separately, even when another mutation starts in the same tick.
    condition: op => isLargeUploadPath(op.path),
    true: httpLink(httpOptions),
    false: httpBatchLink(httpOptions),
  })],
});

createRoot(document.getElementById("root")!).render(
  <trpc.Provider client={trpcClient} queryClient={queryClient}>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </trpc.Provider>
);
