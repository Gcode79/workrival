// Upload mutations must bypass tRPC batching so the server can authenticate and
// apply the correct byte limit before parsing a single large request.
export function isLargeUploadPath(path: string): boolean {
  return path === "network.clips.upload" || path === "network.profile.uploadResume";
}
