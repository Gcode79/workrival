import { trpc } from "@/lib/trpc";
import { useState } from "react";

type TargetType = "project" | "profile" | "challenge";

export function ModerationPanel() {
  const [category, setCategory] = useState<"project" | "content">("project");
  const [confirmReport, setConfirmReport] = useState<number | null>(null);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const utils = trpc.useUtils();
  const projects = trpc.moderation.list.useInfiniteQuery({ limit: 20 }, {
    enabled: category === "project",
    getNextPageParam: page => page.nextCursor ?? undefined,
    retry: false,
    refetchOnMount: "always",
  });
  const content = trpc.moderation.listContent.useInfiniteQuery({ limit: 20 }, {
    enabled: category === "content",
    getNextPageParam: page => page.nextCursor ?? undefined,
    retry: false,
    refetchOnMount: "always",
  });
  const reports = category === "project" ? projects : content;
  const items = category === "project"
    ? projects.data?.pages.flatMap(page => page.items.map(report => ({
      ...report, target: {
        type: "project" as const, id: report.projectId, title: report.projectTitle,
        description: null, visible: report.visibility === "public", hiddenByModerator: report.visibility === "hidden",
      },
    })))
    : content.data?.pages.flatMap(page => page.items);
  const hideProject = trpc.moderation.hideReportedProject.useMutation();
  const hideContent = trpc.moderation.hideReportedContent.useMutation();
  const hiding = hideProject.isPending || hideContent.isPending;

  async function hide(reportId: number, type: TargetType) {
    setMessage(null);
    try {
      if (type === "project") await hideProject.mutateAsync({ reportId });
      else await hideContent.mutateAsync({ reportId, type });
    } catch {
      setMessage({ text: "Couldn’t confirm the hide. Refresh the reports to check the current visibility.", error: true });
      return;
    }
    setConfirmReport(null);
    setMessage({ text: "Hidden from public view.", error: false });
    await Promise.allSettled([
      utils.moderation.list.invalidate(),
      utils.moderation.listContent.invalidate(),
      utils.network.projects.list.invalidate(),
      utils.network.projects.get.invalidate(),
      utils.network.profile.get.invalidate(),
      utils.network.profile.me.invalidate(),
      utils.network.challenges.get.invalidate(),
      utils.network.challenges.list.invalidate(),
      utils.network.challenges.entries.invalidate(),
    ]);
  }

  return <section className="moderation-panel" id="moderation-reports" aria-labelledby="moderation-heading">
    <h2 id="moderation-heading">Reports</h2>
    <p>Review member reports before hiding public content.</p>
    <label>Report type <select value={category} disabled={hiding} onChange={event => {
      setCategory(event.target.value === "project" ? "project" : "content");
      setConfirmReport(null);
      setMessage(null);
    }}><option value="project">Stories</option><option value="content">Profiles and challenges</option></select></label>
    {message && <p className="moderation-status" role={message.error ? "alert" : "status"}>{message.text}</p>}
    {reports.isError ? <div className="moderation-state" role="alert">Couldn’t load reports. <button type="button" className="text-link" onClick={() => void reports.refetch()}>Try again</button></div>
      : reports.isLoading ? <p className="moderation-state" role="status">Loading reports…</p>
      : !items?.length ? <p className="moderation-state">No reports to show.</p>
      : <div className="moderation-list">{items.map(({ id, target, reason, details, createdAt }) => <article className="moderation-report" key={id}>
        <p className="eyebrow">REPORT #{id} · <time dateTime={createdAt.toISOString()}>{createdAt.toLocaleString()}</time></p>
        <h3>{target.title}</h3>
        <p><strong>{target.type} #{target.id} · {target.visible ? "Public" : target.hiddenByModerator ? "Hidden" : "Private"}</strong></p>
        {target.description && <p>{target.description}</p>}
        <p><strong>Reason</strong> {reason}</p>
        {details && <p className="moderation-details"><strong>Details</strong> {details}</p>}
        {target.visible && target.type !== "profile" && <a className="text-link" href={`/${target.type}/${target.id}`} target="_blank" rel="noopener noreferrer">Open public {target.type} <span className="sr-only">(opens in a new tab)</span></a>}
        {!target.hiddenByModerator && (confirmReport === id ? <div className="moderation-confirm">
          <p>{target.type === "project" ? "Hide this story from public listings? Existing direct media links may still be accessible." : `Hide this ${target.type} from public view?`}</p>
          <div className="moderation-actions"><button className="button-dark" type="button" disabled={hiding} onClick={() => void hide(id, target.type)}>{hiding ? "Hiding…" : "Confirm hide"}</button><button className="button-outline" type="button" disabled={hiding} onClick={() => setConfirmReport(null)}>Cancel</button></div>
        </div> : <div className="moderation-actions"><button className="button-outline" type="button" disabled={hiding} aria-label={`Hide ${target.type} ${target.title}, report ${id}`} onClick={() => { setMessage(null); setConfirmReport(id); }}>Hide {target.type}</button></div>)}
      </article>)}</div>}
    {reports.hasNextPage && !reports.isError && <button className="button-outline" type="button" disabled={reports.isFetchingNextPage} onClick={() => void reports.fetchNextPage()}>{reports.isFetchingNextPage ? "Loading…" : "Load more reports"}</button>}
  </section>;
}
