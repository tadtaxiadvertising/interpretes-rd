// @vitest-environment node
import { describe, expect, it, vi, beforeEach } from "vitest";

vi.mock("@/lib/prisma", () => {
  const notification = {
    create: vi.fn(),
    findFirst: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
    findMany: vi.fn(),
  };
  const interpreter = {
    findMany: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
    count: vi.fn(),
  };
  const defaultExport = {
    notification,
    interpreter,
    interpreterStatusLog: { create: vi.fn() },
    callSession: { findFirst: vi.fn() },
    $transaction: vi.fn(async (cb: any) => {
      return cb(defaultExport);
    }),
  };
  return { default: defaultExport };
});

vi.mock("@/lib/auth/actions", () => ({
  validateAction: vi.fn(),
}));

import prisma from "@/lib/prisma";
import { validateAction } from "@/lib/auth/actions";
import { detectAnomalies, getAlerts, dismissAlert, dismissAllAlerts } from "../alerts";

const mockPrisma = vi.mocked(prisma);
const mockValidateAction = vi.mocked(validateAction);

function mockAdmin() {
  mockValidateAction.mockResolvedValue({
    user: { role: "admin", userId: "admin-1", email: "admin@test.do" },
    profile: { role: "admin", userId: "admin-1", email: "admin@test.do" },
  } as never);
}

function mockUnauthenticated() {
  mockValidateAction.mockResolvedValue({
    error: "Not authenticated",
    code: "UNAUTHORIZED",
  } as never);
}

function mockNonAdmin() {
  mockValidateAction.mockResolvedValue({
    error: "Access denied: insufficient permissions",
    code: "UNAUTHORIZED",
  } as never);
}

beforeEach(() => {
  vi.clearAllMocks();
  mockAdmin();
});

describe("G11 — createAlert is not exported (internal helper only)", () => {
  it("does not export createAlert, so external callers cannot import it", async () => {
    const alertsModule = await import("../alerts");
    expect((alertsModule as { createAlert?: unknown }).createAlert).toBeUndefined();
    expect(typeof alertsModule.detectAnomalies).toBe("function");
    expect(typeof alertsModule.getAlerts).toBe("function");
  });
});

describe("G11 — detectAnomalies requires admin authorization", () => {
  it("returns zeros and writes nothing when unauthenticated", async () => {
    mockUnauthenticated();
    const result = await detectAnomalies();
    expect(result).toEqual({ offlineLong: 0, busyNoCall: 0, awayLong: 0 });
    expect(mockPrisma.notification.create).not.toHaveBeenCalled();
    expect(mockPrisma.interpreter.updateMany).not.toHaveBeenCalled();
  });

  it("returns zeros and writes nothing when authenticated but not admin", async () => {
    mockNonAdmin();
    const result = await detectAnomalies();
    expect(result).toEqual({ offlineLong: 0, busyNoCall: 0, awayLong: 0 });
    expect(mockPrisma.notification.create).not.toHaveBeenCalled();
    expect(mockPrisma.interpreter.updateMany).not.toHaveBeenCalled();
  });
});

describe("G11 — admin can run detectAnomalies and creates alerts for genuine anomalies", () => {
  it("does not duplicate an existing unread alert for the same interpreter", async () => {
    vi.setSystemTime(new Date("2026-12-28T14:00:00Z"));
    // Call 1 (offline): María. Call 2 (busy): none. Call 3 (away): none.
    mockPrisma.interpreter.findMany
      .mockResolvedValueOnce([{ id: 1, name: "María", externalId: "EXT-001", lastOfflineAt: new Date() }])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);
    mockPrisma.notification.findFirst.mockResolvedValue({ id: "existing-alert" });
    mockPrisma.interpreter.count.mockResolvedValue(0);

    await detectAnomalies();
    vi.useRealTimers();
    expect(mockPrisma.notification.create).not.toHaveBeenCalled();
  });

  it("auto-remediates busy interpreter with no active call inside transaction", async () => {
    vi.setSystemTime(new Date("2026-12-28T14:00:00Z"));
    // Call 1 (offline): none. Call 2 (busy): Ana. Call 3 (away): none.
    mockPrisma.interpreter.findMany
      .mockResolvedValueOnce([]) // offline interpreters
      .mockResolvedValueOnce([{ id: 8, name: "Ana", externalId: "EXT-008", statusChangedAt: null }]) // busy interpreters
      .mockResolvedValueOnce([]); // away interpreters
    mockPrisma.callSession.findFirst.mockResolvedValue(null); // no active call
    mockPrisma.interpreter.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.interpreterStatusLog.create.mockResolvedValue({ id: 1 });
    mockPrisma.notification.findFirst.mockResolvedValue(null);
    mockPrisma.notification.create.mockResolvedValue({ id: "alert-1" });
    mockPrisma.interpreter.count.mockResolvedValue(0);

    const result = await detectAnomalies();
    vi.useRealTimers();
    expect(result.busyNoCall).toBe(1);
    expect(mockPrisma.callSession.findFirst).toHaveBeenCalledWith({
      where: { interpreterId: 8, endedAt: null },
      select: { id: true },
    });
    expect(mockPrisma.interpreter.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 8, status: "Activo", realtimeStatus: "Busy", statusChangedAt: null, callSessions: { none: { endedAt: null } } },
        data: expect.objectContaining({ realtimeStatus: "Online" }),
      })
    );
    expect(mockPrisma.interpreterStatusLog.create).toHaveBeenCalled();
    expect(mockPrisma.notification.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ title: expect.stringContaining("Ana") }),
      })
    );
  });

  it("does NOT auto-remediate when an active call exists inside the transaction", async () => {
    vi.setSystemTime(new Date("2026-12-28T14:00:00Z"));
    // Call 1 (offline): none. Call 2 (busy): Juan. Call 3 (away): none.
    mockPrisma.interpreter.findMany
      .mockResolvedValueOnce([]) // offline interpreters
      .mockResolvedValueOnce([{ id: 7, name: "Juan", externalId: "EXT-007" }]) // busy interpreters
      .mockResolvedValueOnce([]); // away interpreters
    mockPrisma.callSession.findFirst.mockResolvedValue({ id: "call-999" }); // active call exists
    mockPrisma.interpreter.count.mockResolvedValue(0);

    const result = await detectAnomalies();
    vi.useRealTimers();
    expect(result.busyNoCall).toBe(0);
    expect(mockPrisma.callSession.findFirst).toHaveBeenCalledWith({
      where: { interpreterId: 7, endedAt: null },
      select: { id: true },
    });
    expect(mockPrisma.interpreter.updateMany).not.toHaveBeenCalled();
    expect(mockPrisma.interpreterStatusLog.create).not.toHaveBeenCalled();
    expect(mockPrisma.notification.create).not.toHaveBeenCalled();
  });
});

describe("G11 — only committed corrections are counted", () => {
  function mockBusyCandidate() {
    vi.setSystemTime(new Date("2026-12-28T14:00:00Z"));
    mockPrisma.interpreter.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: 9, name: "Synthetic", externalId: "EXT-009", statusChangedAt: new Date("2026-12-28T13:50:00Z") }])
      .mockResolvedValueOnce([]);
    mockPrisma.callSession.findFirst.mockResolvedValue(null);
    mockPrisma.interpreter.count.mockResolvedValue(0);
  }

  it("skips a candidate whose active status or status snapshot changed", async () => {
    mockBusyCandidate();
    mockPrisma.interpreter.updateMany.mockResolvedValueOnce({ count: 0 });
    try {
      const result = await detectAnomalies();
      expect(result.busyNoCall).toBe(0);
      expect(mockPrisma.interpreter.updateMany).toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({
          id: 9, status: "Activo", realtimeStatus: "Busy",
          statusChangedAt: new Date("2026-12-28T13:50:00Z"),
        }),
      }));
      expect(mockPrisma.interpreterStatusLog.create).not.toHaveBeenCalled();
      expect(mockPrisma.notification.create).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it.each(["P2034", "40001"])("does not count a rejected transaction (%s)", async (code) => {
    mockBusyCandidate();
    mockPrisma.$transaction.mockRejectedValueOnce(Object.assign(new Error("Synthetic conflict"), { code }));
    try {
      expect((await detectAnomalies()).busyNoCall).toBe(0);
      expect(mockPrisma.interpreterStatusLog.create).not.toHaveBeenCalled();
      expect(mockPrisma.notification.create).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });
});

describe("G11 — other alert actions require admin", () => {
  it("getAlerts rejects unauthenticated", async () => {
    mockUnauthenticated();
    const result = await getAlerts();
    expect(result.success).toBe(false);
    expect(result.code).toBe("UNAUTHORIZED");
    expect(mockPrisma.notification.create).not.toHaveBeenCalled();
  });

  it("dismissAlert rejects unauthenticated", async () => {
    mockUnauthenticated();
    const result = await dismissAlert("alert-1");
    expect(result.success).toBe(false);
    expect(result.code).toBe("UNAUTHORIZED");
    expect(mockPrisma.notification.update).not.toHaveBeenCalled();
  });

  it("dismissAllAlerts rejects non-admin", async () => {
    mockNonAdmin();
    const result = await dismissAllAlerts();
    expect(result.success).toBe(false);
    expect(result.code).toBe("UNAUTHORIZED");
    expect(mockPrisma.notification.updateMany).not.toHaveBeenCalled();
  });
});
