import { describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { ACCESS_EVIDENCE, ACCESS_CATEGORIES } from "../lib/stage2-evidence";
import { AccessInvestigation } from "../components/AccessInvestigation";
import { submitStageServerFn } from "../api/submissions";

vi.mock("../api/submissions", () => ({
  submitStageServerFn: vi.fn(),
}));

vi.mock("../lib/supabase-client", () => ({
  getSupabaseClient: () => null,
  isSupabaseConfigured: false,
}));

describe("Stage 2 — Access Investigation Evidence Integrity", () => {
  it("provides at least 12 interconnected evidence records", () => {
    expect(ACCESS_EVIDENCE.length).toBeGreaterThanOrEqual(12);
    expect(ACCESS_EVIDENCE.length).toBe(15);
  });

  it("verifies every evidence record contains required forensic fields", () => {
    const ids = new Set<string>();

    for (const record of ACCESS_EVIDENCE) {
      expect(record.id).toBeTruthy();
      expect(record.time).toMatch(/^\d{2}:\d{2}:\d{2}$/);
      expect(ACCESS_CATEGORIES).toContain(record.category);
      expect(record.source.length).toBeGreaterThan(5);
      expect(record.title.length).toBeGreaterThan(10);
      expect(record.summary.length).toBeGreaterThan(20);
      expect(record.detail.length).toBeGreaterThan(50);
      expect(record.tags.length).toBeGreaterThanOrEqual(2);

      // Verify unique IDs
      expect(ids.has(record.id)).toBe(false);
      ids.add(record.id);
    }
  });

  it("includes all required evidence domains: IAM, AUTH, CONFIG, ACCESS, and AUDIT", () => {
    const categoriesPresent = new Set(ACCESS_EVIDENCE.map((r) => r.category));
    expect(categoriesPresent.has("IAM")).toBe(true);
    expect(categoriesPresent.has("AUTH")).toBe(true);
    expect(categoriesPresent.has("CONFIG")).toBe(true);
    expect(categoriesPresent.has("ACCESS")).toBe(true);
    expect(categoriesPresent.has("AUDIT")).toBe(true);
  });

  it("includes at least three realistic, distinguishable distractions", () => {
    const distractionIds = ["AUTH-LOG-204", "DOC-WEB-205", "SEC-ALR-207"];
    for (const dId of distractionIds) {
      const record = ACCESS_EVIDENCE.find((r) => r.id === dId);
      expect(record).toBeDefined();
      expect(record?.tags).toContain("distraction");
    }
  });

  it("includes the core causal chain for access via overprivileged service identity", () => {
    const coreCausalIds = [
      "IAM-POL-201", // Overprivileged role
      "CFG-AUD-202", // Config v17 regex update
      "CFG-DEP-203", // Config v17 deployed
      "ACL-CHK-206", // Container ACL inheritance
      "STS-ISS-208", // Automated token issuance
      "SCH-LOG-209", // Scheduled cron trigger
      "WKR-CFG-210", // Worker query evaluation
      "API-VAL-211", // Gateway token check
      "AUTH-EVAL-212", // Vault Authz ALLOW
      "OBJ-RET-213", // Object retrieval
      "KEY-ROT-215", // HSM keys intact (no stolen key)
    ];

    for (const cId of coreCausalIds) {
      const record = ACCESS_EVIDENCE.find((r) => r.id === cId);
      expect(record).toBeDefined();
    }
  });

  it("preserves chronological timestamp sequence across events", () => {
    const times = ACCESS_EVIDENCE.map((r) => r.time);
    const sortedTimes = [...times].sort((a, b) => a.localeCompare(b));
    expect(times).toEqual(sortedTimes);
  });
});

describe("Stage 2 — AccessInvestigation Component Interactions", () => {
  it("renders Stage 2 panel and evidence vault correctly", () => {
    const onComplete = vi.fn();
    render(<AccessInvestigation done={false} onComplete={onComplete} />);

    expect(
      screen.getByText("Stage 02 - Access Investigation"),
    ).toBeInTheDocument();
    expect(screen.getByText("Access Evidence Vault")).toBeInTheDocument();
    expect(screen.getAllByText("IAM-POL-201").length).toBeGreaterThan(0);
    expect(
      screen.queryByText(/This prototype stores progress in the current page state only/i),
    ).not.toBeInTheDocument();
  });

  it("filters evidence by category buttons and search query", () => {
    const onComplete = vi.fn();
    render(<AccessInvestigation done={false} onComplete={onComplete} />);

    // Click CONFIG category filter
    const configButton = screen.getByRole("button", { name: "CONFIG" });
    fireEvent.click(configButton);
    expect(screen.getByText("CFG-AUD-202")).toBeInTheDocument();

    // Search query
    const searchInput = screen.getByPlaceholderText(/Search IDs, principals/i);
    fireEvent.change(searchInput, { target: { value: "CFG-DEP-203" } });
    expect(screen.getByText("CFG-DEP-203")).toBeInTheDocument();
  });

  it("supports timeline record selection and bookmarking", () => {
    const onComplete = vi.fn();
    render(<AccessInvestigation done={false} onComplete={onComplete} />);

    // Bookmark button
    const bookmarkButton = screen.getByRole("button", {
      name: /^bookmark$/i,
    });
    fireEvent.click(bookmarkButton);
    expect(
      screen.getByRole("button", { name: /bookmarked/i }),
    ).toBeInTheDocument();

    // Add to timeline
    const timelineAddButton = screen.getByRole("button", {
      name: /add to access timeline/i,
    });
    fireEvent.click(timelineAddButton);
    expect(screen.getByText(/remove from access timeline/i)).toBeInTheDocument();
  });

  it("disables submit button until all required report fields satisfy minimums", () => {
    const onComplete = vi.fn();
    render(<AccessInvestigation done={false} onComplete={onComplete} />);

    const submitButton = screen.getByRole("button", {
      name: /submit investigation report/i,
    });
    expect(submitButton).toBeDisabled();

    // Select primary finding
    const select = screen.getByRole("combobox");
    fireEvent.change(select, {
      target: {
        value:
          "svc-exportbridge accessed the roadmap via a legitimate automated STS token and overprivileged inherited permissions triggered by Config v17; external delivery and human motive remain unestablished.",
      },
    });

    // Enter evidence IDs
    const evidenceInput = screen.getByPlaceholderText(
      /Example: IAM-POL-201, CFG-AUD-202/i,
    );
    fireEvent.change(evidenceInput, {
      target: { value: "IAM-POL-201, CFG-AUD-202, STS-ISS-208" },
    });

    // Enter textareas
    const establishedTextarea = screen.getByPlaceholderText(
      /Distinguish what the evidence establishes from what remains unknown/i,
    );
    fireEvent.change(establishedTextarea, {
      target: {
        value:
          "Machine auth was legitimate; human motive and post-staging transmission remain unproven.",
      },
    });

    const alternativeTextarea = screen.getByPlaceholderText(
      /Explain an alternative cause and what facts support or weaken it/i,
    );
    fireEvent.change(alternativeTextarea, {
      target: {
        value:
          "Configuration change oversight during routine quarterly updates.",
      },
    });

    const nextEvidenceTextarea = screen.getByPlaceholderText(
      /Specify the next log, artifact, or corroborating source you would request and why/i,
    );
    fireEvent.change(nextEvidenceTextarea, {
      target: {
        value:
          "GitLab commit review telemetry and SEC-5519 ticket logs.",
      },
    });

    const reasoningTextarea = screen.getByPlaceholderText(
      /Explain the sequence from configuration and policy setup to token issuance/i,
    );
    fireEvent.change(reasoningTextarea, {
      target: {
        value:
          "Config v17 deployment allowed svc-exportbridge to inherit overprivileged read access via STS token at 09:32.",
      },
    });

    // Now all requirements are satisfied
    expect(submitButton).not.toBeDisabled();
  });

  it("submits Stage 2 through the server function and does not treat scoring as a database save", async () => {
    const submitMock = vi.mocked(submitStageServerFn);
    submitMock.mockResolvedValue({
      success: true,
      stageId: 2,
      score: 85,
      passed: true,
      remarks: "Server evaluation complete.",
      breakdown: {},
      persistedToSupabase: false,
      persistenceStatus: "no_auth",
      persistenceMessage:
        "SCORED ON SERVER — Sign in to record this verified score on the live leaderboard.",
      completedStages: [2],
    });

    const onComplete = vi.fn();
    const onProgressUpdate = vi.fn();
    render(
      <AccessInvestigation
        done={false}
        onComplete={onComplete}
        onProgressUpdate={onProgressUpdate}
      />,
    );

    fireEvent.change(screen.getByRole("combobox"), {
      target: {
        value:
          "svc-exportbridge accessed the roadmap via a legitimate automated STS token and overprivileged inherited permissions triggered by Config v17; external delivery and human motive remain unestablished.",
      },
    });
    fireEvent.change(
      screen.getByPlaceholderText(/Example: IAM-POL-201, CFG-AUD-202/i),
      { target: { value: "IAM-POL-201, CFG-AUD-202, STS-ISS-208" } },
    );
    fireEvent.change(
      screen.getByPlaceholderText(
        /Distinguish what the evidence establishes from what remains unknown/i,
      ),
      {
        target: {
          value:
            "Machine auth was legitimate; human motive and post-staging transmission remain unproven.",
        },
      },
    );
    fireEvent.change(
      screen.getByPlaceholderText(
        /Explain an alternative cause and what facts support or weaken it/i,
      ),
      {
        target: {
          value:
            "Configuration change oversight during routine quarterly updates.",
        },
      },
    );
    fireEvent.change(
      screen.getByPlaceholderText(
        /Specify the next log, artifact, or corroborating source you would request and why/i,
      ),
      {
        target: {
          value: "GitLab commit review telemetry and SEC-5519 ticket logs.",
        },
      },
    );
    fireEvent.change(
      screen.getByPlaceholderText(
        /Explain the sequence from configuration and policy setup to token issuance/i,
      ),
      {
        target: {
          value:
            "Config v17 deployment allowed svc-exportbridge to inherit overprivileged read access via STS token at 09:32.",
        },
      },
    );

    fireEvent.click(
      screen.getByRole("button", { name: /submit investigation report/i }),
    );

    await waitFor(() => {
      expect(submitMock).toHaveBeenCalledTimes(1);
    });

    expect(submitMock.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({
        data: expect.objectContaining({
          stageId: 2,
        }),
      }),
    );

    expect(await screen.findByText(/Sign in to record this verified score/i)).toBeInTheDocument();
    expect(screen.queryByText(/PERSISTED & SYNCED TO LEADERBOARD/i)).not.toBeInTheDocument();
    expect(onProgressUpdate).toHaveBeenCalledWith([2]);
  });
});
