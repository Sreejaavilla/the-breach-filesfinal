export type PersistenceStatus =
  | "saved"
  | "no_auth"
  | "not_configured"
  | "auth_failed"
  | "save_failed";

export const PERSISTENCE_MESSAGES: Record<PersistenceStatus, string> = {
  saved: "PERSISTED & SYNCED TO LEADERBOARD",
  no_auth:
    "SCORED ON SERVER — Sign in to record this verified score on the live leaderboard.",
  not_configured:
    "SCORED ON SERVER — Live leaderboard is unavailable because the server Supabase secret is not configured.",
  auth_failed:
    "SCORED ON SERVER — Session could not be verified, so the score was not saved.",
  save_failed:
    "SCORED ON SERVER — Database save failed, so the leaderboard was not updated.",
};

export const LOCAL_UNSAVED_MESSAGE =
  "LOCAL SCORE ONLY — Submission did not complete, so this result was not written to the leaderboard.";
