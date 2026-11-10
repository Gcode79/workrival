import { useEffect, useState } from "react";
import { ArrowUpRight, Check, Link2, LoaderCircle, Unlink2 } from "lucide-react";
import { trpc } from "@/lib/trpc";

type Provider = "instagram" | "facebook" | "tiktok" | "youtube";
const providers: { id: Provider; label: string; host: string }[] = [
  { id: "instagram", label: "Instagram", host: "www.instagram.com" },
  { id: "facebook", label: "Facebook", host: "www.facebook.com" },
  { id: "tiktok", label: "TikTok", host: "www.tiktok.com" },
  { id: "youtube", label: "YouTube", host: "accounts.google.com" },
];

function safeAuthorizationUrl(provider: Provider, raw: string): string {
  const url = new URL(raw);
  if (url.protocol !== "https:" || url.hostname !== providers.find(item => item.id === provider)?.host || url.username || url.password || url.hash) {
    throw new Error("The provider authorization destination could not be verified.");
  }
  return url.toString();
}

function connectionMessage(result: string, provider: string | null): string {
  const label = providers.find(item => item.id === provider)?.label;
  if (result === "connected" && label) return `${label} account linked. No video was imported and no post was published.`;
  if (result === "cancelled" && label) return `${label} connection cancelled. No account was linked.`;
  if (result === "error" && label) return `Could not link ${label}. Check the provider app setup, account eligibility, and permissions, then try again.`;
  return "";
}

export function SocialConnectionsPanel() {
  const utils = trpc.useUtils();
  const status = trpc.social.status.useQuery(undefined, { retry: false, refetchOnWindowFocus: false });
  const instagramConnect = trpc.social.instagram.connect.useMutation();
  const facebookConnect = trpc.social.facebook.connect.useMutation();
  const tiktokConnect = trpc.social.tiktok.connect.useMutation();
  const youtubeConnect = trpc.social.youtube.connect.useMutation();
  const instagramDisconnect = trpc.social.instagram.disconnect.useMutation();
  const facebookDisconnect = trpc.social.facebook.disconnect.useMutation();
  const tiktokDisconnect = trpc.social.tiktok.disconnect.useMutation();
  const youtubeDisconnect = trpc.social.youtube.disconnect.useMutation();
  const connect = { instagram: instagramConnect, facebook: facebookConnect, tiktok: tiktokConnect, youtube: youtubeConnect };
  const disconnect = { instagram: instagramDisconnect, facebook: facebookDisconnect, tiktok: tiktokDisconnect, youtube: youtubeDisconnect };
  const [busy, setBusy] = useState<Provider | null>(null);
  const [feedback, setFeedback] = useState("");

  useEffect(() => {
    const url = new URL(window.location.href);
    const result = url.searchParams.get("social");
    const provider = url.searchParams.get("provider");
    if (!result) return;
    setFeedback(connectionMessage(result, provider));
    url.searchParams.delete("social");
    url.searchParams.delete("provider");
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
    if (result === "connected") void utils.social.status.invalidate();
  }, [utils.social.status]);

  async function startConnect(provider: Provider) {
    setFeedback("");
    setBusy(provider);
    try {
      const result = await connect[provider].mutateAsync();
      window.location.assign(safeAuthorizationUrl(provider, result.authorizationUrl));
    } catch {
      setFeedback(`Could not start ${providers.find(item => item.id === provider)!.label} connection. Check setup and try again.`);
      setBusy(null);
    }
  }

  async function endConnect(provider: Provider) {
    setFeedback("");
    setBusy(provider);
    try {
      const result = await disconnect[provider].mutateAsync();
      await utils.social.status.invalidate();
      const label = providers.find(item => item.id === provider)!.label;
      setFeedback(result.manualRevocationRequired
        ? `${label} was disconnected in WorkRival. Remove its access in ${label} settings if you also want to revoke it there.`
        : `${label} was disconnected.`);
    } catch {
      setFeedback(`Could not disconnect ${providers.find(item => item.id === provider)!.label}. Please try again.`);
    } finally { setBusy(null); }
  }

  return <section className="content-section social-connections" aria-labelledby="social-connections-label">
    <div className="section-label"><span id="social-connections-label">SOCIAL ACCOUNTS</span><span className="section-label-trailing">ACCOUNT LINK ONLY</span></div>
    <p className="social-connections-intro">Connect a professional account or channel to WorkRival. This reads basic account details only; video import and direct posting are not available yet.</p>
    {status.isLoading && <p className="field-note" role="status">Checking connected accounts…</p>}
    {status.isError && <div className="network-notice is-error" role="alert">Account status is unavailable. <button type="button" className="text-link" onClick={() => void status.refetch()}>Try again</button></div>}
    {status.data && <ul className="social-connection-list">
      {providers.map(provider => {
        const connection = status.data?.[provider.id];
        const locked = busy !== null;
        const canConnect = Boolean(connection?.configured && !connection.connected);
        const needsReconnect = Boolean(connection?.needsReconnect);
        const connecting = busy === provider.id;
        return <li key={provider.id} className="social-connection-row">
          <div className="social-connection-copy">
            <div className="social-connection-name">{provider.label}{connection?.connected && !needsReconnect && <span className="social-connected-label"><Check size={14} aria-hidden="true" /> Connected</span>}</div>
            <p>{connection?.connected ? (needsReconnect ? "Authorization expired. Reconnect to refresh account access." : connection.displayName || "Account linked") : connection?.configured ? "Not connected" : "Unavailable until provider app setup is complete."}</p>
            {provider.id === "youtube" && <p className="field-note">YouTube linking currently supports a Google account with exactly one channel. You cannot choose between multiple channels yet.</p>}
          </div>
          <div className="social-connection-actions">
            {connection?.connected ? <>
              {needsReconnect && <button type="button" className="button-outline" disabled={locked || connecting} onClick={() => void startConnect(provider.id)}>{connecting ? <><LoaderCircle size={15} className="social-spin" aria-hidden="true" /> Connecting…</> : "Reconnect"}</button>}
              <button type="button" className="button-outline" disabled={locked} onClick={() => void endConnect(provider.id)}>{busy === provider.id ? <><LoaderCircle size={15} className="social-spin" aria-hidden="true" /> Working…</> : <><Unlink2 size={15} aria-hidden="true" /> Disconnect</>}</button>
            </> : <button type="button" className="button-outline" disabled={!canConnect || locked} onClick={() => void startConnect(provider.id)}>{connecting ? <><LoaderCircle size={15} className="social-spin" aria-hidden="true" /> Connecting…</> : <><Link2 size={15} aria-hidden="true" /> Connect <ArrowUpRight size={14} aria-hidden="true" /></>}</button>}
          </div>
        </li>;
      })}
    </ul>}
    {!status.isError && status.data && providers.some(provider => !status.data?.[provider.id].configured) && <p className="field-note">One or more provider apps, fixed HTTPS callbacks, or the token-encryption key still need setup.</p>}
    {feedback && <p className="social-connection-feedback" role="status">{feedback}</p>}
    <p className="field-note">WorkRival stores account access tokens encrypted on the server. Disconnect removes the local token; if a provider does not confirm revocation, remove WorkRival from that provider’s settings too.</p>
  </section>;
}
