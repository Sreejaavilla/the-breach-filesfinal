import {
  validateStage1,
  validateStage2,
  validateStage3,
  validateStage4,
  validateStage5,
  type StageValidationResult,
  type Stage1Payload,
  type Stage2Payload,
  type Stage3Payload,
  type Stage4Payload,
} from "./stage-validators";
import { getSupabaseAdminClient, isServerSupabaseReady } from "./supabase-server";
import type { IncidentResponseState } from "../lib/stage5-response";
import {
  PERSISTENCE_MESSAGES,
  type PersistenceStatus,
} from "../lib/persistence-status";

export type SubmitStageInput = {
  stageId: number;
  payload: unknown;
  authToken?: string;
};

export type SubmitStageResponse = {
  success: boolean;
  stageId: number;
  score: number;
  passed: boolean;
  remarks: string;
  breakdown: Record<string, unknown>;
  persistedToSupabase: boolean;
  persistenceStatus: PersistenceStatus;
  persistenceMessage: string;
  totalScore?: number;
  completedStages?: number[];
  caseConcluded?: boolean;
};

export async function executeStageSubmission(data: SubmitStageInput): Promise<SubmitStageResponse> {
  const { stageId, payload, authToken } = data;

  let result: StageValidationResult;
  switch (stageId) {
    case 1:
      result = validateStage1(payload as Stage1Payload);
      break;
    case 2:
      result = validateStage2(payload as Stage2Payload);
      break;
    case 3:
      result = validateStage3(payload as Stage3Payload);
      break;
    case 4:
      result = validateStage4(payload as Stage4Payload);
      break;
    case 5:
      result = validateStage5(payload as IncidentResponseState);
      break;
    default:
      throw new Error(`Invalid stageId: ${stageId}. Valid range is 1 to 5.`);
  }

  let persistedToSupabase = false;
  let persistenceStatus: PersistenceStatus = "not_configured";
  let totalScore = result.score;
  let completedStages = result.passed ? [stageId] : [];
  let caseConcluded = false;

  const admin = getSupabaseAdminClient();

  if (!admin || !isServerSupabaseReady()) {
    persistenceStatus = "not_configured";
  } else if (!authToken?.trim()) {
    persistenceStatus = "no_auth";
  } else {
    try {
      const cleanToken = authToken.startsWith("Bearer ")
        ? authToken.slice(7).trim()
        : authToken.trim();

      const {
        data: { user },
        error: authError,
      } = await admin.auth.getUser(cleanToken);

      if (authError || !user) {
        persistenceStatus = "auth_failed";
        console.error(
          "Supabase auth verification failed for submission:",
          authError?.message || "User not found for token",
        );
      } else {
        const { error: insertError } = await admin.from("stage_submissions").insert({
          user_id: user.id,
          stage_id: stageId,
          payload: payload as Record<string, unknown>,
          score: result.score,
          breakdown: result.breakdown,
          completion_status: result.passed,
        });

        if (insertError) {
          console.error("Failed to insert stage_submission:", insertError);
          throw insertError;
        }

        const { data: progress, error: progressFetchError } = await admin
          .from("user_progress")
          .select("completed_stages, stage_scores, total_score, case_concluded")
          .eq("user_id", user.id)
          .maybeSingle();

        if (progressFetchError) {
          console.error("Failed to query user_progress:", progressFetchError);
        }

        const existingCompleted = (progress?.completed_stages as number[]) || [];
        const existingScores = (progress?.stage_scores as Record<string, number>) || {};

        // Recalculate accurately by also querying all saved stage submissions for this participant
        const { data: allSubmissions, error: subHistoryError } = await admin
          .from("stage_submissions")
          .select("stage_id, score, completion_status")
          .eq("user_id", user.id);

        if (subHistoryError) {
          console.warn("Notice: could not query stage_submissions history:", subHistoryError.message);
        }

        const scoresMap: Record<string, number> = { ...existingScores };
        const completedSet = new Set<number>(existingCompleted);
        if (result.passed) {
          completedSet.add(stageId);
        }

        if (allSubmissions && allSubmissions.length > 0) {
          for (const sub of allSubmissions) {
            const sid = String(sub.stage_id);
            const sc = typeof sub.score === "number" ? sub.score : 0;
            scoresMap[sid] = Math.max(scoresMap[sid] || 0, sc);
            if (sub.completion_status) {
              completedSet.add(sub.stage_id);
            }
          }
        }
        // Current stage score
        scoresMap[String(stageId)] = Math.max(scoresMap[String(stageId)] || 0, result.score);

        const updatedCompleted = Array.from(completedSet).sort((a, b) => a - b);
        const updatedTotal = Object.values(scoresMap).reduce((acc, s) => acc + s, 0);
        const isCaseConcluded = updatedCompleted.length >= 5;

        const { error: upsertError } = await admin
          .from("user_progress")
          .upsert(
            {
              user_id: user.id,
              completed_stages: updatedCompleted,
              current_stage: Math.min(5, Math.max(...updatedCompleted, 0) + 1),
              stage_scores: scoresMap,
              total_score: updatedTotal,
              case_concluded: isCaseConcluded,
              last_activity_at: new Date().toISOString(),
            },
            { onConflict: "user_id" },
          );

        if (upsertError) {
          console.error("Failed to upsert user_progress:", upsertError);
          throw upsertError;
        }

        persistedToSupabase = true;
        persistenceStatus = "saved";
        totalScore = updatedTotal;
        completedStages = updatedCompleted;
        caseConcluded = isCaseConcluded;
      }
    } catch (err) {
      console.error("Failed to persist submission to Supabase:", err);
      persistedToSupabase = false;
      persistenceStatus = "save_failed";
    }
  }

  return {
    success: true,
    stageId,
    score: result.score,
    passed: result.passed,
    remarks: result.remarks,
    breakdown: result.breakdown,
    persistedToSupabase,
    persistenceStatus,
    persistenceMessage: PERSISTENCE_MESSAGES[persistenceStatus],
    totalScore,
    completedStages,
    caseConcluded,
  };
}

export async function fetchLeaderboard() {
  const admin = getSupabaseAdminClient();
  if (!admin || !isServerSupabaseReady()) {
    return {
      connected: false,
      entries: [],
      message: "Supabase not connected. Live leaderboard requires database configuration.",
    };
  }

  try {
    const { data, error } = await admin.from("leaderboard_view").select("*").limit(50);
    if (!error && data) {
      return { connected: true, entries: data || [], message: "Live leaderboard synchronized." };
    }

    // Resilient fallback query if the database view has not been applied yet
    const { data: progressList, error: progressError } = await admin
      .from("user_progress")
      .select("user_id, total_score, completed_stages, case_concluded, last_activity_at")
      .order("total_score", { ascending: false })
      .limit(50);

    if (progressError || !progressList) {
      return { connected: false, entries: [], message: error?.message || progressError?.message || "Error fetching leaderboard." };
    }

    const userIds = progressList.map((p) => p.user_id);
    const { data: profiles } = await admin.from("profiles").select("id, username, role").in("id", userIds);
    const profileMap = new Map((profiles || []).map((p) => [p.id, p]));

    const entries = progressList
      .filter((p) => profileMap.get(p.user_id)?.role !== "admin")
      .map((p) => ({
        username: profileMap.get(p.user_id)?.username || `investigator_${p.user_id.slice(0, 8)}`,
        total_score: p.total_score || 0,
        stages_completed: Array.isArray(p.completed_stages) ? p.completed_stages.length : 0,
        case_concluded: Boolean(p.case_concluded),
        last_activity_at: p.last_activity_at,
      }));

    return { connected: true, entries, message: "Live leaderboard synchronized." };
  } catch (err) {
    return {
      connected: false,
      entries: [],
      message: err instanceof Error ? err.message : "Error fetching leaderboard",
    };
  }
}
