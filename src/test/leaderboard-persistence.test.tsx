import { describe, expect, it, vi, beforeEach } from "vitest";
import { executeStageSubmission, fetchLeaderboard } from "../server/submissions.server";
import * as supabaseServerModule from "../server/supabase-server";
import { notifyLeaderboardUpdate, LEADERBOARD_CHANNEL_NAME, LEADERBOARD_QUERY_KEY } from "../components/LeaderboardView";
import type { SupabaseClient } from "@supabase/supabase-js";

describe("Leaderboard Persistence & Multi-Stage Scoring Flow", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("exports correct query keys and cross-tab channel names", () => {
    expect(LEADERBOARD_QUERY_KEY).toEqual(["leaderboard"]);
    expect(LEADERBOARD_CHANNEL_NAME).toBe("breach_leaderboard_channel");
  });

  it("broadcasts leaderboard refresh events safely", () => {
    const postMessageSpy = vi.fn();
    const closeSpy = vi.fn();

    const originalWindowBC = (window as any).BroadcastChannel;
    const originalGlobalBC = globalThis.BroadcastChannel;

    class MockBroadcastChannel {
      postMessage = postMessageSpy;
      close = closeSpy;
    }

    (window as any).BroadcastChannel = MockBroadcastChannel;
    (globalThis as any).BroadcastChannel = MockBroadcastChannel as any;

    notifyLeaderboardUpdate();

    expect(postMessageSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "LEADERBOARD_REFRESH",
        timestamp: expect.any(Number),
      }),
    );
    expect(closeSpy).toHaveBeenCalledTimes(1);

    (window as any).BroadcastChannel = originalWindowBC;
    globalThis.BroadcastChannel = originalGlobalBC;
  });

  it("evaluates Stage 3, Stage 4, and Stage 5 via executeStageSubmission", async () => {
    // Stage 3
    const res3 = await executeStageSubmission({
      stageId: 3,
      payload: {
        selectedFindingId: "V-FIND-1",
        selectedLimitationId: "V-LIM-1",
        selectedNextStepId: "V-STEP-1",
        alternativeTheory: "Analyst working copy hash diff caused by local pax headers, not tampering.",
        claimAssessments: {
          "CLAIM-1": { status: "supported", citedArtifacts: ["ART-ACQ-301", "ART-EXP-302"] },
          "CLAIM-2": { status: "contradicted", citedArtifacts: ["ART-WRK-304"] },
          "CLAIM-3": { status: "supported", citedArtifacts: ["ART-LOG-306"] },
          "CLAIM-4": { status: "unresolved", citedArtifacts: ["ART-EGR-309", "ART-RES-313"] },
        },
        comparisonsLedger: [
          { artifactA: "ART-ACQ-301", artifactB: "ART-EXP-302", relation: "identical" },
          { artifactA: "ART-ACQ-301", artifactB: "ART-WRK-304", relation: "altered_metadata" },
        ],
      },
    });

    expect(res3.success).toBe(true);
    expect(res3.score).toBeGreaterThanOrEqual(50);
    expect(res3.passed).toBe(true);
    expect(res3.completedStages).toContain(3);

    // Stage 4
    const res4 = await executeStageSubmission({
      stageId: 4,
      payload: {
        claimEvaluations: {
          "CW-01": { status: "corroborated", citedEvidenceIds: ["CFG-AUD-202"] },
          "CW-02": { status: "contradicted", citedEvidenceIds: ["SCH-LOG-209"] },
          "CW-03": { status: "contradicted", citedEvidenceIds: ["ART-PRX-312"] },
          "CW-04": { status: "corroborated" },
          "CW-05": { status: "corroborated", citedEvidenceIds: ["ART-LOG-306"] },
          "CW-06": { status: "contradicted" },
        },
        accountPreference: "ACCT-01",
        conferenceUnresolvedId: "CONF-UNRES-1",
        conferenceExplainedId: "CONF-EXP-1",
        conferenceNextInquiryId: "CONF-INQ-1",
      },
    });

    expect(res4.success).toBe(true);
    expect(res4.score).toBeGreaterThanOrEqual(75);
    expect(res4.passed).toBe(true);
    expect(res4.completedStages).toContain(4);

    // Stage 5
    const res5 = await executeStageSubmission({
      stageId: 5,
      payload: {
        phase1: {
          selectedActionIds: ["ACT-01", "ACT-02", "ACT-03", "ACT-04", "ACT-05"],
          actionPriorities: {
            "ACT-01": "immediate",
            "ACT-02": "immediate",
            "ACT-03": "immediate",
            "ACT-04": "immediate",
            "ACT-05": "secondary",
          },
          justification:
            "Comprehensive non-destructive containment halting the workflow while preserving all forensic records and active tokens.",
        },
        phase2: {
          selectedSourceIds: ["SRC-01", "SRC-02", "SRC-03", "SRC-04", "SRC-05", "SRC-06", "SRC-07"],
          sourcePriorities: {
            "SRC-01": 1,
            "SRC-02": 1,
            "SRC-03": 1,
            "SRC-04": 1,
            "SRC-05": 2,
            "SRC-06": 2,
            "SRC-07": 2,
          },
          custodian: "Lead Forensic Investigator",
          acquisitionMethod: "Read-only disk snapshot with SHA-256 seal",
          evidenceLockerLocation: "Secure enclave storage",
          chainOfCustodyNotes:
            "Full cryptographic bitstream image with hardware write blocking and independent hash logging.",
        },
        phase3: {
          scopeResponses: {
            "SCP-01": "Audit all access logs for /projects/* across deployment.",
            "SCP-02": "Inspect full IAM role definition for wildcard S3 permissions.",
            "SCP-03": "Verify export-worker-03 was solitary executor.",
            "SCP-04": "Audit STS temporary token lifespans and rotate.",
            "SCP-05": "Request external partner SFTP transfer server records.",
            "SCP-06": "Inspect exportbridge commit history for version 17.",
          },
          selectedRecoveryStepIds: ["REC-01", "REC-02", "REC-03", "REC-04", "REC-05"],
          recoveryPlanRationale:
            "Strict rollback of wildcard permissions, token rotation, and comprehensive partner verification before re-enabling jobs.",
        },
        phase4: {
          decisionId: "DEC-OPT-01",
          classifications: {
            "FH-01": "confirmed_fact",
            "FH-02": "confirmed_fact",
            "FH-03": "confirmed_fact",
            "FH-04": "reasonable_hypothesis",
            "FH-05": "reasonable_hypothesis",
            "FH-06": "unresolved_question",
            "FH-07": "unresolved_question",
            "FH-08": "unsupported_claim",
            "FH-09": "unsupported_claim",
            "FH-10": "unsupported_claim",
          },
          decisionRationale:
            "Technical evidence demonstrates internal automated access without corroboration of external egress.",
          nextInvestigationSteps:
            "Request formal transmission verification from external partner and execute byte-level memory inspection.",
        },
      },
    });

    expect(res5.success).toBe(true);
    expect(res5.score).toBe(100);
    expect(res5.passed).toBe(true);
    expect(res5.completedStages).toContain(5);
  });

  it("persists submissions to Supabase and calculates correct total score across all stages without duplication inflation", async () => {
    // Mock user
    const mockUser = { id: "user-123", email: "analyst@novacorp.internal" };
    const savedSubmissions: any[] = [];
    let savedProgress: any = {
      completed_stages: [],
      stage_scores: {},
      total_score: 0,
      case_concluded: false,
    };

    const mockAdmin = {
      auth: {
        getUser: vi.fn().mockResolvedValue({
          data: { user: mockUser },
          error: null,
        }),
      },
      from: vi.fn((table: string) => {
        if (table === "stage_submissions") {
          return {
            insert: vi.fn((row: any) => {
              savedSubmissions.push(row);
              return Promise.resolve({ error: null });
            }),
            select: vi.fn(() => ({
              eq: vi.fn(() => Promise.resolve({ data: savedSubmissions, error: null })),
            })),
          };
        }
        if (table === "user_progress") {
          return {
            select: vi.fn(() => ({
              eq: vi.fn(() => ({
                maybeSingle: vi.fn().mockResolvedValue({ data: savedProgress, error: null }),
              })),
            })),
            upsert: vi.fn((row: any) => {
              savedProgress = { ...row };
              return Promise.resolve({ error: null });
            }),
          };
        }
        return {};
      }),
    } as unknown as SupabaseClient;

    vi.spyOn(supabaseServerModule, "isServerSupabaseReady").mockReturnValue(true);
    vi.spyOn(supabaseServerModule, "getSupabaseAdminClient").mockReturnValue(mockAdmin);

    // 1. Submit Stage 1
    const resStage1 = await executeStageSubmission({
      stageId: 1,
      payload: {
        finding: "Access and staging are supported; external delivery is unconfirmed.",
        evidenceIds: "SCH-01, AUTH-05, DOC-06, EXP-09",
        alternative: "Decoy traffic or scheduled batch job without external egress.",
        nextEvidence: "Request partner B2B SFTP logs and border firewall PCAP records.",
        reasoning: "Internal storage document read was successful but external egress unconfirmed.",
      },
      authToken: "valid-jwt-token",
    });

    expect(resStage1.persistedToSupabase).toBe(true);
    expect(resStage1.persistenceStatus).toBe("saved");
    expect(resStage1.score).toBe(100);
    expect(resStage1.totalScore).toBe(100);
    expect(resStage1.completedStages).toEqual([1]);
    expect(savedProgress.total_score).toBe(100);

    // 2. Submit Stage 2
    const resStage2 = await executeStageSubmission({
      stageId: 2,
      payload: {
        finding:
          "svc-exportbridge accessed the roadmap via a legitimate automated STS token and overprivileged inherited permissions triggered by Config v17; external delivery and human motive remain unestablished.",
        evidenceIds: ["IAM-POL-201", "CFG-AUD-202", "ACL-CHK-206", "STS-ISS-208", "AUTH-EVAL-212"],
        timelineIds: ["IAM-POL-201", "CFG-AUD-202", "STS-ISS-208", "AUTH-EVAL-212", "OBJ-RET-213"],
        establishedVsUnknown:
          "Machine auth was legitimate; human motive and post-staging transmission remain unproven.",
        alternative: "Configuration change oversight during routine quarterly updates.",
        nextEvidence: "GitLab commit review telemetry and SEC-5519 ticket logs.",
        reasoning: "Config v17 deployment allowed svc-exportbridge to inherit overprivileged read access.",
      },
      authToken: "valid-jwt-token",
    });

    expect(resStage2.persistedToSupabase).toBe(true);
    expect(resStage2.persistenceStatus).toBe("saved");
    expect(resStage2.score).toBeGreaterThanOrEqual(75);
    // Total must be sum of Stage 1 (100) and Stage 2 score
    expect(resStage2.totalScore).toBe(100 + resStage2.score);
    expect(resStage2.completedStages).toEqual([1, 2]);
    expect(savedProgress.total_score).toBe(100 + resStage2.score);

    // 3. Resubmit Stage 1 with same or lower score — total MUST NOT inflate
    const resStage1Repeat = await executeStageSubmission({
      stageId: 1,
      payload: {
        finding: "Incomplete finding",
        evidenceIds: "SCH-01",
      },
      authToken: "valid-jwt-token",
    });

    // Score for repeat is lower, total score must still preserve best score (100)
    expect(resStage1Repeat.persistedToSupabase).toBe(true);
    expect(resStage1Repeat.persistenceStatus).toBe("saved");
    expect(resStage1Repeat.totalScore).toBe(100 + resStage2.score);
    expect(savedProgress.total_score).toBe(100 + resStage2.score);
  });

  it("does not report persistence when the investigator is not authenticated", async () => {
    vi.spyOn(supabaseServerModule, "isServerSupabaseReady").mockReturnValue(true);
    vi.spyOn(supabaseServerModule, "getSupabaseAdminClient").mockReturnValue({} as unknown as SupabaseClient);

    const res = await executeStageSubmission({
      stageId: 2,
      payload: {
        finding:
          "svc-exportbridge accessed the roadmap via a legitimate automated STS token and overprivileged inherited permissions triggered by Config v17; external delivery and human motive remain unestablished.",
        evidenceIds: ["IAM-POL-201", "CFG-AUD-202", "ACL-CHK-206", "STS-ISS-208", "AUTH-EVAL-212"],
        timelineIds: ["IAM-POL-201", "CFG-AUD-202", "STS-ISS-208", "AUTH-EVAL-212", "OBJ-RET-213"],
        establishedVsUnknown:
          "Machine auth was legitimate; human motive and post-staging transmission remain unproven.",
        alternative: "Configuration change oversight during routine quarterly updates.",
        nextEvidence: "GitLab commit review telemetry and SEC-5519 ticket logs.",
      },
    });

    expect(res.success).toBe(true);
    expect(res.passed).toBe(true);
    expect(res.persistedToSupabase).toBe(false);
    expect(res.persistenceStatus).toBe("no_auth");
  });

  it("handles Supabase database errors gracefully without reporting false persistence", async () => {
    const mockAdmin = {
      auth: {
        getUser: vi.fn().mockResolvedValue({
          data: { user: { id: "user-err" } },
          error: null,
        }),
      },
      from: vi.fn(() => ({
        insert: vi.fn().mockResolvedValue({
          data: null,
          error: new Error("Database network failure"),
        }),
      })),
    } as unknown as SupabaseClient;

    vi.spyOn(supabaseServerModule, "isServerSupabaseReady").mockReturnValue(true);
    vi.spyOn(supabaseServerModule, "getSupabaseAdminClient").mockReturnValue(mockAdmin);

    const res = await executeStageSubmission({
      stageId: 1,
      payload: {
        finding: "Access and staging are supported; external delivery is unconfirmed.",
        evidenceIds: "SCH-01, AUTH-05, DOC-06, EXP-09",
      },
      authToken: "valid-token",
    });

    expect(res.success).toBe(true);
    // Database save failed, must be reported accurately as false
    expect(res.persistedToSupabase).toBe(false);
    expect(res.persistenceStatus).toBe("save_failed");
    expect(res.persistenceMessage).toMatch(/Database save failed/i);
  });

  it("fetchLeaderboard returns active leaderboard entries and handles view fallback gracefully", async () => {
    // 1. Success with leaderboard_view
    const mockLeaderboardData = [
      {
        username: "agent_keller",
        total_score: 450,
        stages_completed: 5,
        case_concluded: true,
        last_activity_at: new Date().toISOString(),
      },
    ];

    const mockAdmin = {
      from: vi.fn((table: string) => {
        if (table === "leaderboard_view") {
          return {
            select: vi.fn(() => ({
              limit: vi.fn().mockResolvedValue({ data: mockLeaderboardData, error: null }),
            })),
          };
        }
        return {};
      }),
    } as unknown as SupabaseClient;

    vi.spyOn(supabaseServerModule, "isServerSupabaseReady").mockReturnValue(true);
    vi.spyOn(supabaseServerModule, "getSupabaseAdminClient").mockReturnValue(mockAdmin);

    const board = await fetchLeaderboard();
    expect(board.connected).toBe(true);
    expect(board.entries.length).toBe(1);
    expect(board.entries[0]?.username).toBe("agent_keller");
    expect(board.entries[0]?.total_score).toBe(450);
  });

  it("fetchLeaderboard falls back to user_progress and profiles when view is not yet created", async () => {
    const mockProgress = [
      {
        user_id: "u1",
        total_score: 380,
        completed_stages: [1, 2, 3, 4],
        case_concluded: false,
        last_activity_at: new Date().toISOString(),
      },
    ];
    const mockProfiles = [{ id: "u1", username: "agent_palmer", role: "participant" }];

    const mockAdmin = {
      from: vi.fn((table: string) => {
        if (table === "leaderboard_view") {
          return {
            select: vi.fn(() => ({
              limit: vi.fn().mockResolvedValue({
                data: null,
                error: { message: "relation public.leaderboard_view does not exist" },
              }),
            })),
          };
        }
        if (table === "user_progress") {
          return {
            select: vi.fn(() => ({
              order: vi.fn(() => ({
                limit: vi.fn().mockResolvedValue({ data: mockProgress, error: null }),
              })),
            })),
          };
        }
        if (table === "profiles") {
          return {
            select: vi.fn(() => ({
              in: vi.fn().mockResolvedValue({ data: mockProfiles, error: null }),
            })),
          };
        }
        return {};
      }),
    } as unknown as SupabaseClient;

    vi.spyOn(supabaseServerModule, "isServerSupabaseReady").mockReturnValue(true);
    vi.spyOn(supabaseServerModule, "getSupabaseAdminClient").mockReturnValue(mockAdmin);

    const board = await fetchLeaderboard();
    expect(board.connected).toBe(true);
    expect(board.entries.length).toBe(1);
    expect(board.entries[0]?.username).toBe("agent_palmer");
    expect(board.entries[0]?.total_score).toBe(380);
    expect(board.entries[0]?.stages_completed).toBe(4);
  });
});
