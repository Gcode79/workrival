import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import StoryEditor from "../client/src/components/StoryEditor";
import { AuthenticityDisclosure } from "../client/src/components/NetworkViews";

describe("footage attestation UI", () => {
  // This project's Vitest config uses the classic JSX transform for TSX files.
  beforeAll(() => vi.stubGlobal("React", React));
  afterAll(() => vi.unstubAllGlobals());

  it("starts with two separate unchecked consents and identifies the new pledge as required", () => {
    const html = renderToStaticMarkup(React.createElement(StoryEditor, {
      onPublish: async () => {},
      onCancel: () => {},
    }));
    const checkboxes = html.match(/<input[^>]*type="checkbox"[^>]*>/g) ?? [];
    expect(checkboxes).toHaveLength(2);
    expect(checkboxes.every(input => !input.includes("checked"))).toBe(true);
    expect(checkboxes[1]).toContain("required");
    expect(html).toContain("confirm the separate footage attestation");
    expect(html).toMatch(/real work performed by the credited\s+person/);
    expect(html).toContain("is not AI-generated");
    expect(html).toMatch(/visually altered to\s+misrepresent the work or result/);
    expect(html).toMatch(/truthful trims and\s+captions are allowed/);
    expect(html).toContain("not independent verification");
  });

  it("distinguishes a creator's pledge from a missing older pledge without asserting verification", () => {
    const current = renderToStaticMarkup(React.createElement(AuthenticityDisclosure, { creatorAuthenticityAttested: true }));
    const older = renderToStaticMarkup(React.createElement(AuthenticityDisclosure, { creatorAuthenticityAttested: false }));
    expect(current).toContain("The creator attests");
    expect(current).toContain("not AI-generated");
    expect(current).toContain("Ordinary truthful trims and captions are allowed");
    expect(older).toContain("No creator footage attestation is on record");
    expect(older).not.toContain("The creator attests");
    for (const html of [current, older]) {
      expect(html).toContain("not independently verified");
      expect(html).toContain("Nobody can reliably determine from video alone");
      expect(html).toContain("Sign in and use Report");
    }
  });
});
