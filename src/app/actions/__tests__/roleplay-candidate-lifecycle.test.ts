// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "crypto";

const m = vi.hoisted(() => {
  const cookieStore = {
    values: { roleplay_session: "sess-1" } as Record<string, string>,
    get(name: string) {
      return name in cookieStore.values
        ? { value: cookieStore.values[name] }
        : undefined;
    },
    set: vi.fn((name: string, value: string) => {
      cookieStore.values[name] = value;
    }),
  };

  const state = {
    session: {
      id: "sess-1",
      interpreterId: null,
      recruitmentCandidateId: 5,
      status: "INVITED",
      currentScenarioIndex: 0,
      evaluatorId: null,
      qaScoreId: null,
      submittedAt: null,
      access: {
        validatedAt: new Date("2026-12-01T00:00:00.000Z"),
        usedAt: null,
      },
    },
    scenarios: [
      {
        id: "scn-1",
        sessionId: "sess-1",
        order: 0,
        baseAudioUrl: "base/sess-1.webm",
        baseAudioPath: "base/sess-1.webm",
      },
      {
        id: "scn-2",
        sessionId: "sess-1",
        order: 1,
        baseAudioUrl: "base/sess-2.webm",
        baseAudioPath: "base/sess-2.webm",
      },
    ] as Array<{
      id: string;
      sessionId: string;
      order: number;
      baseAudioUrl?: string | null;
      baseAudioPath?: string | null;
    }>,
    responses: [] as Array<Record<string, unknown>>,
    access: {
      id: "access-1",
      sessionId: "sess-1",
      tokenHash: "",
      validatedAt: new Date("2026-12-01T00:00:00.000Z"),
      usedAt: null as Date | null,
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    },
    candidate: { id: 5, resultRoleplay: null as number | null },
    application: { id: 1, candidateId: 5, status: "ROLEPLAY_PENDING" as string },
    qaScores: [] as Array<Record<string, unknown>>,
    authRole: "candidate" as "candidate" | "admin" | "interpreter",
    adminUser: { id: "admin-1", userId: "admin-1", email: "qa@example.com" },
    openingAllowed: true,
    cookieStore,
    audioJobs: [] as Array<Record<string, unknown>>,
  };

  function matchSession(where: Record<string, unknown>): boolean {
    if (where.id !== state.session.id) return false;
    if (where.status !== undefined) {
      const condition = where.status;
      const allowed = Array.isArray(condition)
        ? condition
        : condition && typeof condition === "object" && "in" in condition
          ? condition.in
          : [condition];
      if (!allowed.includes(state.session.status)) return false;
    }
    if (
      where.currentScenarioIndex !== undefined &&
      where.currentScenarioIndex !== state.session.currentScenarioIndex
    )
      return false;
    if (
      where.evaluatorId !== undefined &&
      where.evaluatorId !== state.session.evaluatorId
    )
      return false;
    if (
      where.qaScoreId !== undefined &&
      where.qaScoreId !== state.session.qaScoreId
    )
      return false;
    return true;
  }

  function createTx() {
    return {
      roleplaySession: {
        findUnique: async ({ where }: { where: { id: string } }) =>
          where.id === state.session.id
            ? {
                ...state.session,
                scenarios: state.scenarios.map((scenario) => ({
                  ...scenario,
                  responses: state.responses.filter(
                    (response) => response.scenarioId === scenario.id,
                  ),
                })),
              }
            : null,
        updateMany: async ({
          where,
          data,
        }: {
          where: Record<string, unknown>;
          data: Record<string, unknown>;
        }) => {
          if (!matchSession(where)) return { count: 0 };
          Object.assign(state.session, data);
          return { count: 1 };
        },
        update: async ({
          where,
          data,
        }: {
          where: { id: string };
          data: Record<string, unknown>;
        }) => {
          if (where.id !== state.session.id)
            throw new Error("Unexpected session update");
          Object.assign(state.session, data);
          return state.session;
        },
      },
      roleplayScenario: {
        findFirst: async ({ where }: { where: Record<string, unknown> }) =>
          state.scenarios.find(
            (scenario) =>
              (where.sessionId === undefined ||
                scenario.sessionId === where.sessionId) &&
              (where.id === undefined || scenario.id === where.id) &&
              (where.order === undefined || scenario.order === where.order),
          ) ?? null,
        findMany: async ({ where }: { where: { sessionId: string } }) =>
          state.scenarios
            .filter((scenario) => scenario.sessionId === where.sessionId)
            .sort((a, b) => a.order - b.order)
            .map((scenario) => ({
              ...scenario,
              responses: state.responses.filter(
                (response) => response.scenarioId === scenario.id,
              ),
            })),
      },
      roleplayResponse: {
        findFirst: async ({ where }: { where: { scenarioId: string } }) =>
          state.responses.find(
            (response) => response.scenarioId === where.scenarioId,
          ) ?? null,
        create: async ({ data }: { data: Record<string, unknown> }) => {
          const response = {
            id: `response-${state.responses.length + 1}`,
            ...data,
          };
          state.responses.push(response);
          return response;
        },
        update: async ({
          where,
          data,
        }: {
          where: { id: string };
          data: Record<string, unknown>;
        }) => {
          const response = state.responses.find((item) => item.id === where.id);
          if (!response) throw new Error("Unexpected response update");
          Object.assign(response, data);
          return response;
        },
      },
      roleplayAudioJob: {
        create: async ({ data }: { data: Record<string, unknown> }) => {
          const job = { id: `job-${state.audioJobs.length + 1}`, ...data };
          state.audioJobs.push(job);
          return job;
        },
      },
      roleplayAccess: {
        findFirst: async ({ where }: { where: { tokenHash: string } }) =>
          where.tokenHash && where.tokenHash === state.access.tokenHash
            ? { ...state.access, session: state.session }
            : null,
        updateMany: async ({
          where,
          data,
        }: {
          where: Record<string, unknown>;
          data: Record<string, unknown>;
        }) => {
          if (where.sessionId !== state.access.sessionId) return { count: 0 };
          if (where.usedAt !== undefined && state.access.usedAt !== null)
            return { count: 0 };
          Object.assign(state.access, data);
          return { count: 1 };
        },
        upsert: async ({
          where,
          update,
          create,
        }: {
          where: { sessionId: string };
          update: Record<string, unknown>;
          create: Record<string, unknown>;
        }) => {
          if (where.sessionId !== state.access.sessionId)
            throw new Error("Unexpected access upsert");
          Object.assign(state.access, update);
          if (state.access.tokenHash === undefined)
            state.access.tokenHash = create.tokenHash;
          return state.access;
        },
      },
      qAScore: {
        create: async ({ data }: { data: Record<string, unknown> }) => {
          const score = { id: `qa-${state.qaScores.length + 1}`, ...data };
          state.qaScores.push(score);
          return { id: score.id, totalScore: data.totalScore };
        },
      },
      recruitmentCandidate: {
        update: async ({
          where,
          data,
        }: {
          where: { id: number };
          data: Record<string, unknown>;
        }) => {
          if (where.id !== state.candidate.id)
            throw new Error("Unexpected candidate update");
          Object.assign(state.candidate, data);
          return state.candidate;
        },
      },
      $queryRaw: async () => [],
    };
  }

  const fakeDb = {
    $transaction: async (
      callback: (tx: ReturnType<typeof createTx>) => Promise<unknown>,
    ) => callback(createTx()),
    recruitmentCandidate: {
      findUnique: async ({ where }: { where: { id: number } }) =>
        where.id === state.candidate.id ? state.candidate : null,
    },
    recruitmentApplication: {
      findFirst: async ({ where }: { where: { candidateId: number } }) =>
        where.candidateId === state.candidate.id ? state.application : null,
    },
    roleplaySession: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        if (where.recruitmentCandidateId !== state.session.recruitmentCandidateId)
          return null;
        const excluded = (where.status as { notIn?: string[] } | undefined)
          ?.notIn ?? [];
        if (excluded.includes(state.session.status)) return null;
        return {
          ...state.session,
          baseAudioUrl: "base/sess-1.webm",
          baseAudioPath: "base/sess-1.webm",
          scenarios: state.scenarios,
          qaScore: null,
        };
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: Record<string, unknown>;
        data: Record<string, unknown>;
      }) => {
        if (where.id !== state.session.id) return { count: 0 };
        if (
          where.status !== undefined &&
          where.status !== state.session.status
        )
          return { count: 0 };
        Object.assign(state.session, data);
        return { count: 1 };
      },
      findUnique: async ({ where }: { where: { id: string } }) =>
        where.id === state.session.id
          ? { ...state.session, scenarios: state.scenarios }
          : null,
    },
    roleplayAccess: {
      findFirst: async ({ where }: { where: { tokenHash: string } }) =>
        where.tokenHash && where.tokenHash === state.access.tokenHash
          ? { ...state.access, session: state.session }
          : null,
      upsert: async ({
        where,
        update,
        create,
      }: {
        where: { sessionId: string };
        update: Record<string, unknown>;
        create: Record<string, unknown>;
      }) => {
        if (where.sessionId !== state.access.sessionId)
          throw new Error("Unexpected access upsert");
        Object.assign(state.access, update);
        if (state.access.tokenHash === undefined)
          state.access.tokenHash = create.tokenHash;
        return state.access;
      },
    },
  };

  return {
    state,
    fakeDb,
    advanceApplication: vi.fn(),
    confirmUpload: vi.fn(),
    notifyRoleplayEvaluation: vi.fn(),
    notifyRecruitmentAdmins: vi.fn(async () => undefined),
    notifyCandidateMilestone: vi.fn(async () => undefined),
  };
});

vi.mock("next/headers", () => ({
  cookies: async () => m.state.cookieStore,
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

vi.mock("@/lib/auth/actions", () => ({
  validateAction: async (role?: string | string[]) => {
    const required = Array.isArray(role) ? role : role ? [role] : [];
    if (required.length > 0 && !required.includes(m.state.authRole)) {
      return { error: "Forbidden", code: "FORBIDDEN" };
    }
    if (m.state.authRole === "admin") {
      return { user: m.state.adminUser, profile: m.state.adminUser };
    }
    if (m.state.authRole === "candidate") {
      return {
        user: { id: "candidate-5", email: "candidate@example.com" },
        profile: { id: "candidate-5" },
      };
    }
    if (m.state.authRole === "interpreter") {
      return {
        user: { id: "interpreter-1", email: "interpreter@example.com" },
        profile: { id: "interpreter-1" },
      };
    }
    return { error: "Not authenticated", code: "UNAUTHORIZED" };
  },
}));

vi.mock("@/lib/identity/resolve-user", () => ({
  resolveCurrentIdentity: async () => ({
    role: "candidate",
    candidateId: 5,
    interpreterId: null,
    email: "candidate@example.com",
  }),
}));

vi.mock("@/services/recruitment/transitions", () => ({
  advanceApplication: m.advanceApplication,
}));

vi.mock("@/lib/roleplay", () => ({
  confirmUpload: m.confirmUpload,
  validateAudioMetadata: () => ({ valid: true }),
  getSignedAudioUrl: vi.fn(),
}));

vi.mock("@/lib/security/rate-limit", () => ({
  rateLimit: () => ({ success: true }),
  RATE_LIMITS: { evaluationSubmit: 10 },
}));

vi.mock("@/lib/notifications/notify-roleplay", () => ({
  notifyRoleplayEvaluation: m.notifyRoleplayEvaluation,
}));

vi.mock("@/lib/notifications/notify-recruitment", () => ({
  notifyRecruitmentAdmins: m.notifyRecruitmentAdmins,
}));

vi.mock("@/lib/notifications/notify-candidate", () => ({
  notifyCandidateMilestone: m.notifyCandidateMilestone,
}));

vi.mock("@/lib/roleplay/bilingual-opening-evaluation", () => ({
  prepareOpeningEvaluation: vi.fn(async () => null),
  persistOpeningEvaluation: vi.fn(),
}));

vi.mock("@/lib/roleplay/bilingual-opening-guard", () => ({
  canProgressPastBilingualOpening: vi.fn(async () => m.state.openingAllowed),
  OPENING_REQUIRED_MESSAGE:
    "Confirma el protocolo de apertura bilingüe antes de continuar.",
}));

vi.mock("@/lib/prisma", () => ({ default: m.fakeDb }));

import {
  confirmRoleplayResponse,
  saveSelfAssessment,
  submitRoleplaySession,
  evaluateRoleplay,
  validateInviteToken,
  startCandidateRoleplay,
} from "@/app/actions/roleplay";

const SCORES = {
  protocol: 8,
  interpretation: 9,
  language: 8,
  service: 9,
  technical: 8,
};

const PATH_1 =
  "responses/sess-1/scn-1/123e4567-e89b-42d3-a456-426614174001.webm";
const PATH_1B =
  "responses/sess-1/scn-1/123e4567-e89b-42d3-a456-426614174003.webm";
const PATH_2 =
  "responses/sess-1/scn-2/123e4567-e89b-42d3-a456-426614174002.webm";

function evaluationForm(overrides: Record<string, string> = {}) {
  const form = new FormData();
  form.set("sessionId", "sess-1");
  form.set("protocolScore", "8");
  form.set("interpretationScore", "9");
  form.set("languageScore", "8");
  form.set("serviceScore", "9");
  form.set("technicalScore", "8");
  form.set("criticalError", "off");
  form.set("comments", "QA fixture");
  for (const [key, value] of Object.entries(overrides)) form.set(key, value);
  return form;
}

async function prepareSubmittedSession() {
  await confirmRoleplayResponse({
    sessionId: "sess-1",
    scenarioId: "scn-1",
    recordedAudioUrl: "https://untrusted.test/client-url.webm",
    sourceAudioPath: PATH_1,
    durationSec: 42,
  });
  await saveSelfAssessment({
    sessionId: "sess-1",
    scenarioId: "scn-1",
    scores: SCORES,
    criticalError: false,
  });
  await confirmRoleplayResponse({
    sessionId: "sess-1",
    scenarioId: "scn-2",
    recordedAudioUrl: "https://untrusted.test/client-url-2.webm",
    sourceAudioPath: PATH_2,
    durationSec: 37,
  });
  await saveSelfAssessment({
    sessionId: "sess-1",
    scenarioId: "scn-2",
    scores: SCORES,
    criticalError: false,
  });
  const submitted = await submitRoleplaySession({ sessionId: "sess-1" });
  expect(submitted.success).toBe(true);
}

describe("candidate roleplay lifecycle composition", () => {
  beforeEach(() => {
    // Run after the former fixture cutoff; only Date is faked.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-01-02T00:00:00.000Z"));
    vi.clearAllMocks();
    m.state.session = {
      id: "sess-1",
      interpreterId: null,
      recruitmentCandidateId: 5,
      status: "INVITED",
      currentScenarioIndex: 0,
      evaluatorId: null,
      qaScoreId: null,
      submittedAt: null,
      access: {
        validatedAt: new Date("2026-12-01T00:00:00.000Z"),
        usedAt: null,
      },
    };
    m.state.scenarios = [
      {
        id: "scn-1",
        sessionId: "sess-1",
        order: 0,
        baseAudioUrl: "base/sess-1.webm",
        baseAudioPath: "base/sess-1.webm",
      },
      {
        id: "scn-2",
        sessionId: "sess-1",
        order: 1,
        baseAudioUrl: "base/sess-2.webm",
        baseAudioPath: "base/sess-2.webm",
      },
    ];
    m.state.responses = [];
    m.state.audioJobs = [];
    m.state.access = {
      id: "access-1",
      sessionId: "sess-1",
      tokenHash: "",
      validatedAt: new Date("2026-12-01T00:00:00.000Z"),
      usedAt: null,
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    };
    m.state.candidate = { id: 5, resultRoleplay: null };
    m.state.application = {
      id: 1,
      candidateId: 5,
      status: "ROLEPLAY_PENDING",
    };
    m.state.qaScores = [];
    m.state.authRole = "candidate";
    m.state.openingAllowed = true;
    m.state.cookieStore.values = { roleplay_session: "sess-1" };
    m.state.cookieStore.set.mockClear();
    m.advanceApplication.mockReset();
    m.advanceApplication.mockResolvedValue({
      success: true,
      data: { advanced: false },
    });
    m.confirmUpload.mockResolvedValue(
      "https://signed.example/confirmed.webm",
    );
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("confirms, self-assesses, submits and replays the full candidate flow without duplicates", async () => {
    const first = await confirmRoleplayResponse({
      sessionId: "sess-1",
      scenarioId: "scn-1",
      recordedAudioUrl: "https://untrusted.test/client-url.webm",
      sourceAudioPath: PATH_1,
      durationSec: 42,
    });
    expect(first.success).toBe(true);
    expect(first.data).toMatchObject({
      newlyCreated: true,
      submitted: false,
      sourceAudioPath: PATH_1,
    });
    expect(m.state.responses).toHaveLength(1);
    expect(m.state.audioJobs).toHaveLength(1);
    expect(m.state.session.status).toBe("IN_PROGRESS");
    expect(m.state.session.currentScenarioIndex).toBe(0);

    // A retry with a different object for the same scenario must not overwrite
    // the confirmed recording; the unique response path is the authority.
    const overwrite = await confirmRoleplayResponse({
      sessionId: "sess-1",
      scenarioId: "scn-1",
      recordedAudioUrl: "https://untrusted.test/client-url-2.webm",
      sourceAudioPath: PATH_1B,
      durationSec: 43,
    });
    expect(overwrite).toMatchObject({
      success: false,
      code: "CONFLICT",
      error: "Response already recorded for this scenario",
    });
    expect(m.state.responses).toHaveLength(1);
    expect(m.state.audioJobs).toHaveLength(1);

    const firstAssessment = await saveSelfAssessment({
      sessionId: "sess-1",
      scenarioId: "scn-1",
      scores: SCORES,
      criticalError: false,
      notes: "Primera ronda",
    });
    expect(firstAssessment.success).toBe(true);
    expect(m.state.session.currentScenarioIndex).toBe(1);
    const firstResponse = m.state.responses[0] as Record<string, any>;
    expect(firstResponse.selfScore).toMatchObject({
      ...SCORES,
      criticalError: false,
    });
    expect(firstResponse.selfNotes).toBe("Primera ronda");

    const second = await confirmRoleplayResponse({
      sessionId: "sess-1",
      scenarioId: "scn-2",
      recordedAudioUrl: "https://untrusted.test/client-url-2.webm",
      sourceAudioPath: PATH_2,
      durationSec: 37,
    });
    expect(second.success).toBe(true);
    expect(m.state.responses).toHaveLength(2);
    expect(m.state.audioJobs).toHaveLength(2);
    expect(m.state.session.currentScenarioIndex).toBe(1);

    const secondAssessment = await saveSelfAssessment({
      sessionId: "sess-1",
      scenarioId: "scn-2",
      scores: SCORES,
      criticalError: true,
    });
    expect(secondAssessment.success).toBe(true);
    expect(m.state.session.currentScenarioIndex).toBe(2);

    const submitted = await submitRoleplaySession({ sessionId: "sess-1" });
    expect(submitted.success).toBe(true);
    expect(m.state.session.status).toBe("SUBMITTED");
    expect(m.state.session.submittedAt).toBeInstanceOf(Date);
    expect(m.state.access.usedAt).toBeInstanceOf(Date);
    expect(m.advanceApplication).toHaveBeenCalledWith(
      expect.objectContaining({
        candidateId: 5,
        fromStatuses: ["ROLEPLAY_PENDING", "ROLEPLAY_IN_PROGRESS"],
        toStatus: "ROLEPLAY_REVIEW",
        toStep: "ROLEPLAY_REVIEW",
        eventType: "ROLEPLAY_SUBMITTED",
        actorType: "candidate",
        actorId: "5",
      }),
    );
    expect(m.state.responses).toHaveLength(2);
    expect(m.state.audioJobs).toHaveLength(2);

    // A retry after the committed submission must not duplicate audio or
    // create a second QA/application transition beyond the idempotent advance.
    const retry = await submitRoleplaySession({ sessionId: "sess-1" });
    expect(retry.success).toBe(true);
    expect(m.state.responses).toHaveLength(2);
    expect(m.state.audioJobs).toHaveLength(2);
  });

  it("blocks submission while a scenario lacks its self-assessment", async () => {
    await confirmRoleplayResponse({
      sessionId: "sess-1",
      scenarioId: "scn-1",
      recordedAudioUrl: "https://untrusted.test/client-url.webm",
      sourceAudioPath: PATH_1,
      durationSec: 42,
    });
    await saveSelfAssessment({
      sessionId: "sess-1",
      scenarioId: "scn-1",
      scores: SCORES,
      criticalError: false,
    });

    const result = await submitRoleplaySession({ sessionId: "sess-1" });
    expect(result).toMatchObject({
      success: false,
      code: "INVALID_STATE",
      error: "Complete every recording and self-assessment before submitting",
    });
    expect(m.state.session.status).toBe("IN_PROGRESS");
    expect(m.state.access.usedAt).toBeNull();
    expect(m.advanceApplication).not.toHaveBeenCalled();
  });

  it("claims a submitted session, evaluates it with the canonical score, and rejects replay", async () => {
    await prepareSubmittedSession();
    m.state.authRole = "admin";
    m.advanceApplication.mockClear();
    m.advanceApplication.mockResolvedValue({
      success: true,
      data: { advanced: true, applicationId: 1, version: 2 },
    });

    const first = await evaluateRoleplay(null, evaluationForm());
    expect(first.success).toBe(true);
    expect(first.data).toMatchObject({
      totalScore: 84.5,
      actionRequired: "Feedback Requerido",
      recruitmentCandidateId: 5,
    });
    expect(m.state.session).toMatchObject({
      status: "EVALUATED",
      evaluatorId: "admin-1",
      qaScoreId: "qa-1",
    });
    expect(m.state.session.evaluatedAt).toBeInstanceOf(Date);
    expect(m.state.qaScores).toHaveLength(1);
    expect(m.state.qaScores[0]).toMatchObject({
      totalScore: 84.5,
      criticalError: false,
      accionRequerida: "Feedback Requerido",
      auditor: "qa@example.com",
    });
    expect(m.state.candidate.resultRoleplay).toBe(85);
    expect(m.advanceApplication).toHaveBeenCalledWith(
      expect.objectContaining({
        candidateId: 5,
        fromStatuses: [
          "ROLEPLAY_PENDING",
          "ROLEPLAY_IN_PROGRESS",
          "ROLEPLAY_REVIEW",
        ],
        toStatus: "INTERVIEW_PENDING",
        eventType: "ROLEPLAY_PASSED",
        actorType: "admin",
        actorId: "admin-1",
      }),
    );
    expect(m.notifyRoleplayEvaluation).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: "sess-1",
        totalScore: 84.5,
      }),
    );

    const retry = await evaluateRoleplay(null, evaluationForm());
    expect(retry).toMatchObject({
      success: false,
      error: "Session already evaluated",
      code: "CONFLICT",
    });
    expect(m.state.qaScores).toHaveLength(1);
  });

  it("forces a critical error to 0 and does not advance the candidate", async () => {
    await prepareSubmittedSession();
    m.state.authRole = "admin";
    m.advanceApplication.mockClear();
    m.advanceApplication.mockResolvedValue({
      success: true,
      data: { advanced: false },
    });

    const result = await evaluateRoleplay(
      null,
      evaluationForm({ criticalError: "on" }),
    );
    expect(result.success).toBe(true);
    expect(result.data).toMatchObject({
      totalScore: 0,
      actionRequired: "Advertencia / Coaching",
      recruitmentCandidateId: 5,
    });
    expect(m.state.qaScores).toHaveLength(1);
    expect(m.state.qaScores[0]).toMatchObject({
      totalScore: 0,
      criticalError: true,
    });
    expect(m.state.candidate.resultRoleplay).toBe(0);
    expect(m.advanceApplication).not.toHaveBeenCalled();
  });

  it("rejects an expired invitation without consuming it or binding the session", async () => {
    m.state.access.tokenHash = createHash("sha256")
      .update("expired-token")
      .digest("hex");
    m.state.access.expiresAt = new Date(Date.now() - 1);

    const validation = await validateInviteToken({ token: "expired-token" });

    expect(validation).toMatchObject({
      success: false,
      code: "TOKEN_EXPIRED",
    });
    expect(m.state.access.usedAt).toBeNull();
    expect(m.state.session.status).toBe("INVITED");
    expect(m.state.cookieStore.set).not.toHaveBeenCalled();
    expect(m.advanceApplication).not.toHaveBeenCalled();
  });

  it("validates an invitation without consuming it and starts the session once", async () => {
    m.state.session.status = "INVITED";
    m.state.application.status = "ROLEPLAY_PENDING";
    m.state.authRole = "candidate";
    m.state.openingAllowed = false;
    m.state.access.tokenHash = createHash("sha256")
      .update("invite-token")
      .digest("hex");
    m.state.access.usedAt = null;
    m.state.access.expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);

    const validation = await validateInviteToken({ token: "invite-token" });
    expect(validation.success).toBe(true);
    expect(validation.data).toMatchObject({
      sessionId: "sess-1",
      baseAudioUrl: null,
      candidateName: "Candidate",
    });
    // Validation is not consumption.
    expect(m.state.access.usedAt).toBeNull();
    expect(m.state.cookieStore.values.roleplay_session).toBe("sess-1");

    m.advanceApplication.mockClear();
    m.advanceApplication.mockResolvedValue({
      success: true,
      data: { advanced: true },
    });
    const start = await startCandidateRoleplay();
    expect(start.success).toBe(true);
    expect(start.data).toMatchObject({ sessionId: "sess-1" });
    expect(m.state.session.status).toBe("STARTED");
    // Start binds the cookie/access but does not consume the invitation;
    // submission is the step that sets usedAt.
    expect(m.state.access.usedAt).toBeNull();
    expect(m.state.access.validatedAt).toBeInstanceOf(Date);
    expect(m.advanceApplication).toHaveBeenCalledWith(
      expect.objectContaining({
        candidateId: 5,
        fromStatuses: [
          "APPLIED",
          "INDUCTION_PENDING",
          "ROLEPLAY_PENDING",
        ],
        toStatus: "ROLEPLAY_IN_PROGRESS",
        eventType: "ROLEPLAY_STARTED",
        actorType: "candidate",
        actorId: "5",
      }),
    );
  });
});
