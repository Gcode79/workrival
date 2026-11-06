import { trpc } from "@/lib/trpc";
import { useState } from "react";

/** Mounted only from an authenticated admin's settings; the server enforces access. */
export function ModerationPanel() {
  const [confirmReport, setConfirmReport] = useState<number | null>(null);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const utils = trpc.useUtils();
  const reports = trpc.moderation.list.useInfiniteQuery({ limit: 20 }, {
    getNextPageParam: page => page.nextCursor ?? undefined,
    retry: false,
    refetchOnMount: "always",
  });
  const hide = trpc.moderation.hideReportedProject.useMutation();

  async function hideProject(reportId: number) {
    setMessage(null);
    try {
      await hide.mutateAsync({ reportId });
    } catch {
      setMessage({ text: "Couldn’t confirm the hide. The project may already be hidden, or the report may no longer be available. Refresh and check visibility.", error: true });
      return;
    }
    setConfirmReport(null);
    setMessage({ text: "Project hidden from public listings and its public project page. Original media was not deleted.", error: false });
    // Refresh this admin's list and any public project views already open in this client.
    // A refresh failure must not turn a successful hide into a false failure message.
    const refreshes = await Promise.allSettled([
      utils.moderation.list.invalidate(),
      utils.network.projects.list.invalidate(),
      utils.network.projects.get.invalidate(),
      utils.network.challenges.entries.invalidate(),
    ]);
    if (refreshes.some(result => result.status === "rejected")) {
      setMessage({ text: "Project hidden. Some views could not be refreshed; reload to see the latest visibility.", error: false });
    }
  }

  return <section className="moderation-panel" id="moderation-reports" aria-labelledby="moderation-heading">
    <h2 id="moderation-heading">Reports</h2>
    <p>Reports are submitted by members and do not establish wrongdoing.</p>
    <p>Hiding removes a project from public listings and its public project page. It does not delete the original media; direct media links may still be accessible.</p>
    {message && <p className="moderation-status" role={message.error ? "alert" : "status"}>{message.text}</p>}
    {reports.isError ? <div className="moderation-state" role="alert">Couldn’t load reports. <button type="button" className="text-link" onClick={() => void reports.refetch()}>Try again</button></div>
      : reports.isLoading ? <p className="moderation-state" role="status">Loading reports…</p>
      : reports.data?.pages.every(page => page.items.length === 0) ? <p className="moderation-state">No reports to show.</p>
      : <div className="moderation-list">{reports.data?.pages.flatMap(page => page.items).map(report => <article className="moderation-report" key={report.id}>
        <p className="eyebrow">REPORT #{report.id} · <time dateTime={report.createdAt.toISOString()}>{report.createdAt.toLocaleString()}</time></p>
        <h3>{report.projectTitle}</h3>
        <p><strong>Project #{report.projectId} · {report.visibility === "public" ? "Public" : "Hidden"}</strong></p>
        <p><strong>Reason:</strong> {report.reason}</p>
        {report.details && <p className="moderation-details"><strong>Details:</strong> {report.details}</p>}
        {report.visibility === "public" && <a className="text-link" href={`/project/${report.projectId}`} target="_blank" rel="noopener noreferrer">Open public project <span className="sr-only">(opens in a new tab)</span></a>}
        {report.visibility === "public" && (confirmReport === report.id ? <div className="moderation-confirm">
          <p>Hide this project from public listings? Original media will not be deleted and direct media links may still be accessible.</p>
          <div className="moderation-actions"><button className="button-dark" type="button" disabled={hide.isPending} onClick={() => void hideProject(report.id)}>{hide.isPending ? "Hiding…" : "Confirm hide"}</button><button className="button-outline" type="button" disabled={hide.isPending} onClick={() => setConfirmReport(null)}>Cancel</button></div>
        </div> : <div className="moderation-actions"><button className="button-outline" type="button" disabled={hide.isPending} aria-label={`Hide project ${report.projectTitle}, report ${report.id}`} onClick={() => { setMessage(null); setConfirmReport(report.id); }}>Hide project</button></div>)}
      </article>)}</div>}
    {reports.hasNextPage && !reports.isError && <button className="button-outline" type="button" disabled={reports.isFetchingNextPage} onClick={() => void reports.fetchNextPage()}>{reports.isFetchingNextPage ? "Loading…" : "Load more reports"}</button>}
  </section>;
}
