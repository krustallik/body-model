/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

import { BodyMapB2IphoneQaHarness } from "@/components/body-map/b2-iphone-qa-harness";

const storageKey = "bodycast-b2-iphone-qa-run-v1";

describe("BodyMap iPhone QA run controls", () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    Object.defineProperty(window.crypto, "randomUUID", { configurable: true, value: () => "qa-run-123" });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    window.sessionStorage.clear();
  });

  it("requires cold-cache self-attestation before storing a cold run", () => {
    render(<BodyMapB2IphoneQaHarness />);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);

    fireEvent.click(screen.getByRole("button", { name: "Arm cold run" }));

    expect(confirm).toHaveBeenCalledOnce();
    expect(confirm.mock.calls[0]?.[0]).toContain("cannot verify cache clearing");
    expect(window.sessionStorage.getItem(storageKey)).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("Ready");
  });

  it("stores a self-attested cold run only after the user continues", () => {
    render(<BodyMapB2IphoneQaHarness />);
    vi.spyOn(window, "confirm").mockReturnValue(true);
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    fireEvent.click(screen.getByRole("button", { name: "Arm cold run" }));

    const stored = JSON.parse(window.sessionStorage.getItem(storageKey) ?? "null") as {
      runId: string;
      mode: string;
      startedAt: string;
      environment: { cacheClearingSelfAttested: boolean; candidateSha: string };
      interactions: unknown[];
      pageErrors: unknown[];
    } | null;
    expect(stored).toMatchObject({
      runId: "qa-run-123",
      mode: "cold",
      environment: { cacheClearingSelfAttested: true, candidateSha: "not-provided" },
      interactions: [],
      pageErrors: [],
    });
    expect(stored?.startedAt).toMatch(/^\d{4}-\d\d-\d\dT/);
  });

  it("arms a warm run without confirmation and resumes its stored run after reload", async () => {
    vi.useFakeTimers();
    const firstPage = render(<BodyMapB2IphoneQaHarness />);
    const confirm = vi.spyOn(window, "confirm");
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    fireEvent.click(screen.getByRole("button", { name: "Arm warm run" }));

    expect(confirm).not.toHaveBeenCalled();
    expect(JSON.parse(window.sessionStorage.getItem(storageKey) ?? "null")).toMatchObject({
      runId: "qa-run-123",
      mode: "warm",
      environment: { cacheClearingSelfAttested: false, candidateSha: "not-provided" },
    });

    firstPage.unmount();
    render(<BodyMapB2IphoneQaHarness />);
    await act(async () => { vi.advanceTimersByTime(0); });
    expect(screen.getByText(/Capture running/)).toBeTruthy();
  });

  it("keeps the build SHA fixed and lets the owner change the self-reported device label", () => {
    render(<BodyMapB2IphoneQaHarness />);

    const sha = screen.getByLabelText("Candidate SHA") as HTMLInputElement;
    const device = screen.getByLabelText("Device label (self-reported)") as HTMLInputElement;
    expect(sha.readOnly).toBe(true);
    expect(device.value).toContain("iPhone 14 Pro");

    fireEvent.change(device, { target: { value: "iPhone QA device" } });

    expect(device.value).toBe("iPhone QA device");
    expect(screen.getByRole("button", { name: /Download JSON/ }).hasAttribute("disabled")).toBe(true);
  });
});
