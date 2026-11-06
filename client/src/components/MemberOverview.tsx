import { trpc } from "@/lib/trpc";

type Counts = { publicStories: number; publicChallengeEntries: number; communityChoiceVotes: number };
type ProfileSnapshot = { isPublic: boolean; openToWork: boolean } | null;
type ProfileState = { data: ProfileSnapshot | undefined; loading: boolean; error: boolean; retry: () => void };
type OverviewState = { data: Counts | undefined; loading: boolean; error: boolean; retry: () => void };

/** Separate presentation keeps saved settings independent of editable form state. */
export function MemberOverviewContent({ overview, profile }: { overview: OverviewState; profile: ProfileState }) {
  const counts = overview.data;
  const savedProfile = profile.data;
  return <section className="member-overview" aria-labelledby="member-overview-title">
    <div className="section-label"><span id="member-overview-title">AT A GLANCE</span><span className="section-label-trailing">ONLY YOU</span></div>
    {overview.loading ? <div className="member-overview-state" role="status">Loading your overview…</div> : overview.error || !counts ? <div className="member-overview-state" role="alert"><p>Couldn’t load your story counts.</p><button className="button-outline" type="button" onClick={overview.retry}>Try again</button></div> : <>
      <dl className="member-overview-counts">
        <div><dt>Public stories</dt><dd>{counts.publicStories.toLocaleString()}</dd></div>
        <div><dt>Public challenge entries</dt><dd>{counts.publicChallengeEntries.toLocaleString()}</dd></div>
        <div><dt>Community-choice votes <span>· all-time</span></dt><dd>{counts.communityChoiceVotes.toLocaleString()}</dd></div>
      </dl>
      {counts.publicStories === 0 && <p className="member-overview-empty">No public stories yet. Stories can be public independently of your profile.</p>}
      <p className="member-overview-method">Counts include only your currently public stories. Challenge entries are stories linked to a challenge, including hidden challenges. All-time votes are recorded votes on those stories; hidden stories and their votes are excluded. Votes are appreciation, not skill certification.</p>
      {counts.publicStories > 0 && !profile.loading && !profile.error && <a className="text-link member-overview-link" href="#your-public-stories">See your public stories</a>}
    </>}
    <div className="member-overview-profile">
      <div className="member-overview-profile-heading"><h2>Saved profile settings</h2>{!profile.loading && !profile.error && <a className="text-link member-overview-link" href="#profile-details">Edit profile</a>}</div>
      {profile.loading ? <p role="status">Loading saved settings…</p> : profile.error || savedProfile === undefined ? <div role="alert"><p>Couldn’t load your saved profile settings.</p><button className="button-outline" type="button" onClick={profile.retry}>Try again</button></div> : savedProfile === null ? <p>Profile not set up yet. Availability has not been set.</p> : <dl className="member-overview-settings">
        <div><dt>Profile visibility</dt><dd>{savedProfile.isPublic ? "Public" : "Private"}<small>{savedProfile.isPublic ? "Details can appear on your public stories." : "Details are private; stories can still be public."}</small></dd></div>
        <div><dt>Availability</dt><dd>{savedProfile.openToWork ? "Open to work" : "Not open to work"}<small>{!savedProfile.isPublic ? "Not visible while your profile is private." : savedProfile.openToWork ? "Shown on your public stories." : "No availability badge is shown."}</small></dd></div>
      </dl>}
      <p className="member-overview-saved-note">Based on your saved profile, not unsaved changes below.</p>
    </div>
  </section>;
}

export default function MemberOverview({ profile }: { profile: ProfileState }) {
  // No polling or background focus/reconnect refresh. Remounting the workspace
  // reloads counts, and stale results are never presented as a successful fetch.
  const query = trpc.dashboard.overview.useQuery(undefined, {
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchInterval: false,
    gcTime: 0,
  });
  return <MemberOverviewContent overview={{ data: query.data, loading: query.isLoading || query.isFetching, error: query.isError, retry: () => { void query.refetch(); } }} profile={profile} />;
}
