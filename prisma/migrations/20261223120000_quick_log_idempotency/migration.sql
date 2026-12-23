-- Durable idempotency ledger for Quick Log submissions.
-- Request rows and accounting writes are committed in the same transaction.
CREATE TABLE "public"."quick_log_requests" (
  "id" TEXT NOT NULL,
  "interpreter_id" INTEGER NOT NULL,
  "request_key" UUID NOT NULL,
  "payload_hash" VARCHAR(64) NOT NULL,
  "call_session_id" INTEGER,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "quick_log_requests_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "quick_log_requests_interpreter_id_fkey"
    FOREIGN KEY ("interpreter_id") REFERENCES "public"."interpreters"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "quick_log_requests_call_session_id_fkey"
    FOREIGN KEY ("call_session_id") REFERENCES "public"."call_sessions"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "quick_log_requests_interpreter_key"
  ON "public"."quick_log_requests"("interpreter_id", "request_key");
CREATE UNIQUE INDEX "quick_log_requests_call_session_id_key"
  ON "public"."quick_log_requests"("call_session_id");
CREATE INDEX "idx_quick_log_requests_created_at"
  ON "public"."quick_log_requests"("created_at");
