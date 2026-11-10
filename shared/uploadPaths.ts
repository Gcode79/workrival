// Do not enable video uploads or story publication until storage is private,
// access-controlled, and supports deletion. Changing this flag alone is unsafe.
export const PRIVATE_MEDIA_STORAGE_IMPLEMENTED = false;

// Upload mutations must bypass tRPC batching so the server can authenticate and
// apply the correct byte limit before parsing a single large request.
export function isLargeUploadPath(path: string): boolean {
  return path === "network.clips.upload" || path === "network.clips.reserve" ||
    path === "network.clips.resume" || path === "network.clips.complete" ||
    path === "network.projects.publish" || path === "network.profile.uploadResume";
}
