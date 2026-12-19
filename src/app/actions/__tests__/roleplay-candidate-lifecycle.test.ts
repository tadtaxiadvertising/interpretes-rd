// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => {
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
      { id: "scn-1", sessionId: "sess-1", order: 0 },
      { id: "scn-2", sessionId: "sess-1", order: 1 },
    ] as Array<{ id: string; sessionId: string; order: number }>,
    responses: [] as Array<Record<string, unknown>>,
    access: {
      id: "access-1",
      sessionId: "sess-1",
      validatedAt: new Date("2026-12-01T00:00:00.000Z"),
      usedAt: null as Date | null,
    },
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
          where.id === state.session.id ? state.session : null,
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
      },
      $queryRaw: async () => [],
    };
  }

  const fakeDb = {
    $transaction: async (
      callback: (tx: ReturnType<typeof createTx>) => Promise<unknown>,
    ) => callback(createTx()),
  };

  return { state, fakeDb, advanceApplication: vi.fn(), confirmUpload: vi.fn() };
});

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => ({ value: "sess-1" }) }),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

vi.mock("@/lib/auth/actions", () => ({
  validateAction: async () => ({
    user: { id: "candidate-5" },
    profile: { id: "candidate-5" },
  }),
}));

vi.mock("@/lib/identity/resolve-user", () => ({
  resolveCurrentIdentity: async () => ({
    role: "candidate",
    candidateId: 5,
    interpreterId: null,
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

vi.mock("@/lib/prisma", () => ({ default: m.fakeDb }));

import {
  confirmRoleplayResponse,
  saveSelfAssessment,
  submitRoleplaySession,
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

describe("candidate roleplay lifecycle composition", () => {
  beforeEach(() => {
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
      { id: "scn-1", sessionId: "sess-1", order: 0 },
      { id: "scn-2", sessionId: "sess-1", order: 1 },
    ];
    m.state.responses = [];
    m.state.access = {
      id: "access-1",
      sessionId: "sess-1",
      validatedAt: new Date("2026-12-01T00:00:00.000Z"),
      usedAt: null,
    };
    m.state.audioJobs = [];
    m.confirmUpload.mockResolvedValue("https://signed.example/confirmed.webm");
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
});
