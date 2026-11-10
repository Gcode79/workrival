import { COOKIE_NAME } from "@shared/const";

/** Preview may block cross-site cookies, so mirror the host-provided bearer fallback used by tRPC. */
export function previewAuthHeaders(): Record<string, string> {
  try {
    const raw = sessionStorage.getItem("manus-cookie");
    if (raw) {
      const prefix = `${COOKIE_NAME}=`;
      const pair = raw.split(";").find(value => value.trim().startsWith(prefix));
      const token = pair?.trim().slice(prefix.length);
      if (token) return { Authorization: `Bearer ${token}` };
    }
  } catch { /* sessionStorage can be unavailable in restricted browsers. */ }
  return {};
}
