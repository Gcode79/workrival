import { Copy, Share2 } from "lucide-react";
import { useState } from "react";

export type SocialShareProps = { title: string; url: string; label?: string };

/** Link sharing is not direct publishing. A resolved share does not prove a post was made. */
export default function SocialShare({ title, url, label = "Share" }: SocialShareProps) {
  const [status, setStatus] = useState("");
  const [manualCopy, setManualCopy] = useState(false);
  const [busy, setBusy] = useState(false);

  async function copyLink() {
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(url);
      setManualCopy(false);
      setStatus("Link copied.");
    } catch {
      setManualCopy(true);
      setStatus("Couldn’t copy automatically. Select and copy the link below.");
    }
  }

  async function share() {
    setStatus("");
    setManualCopy(false);
    setBusy(true);
    try {
      if (typeof navigator.share === "function") {
        try {
          await navigator.share({ title, text: title, url });
          setStatus("Share dialog closed. This does not confirm a post was published.");
        } catch (error) {
          if (error instanceof Error && error.name === "AbortError") {
            setStatus("Sharing cancelled.");
          } else {
            setStatus("Couldn’t open sharing. You can copy the link instead.");
            setManualCopy(true);
          }
        }
      } else {
        await copyLink();
      }
    } finally {
      setBusy(false);
    }
  }

  return <div className="social-share"><button type="button" className="button-outline" onClick={() => void share()} disabled={busy}><Share2 size={17} aria-hidden="true" />{busy ? "Opening…" : label}</button>{manualCopy && <div className="share-fallback"><input aria-label="Link to copy" readOnly value={url} onFocus={event => event.currentTarget.select()} /><button type="button" className="button-outline" onClick={() => void copyLink()}><Copy size={16} aria-hidden="true" />Copy link</button></div>}<p className="share-status" role="status">{status}</p></div>;
}
