import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Exercise the editor's actual submit handler with controlled hook values,
// without a browser, network, database, or additional test dependencies.
const harness = vi.hoisted(() => ({
  states: null as unknown[] | null,
  index: 0,
}));
vi.mock("react", async importOriginal => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useState: (initial: unknown) => {
      if (!harness.states) return actual.useState(initial);
      const states = harness.states;
      const index = harness.index++;
      return [states[index], (next: unknown) => {
        states[index] = typeof next === "function" ? next(states[index]) : next;
      }];
    },
    useEffect: (...args: Parameters<typeof actual.useEffect>) => {
      if (!harness.states) return actual.useEffect(...args);
    },
    useId: () => (harness.states ? "test-editor" : actual.useId()),
    useRef: (initial: unknown) =>
      harness.states ? { current: initial } : actual.useRef(initial),
  };
});

import StoryEditor from "../client/src/components/StoryEditor";

const noOp = async () => {};

function renderEditor(states: unknown[], onPublish: ReturnType<typeof vi.fn>) {
  harness.states = states;
  harness.index = 0;
  try {
    return StoryEditor({ onPublish, onCancel() {} }) as React.ReactElement<any>;
  } finally {
    harness.states = null;
  }
}

function editorWithAttestations(rights: boolean, authenticity: boolean) {
  const file = { name: "original.mp4" } as File;
  const states = [
    [{ stage: "before", file, url: "blob:original", duration: 10, startInput: "1", endInput: "3", caption: "", error: "" }],
    "A story", "Description", "Carpenter", "", "client",
    rights, authenticity, false, false, "", false, 0, null, "",
  ];
  const onPublish = vi.fn(async () => {});
  const form = renderEditor(states, onPublish);
  return { form, file, onPublish, states };
}

function findElement(node: unknown, predicate: (element: React.ReactElement<any>) => boolean): React.ReactElement<any> | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const match = findElement(child, predicate);
      if (match) return match;
    }
  } else if (React.isValidElement<any>(node)) {
    if (predicate(node)) return node;
    return findElement(node.props.children, predicate);
  }
}

describe("story editor original-footage privacy", () => {
  beforeAll(() => vi.stubGlobal("React", React));
  afterAll(() => vi.unstubAllGlobals());

  it("discloses full-file access and hiding behavior before the video selectors", () => {
    const html = renderToStaticMarkup(React.createElement(StoryEditor, {
      onPublish: noOp,
      onCancel() {},
    }));
    const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    expect(text).toContain("Complete original clips are uploaded.");
    expect(text).toContain("Anyone with their storage URLs can access them, including video and audio trimmed out of playback.");
    expect(text).toContain("Trimming does not remove that material, and hiding a story does not delete the original files.");
    expect(html.indexOf("Before publishing:")).toBeLessThan(html.indexOf('type="file"'));
    expect(text).toContain("up to 20 MB each");
    expect(text).toContain("footage edited before upload cannot be verified");
  });

  it("starts with two separate unchecked required pledges, including explicit original-video consent", () => {
    const html = renderToStaticMarkup(React.createElement(StoryEditor, {
      onPublish: noOp,
      onCancel() {},
    }));
    const labels = [...html.matchAll(/<label class="ws-attest-check">([\s\S]*?)<\/label>/g)].map(match => match[1]);
    expect(labels).toHaveLength(2);
    for (const label of labels) {
      expect(label).toMatch(/<input[^>]*type="checkbox"[^>]*required/);
      expect(label).not.toMatch(/<input[^>]*\schecked/);
    }
    const rightsText = labels[0].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    expect(rightsText).toContain("I have the rights and any necessary consent to share this footage, and I have represented the work truthfully.");
    expect(rightsText).toContain("I consent to sharing the full original videos, including trimmed-out video and audio.");
    expect(labels[1]).toContain("is not AI-generated");
    expect(html).toContain("not independent verification");
    expect(html).toContain("confirm the separate footage attestation");
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*disabled/);
  });

  it.each([
    [false, false],
    [false, true],
    [true, false],
  ])("blocks submission without both pledges (rights=%s, authenticity=%s)", async (rights, authenticity) => {
    const { form, onPublish } = editorWithAttestations(rights, authenticity);
    const preventDefault = vi.fn();
    await form.props.onSubmit({ preventDefault });
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(onPublish).not.toHaveBeenCalled();
  });

  it("also blocks an error on an empty slot when another clip is valid", async () => {
    const { states, onPublish } = editorWithAttestations(true, true);
    (states[0] as unknown[]).push({
      stage: "after", file: null, url: "", duration: null,
      startInput: "0", endInput: "", caption: "", error: "Choose a video file (video/*).",
    });
    const form = renderEditor(states, onPublish);
    const publishButton = findElement(form, element => element.type === "button" && element.props.type === "submit");
    expect(publishButton?.props.disabled).toBe(true);
    await form.props.onSubmit({ preventDefault() {} });
    expect(onPublish).not.toHaveBeenCalled();
  });

  it("blocks an invalid replacement until a valid replacement is loaded", async () => {
    const { form, file, onPublish, states } = editorWithAttestations(true, true);
    const fileInput = findElement(form, element => element.type === "input" && element.props.type === "file");
    expect(fileInput).toBeDefined();
    const invalid = { name: "too-large.mp4", type: "video/mp4", size: 21 * 1024 * 1024 };
    fileInput!.props.onChange({ currentTarget: { files: [invalid], value: "invalid" } });
    const slots = () => states[0] as { file: File | null; error: string; duration: number | null }[];
    expect(slots()[0].file).toBe(file);
    expect(slots()[0].error).toContain("20 MB limit");
    const oldPreview = findElement(form, element => element.props.slot?.file === file && typeof element.props.onMetadata === "function");
    expect(oldPreview).toBeDefined();
    oldPreview!.props.onMetadata("blob:original", 10);
    expect(slots()[0].error).toContain("20 MB limit");

    let rerendered = renderEditor(states, onPublish);
    const publishButton = findElement(rerendered, element => element.type === "button" && element.props.type === "submit");
    expect(publishButton?.props.disabled).toBe(true);
    await rerendered.props.onSubmit({ preventDefault() {} });
    expect(onPublish).not.toHaveBeenCalled();

    const createUrl = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:replacement");
    try {
      const replacement = { name: "replacement.mp4", type: "video/mp4", size: 100 } as File;
      const replacementInput = findElement(rerendered, element => element.type === "input" && element.props.type === "file");
      replacementInput!.props.onChange({ currentTarget: { files: [replacement], value: "valid" } });
      expect(slots()[0].file).toBe(replacement);
      expect(slots()[0].error).toBe("");
      rerendered = renderEditor(states, onPublish);
      await rerendered.props.onSubmit({ preventDefault() {} });
      expect(onPublish).not.toHaveBeenCalled(); // Metadata has not loaded yet.
      const preview = findElement(rerendered, element => element.props.slot?.file === replacement && typeof element.props.onMetadata === "function");
      expect(preview).toBeDefined();
      preview!.props.onMetadata("blob:replacement", 10);
      rerendered = renderEditor(states, onPublish);
      await rerendered.props.onSubmit({ preventDefault() {} });
      expect(onPublish).toHaveBeenCalledOnce();
      expect(onPublish).toHaveBeenCalledWith(expect.objectContaining({ clips: [expect.objectContaining({ file: replacement })] }));
    } finally {
      createUrl.mockRestore();
    }
  });

  it("submits the unchanged original file only after both pledges are confirmed", async () => {
    const { form, file, onPublish } = editorWithAttestations(true, true);
    await form.props.onSubmit({ preventDefault() {} });
    expect(onPublish).toHaveBeenCalledOnce();
    expect(onPublish).toHaveBeenCalledWith(expect.objectContaining({
      rightsAttested: true,
      authenticityAttested: true,
      clips: [expect.objectContaining({ file, start: 1, end: 3, duration: 10 })],
    }));
  });
});
