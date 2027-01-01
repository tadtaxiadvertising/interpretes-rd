// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const m = vi.hoisted(() => ({
  guard: vi.fn(),
  upsert: vi.fn(),
  findFirst: vi.fn(),
  accounts: vi.fn(),
  create: vi.fn(),
}));
vi.mock('@/lib/api-auth', () => ({ guardApiAuth: m.guard }));
vi.mock('@/lib/prisma', () => ({
  default: {
    interpreter: { upsert: m.upsert, findFirst: m.findFirst },
    account: { findMany: m.accounts },
    productionLog: { create: m.create },
  },
}));

import { POST } from './route';

function request(type: string | null, file: string | Blob | null) {
  const form = new FormData();
  if (type !== null) form.append('type', type);
  if (typeof file === 'string') form.append('file', file);
  else if (file) form.append('file', file, 'synthetic.csv');
  return new NextRequest('https://interpretes.example/api/import/csv', { method: 'POST', body: form });
}
const csv = (content: string) => new Blob([content], { type: 'text/csv' });
const directory = 'ID,Name,Status,Tariff\nI-1,Synthetic Interpreter,Activo,0.15\n';
const production = 'InterpreterID,Date,Minutes,Calls\nI-1,2026-12-01,10,2\n';
const diagnostic = 'Synthetic confidential database diagnostic';

function expectPrivate(response: Response) {
  expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  const vary = response.headers.get('Vary')?.toLowerCase().split(',').map(value => value.trim());
  for (const field of ['authorization', 'cookie', 'origin']) expect(vary).toContain(field);
}
function expectNoDatabase() {
  for (const mock of [m.upsert, m.findFirst, m.accounts, m.create]) expect(mock).not.toHaveBeenCalled();
}

describe('legacy CSV import administrative privacy and supported input', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    m.guard.mockResolvedValue(null);
    m.upsert.mockResolvedValue({});
    m.findFirst.mockResolvedValue({ id: 7 });
    m.accounts.mockResolvedValue([]);
    m.create.mockResolvedValue({});
  });

  it.each([401, 403])('denies %i before parsing or accessing data', async (status) => {
    m.guard.mockResolvedValueOnce(Response.json({ error: 'Denied' }, { status }));
    const req = request('interpreters', csv(directory));
    const parse = vi.spyOn(req, 'formData');
    const response = await POST(req);
    expect(m.guard).toHaveBeenCalledWith(req, 'admin');
    expect(parse).not.toHaveBeenCalled();
    expectNoDatabase();
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error: 'Denied' });
    expectPrivate(response);
  });

  it.each(['qa', 'unknown', '', null])('rejects unsupported type %j without DB operations', async (type) => {
    const response = await POST(request(type, csv(directory)));
    expect(response.status).toBe(400);
    expectPrivate(response);
    expectNoDatabase();
  });

  it.each([null, 'not a file', new Blob([])])('rejects absent, text or empty file', async (file) => {
    const response = await POST(request('interpreters', file));
    expect(response.status).toBe(400);
    expectPrivate(response);
    expectNoDatabase();
  });

  it('preserves a successful directory import and its private response contract', async () => {
    const response = await POST(request('interpreters', csv(directory)));
    expect(response.status).toBe(200);
    expectPrivate(response);
    expect(await response.json()).toEqual({ success: true, successCount: 1, errorCount: 0, errors: [] });
    expect(m.upsert).toHaveBeenCalledOnce();
    expect(m.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { externalId: 'I-1' },
      update: expect.objectContaining({ name: 'Synthetic Interpreter', tariffPerMinute: 0.15 }),
    }));
  });

  it('never applies creation defaults to an existing interpreter on a minimal CSV row', async () => {
    const response = await POST(request('interpreters', csv('ID,Name\nI-1,Updated Interpreter\n')));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ successCount: 1, errorCount: 0 });
    expect(m.upsert).toHaveBeenCalledTimes(1);
    expect(m.upsert).toHaveBeenCalledWith({
      where: { externalId: 'I-1' },
      update: { name: 'Updated Interpreter' },
      create: expect.objectContaining({
        externalId: 'I-1', name: 'Updated Interpreter', status: 'Activo',
        tariffPerMinute: 0.15, languageA: 'Español', languageB: 'Inglés',
        documentosCompleto: false, monthlyGoal: 2000,
        paymentFrequency: 'Monthly', paymentDay: '1',
      }),
    });
  });

  it('preserves status, campaign and tariff when optional cells are blank', async () => {
    const response = await POST(request('interpreters', csv('ID,Name,Status,Campaign,Tariff\nI-1,Updated Interpreter, , , \n')));
    expect(await response.json()).toMatchObject({ successCount: 1, errorCount: 0 });
    expect(m.upsert.mock.calls[0][0].update).toEqual({ name: 'Updated Interpreter' });
  });

  it('updates only explicitly supplied supported fields, never payroll or profile defaults', async () => {
    const response = await POST(request('interpreters', csv('ID,Name,Status,Campaign,Tariff,paymentFrequency,monthlyGoal,documentosCompleto,languageA\nI-1,Updated Interpreter,Training,New Campaign,0.25,Weekly,100,false,French\n')));
    expect(await response.json()).toMatchObject({ successCount: 1, errorCount: 0 });
    expect(m.upsert.mock.calls[0][0].update).toEqual({
      name: 'Updated Interpreter', status: 'Training', campaign: 'New Campaign', tariffPerMinute: 0.25,
    });
  });

  it('preserves the lower-case header aliases for explicit changes', async () => {
    const response = await POST(request('interpreters', csv('externalId,name,status,campaign,tariffPerMinute\nI-1,Updated Interpreter,Inactivo,New Campaign,0.2\n')));
    expect(await response.json()).toMatchObject({ successCount: 1, errorCount: 0 });
    expect(m.upsert.mock.calls[0][0].update).toEqual({
      name: 'Updated Interpreter', status: 'Inactivo', campaign: 'New Campaign', tariffPerMinute: 0.2,
    });
  });

  it.each([
    'I-1,Updated Interpreter,Unknown,0.25',
    'I-1,Updated Interpreter,Activo,0',
    'I-1,Updated Interpreter,Activo,invalid',
  ])('rejects an invalid explicitly supplied status or tariff before upsert', async (row) => {
    const response = await POST(request('interpreters', csv('ID,Name,Status,Tariff\n' + row + '\n')));
    expect(await response.json()).toMatchObject({ successCount: 0, errorCount: 1 });
    expect(m.upsert).not.toHaveBeenCalled();
  });

  it('preserves a successful production import and its private response contract', async () => {
    const response = await POST(request('production', csv(production)));
    expect(response.status).toBe(200);
    expectPrivate(response);
    expect(await response.json()).toEqual({ success: true, successCount: 1, errorCount: 0, errors: [] });
    expect(m.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      interpreterId: 7, interpretedMinutes: 10, callsAttended: 2,
    }) });
  });

  it('preserves partial counts and data-row numbers without database diagnostics', async () => {
    m.upsert.mockRejectedValueOnce(new Error(diagnostic));
    const response = await POST(request('interpreters', csv(directory + 'I-2,Other Interpreter,Activo,0.15\n')));
    const body = await response.json();
    expect(response.status).toBe(200);
    expectPrivate(response);
    expect(body).toEqual({ success: true, successCount: 1, errorCount: 1, errors: ['Row 1: Verify values and references'] });
    expect(JSON.stringify(body)).not.toContain(diagnostic);
  });

  it('counts every failed row but retains only the first ten safe messages', async () => {
    m.upsert.mockRejectedValue(new Error(diagnostic));
    const input = 'ID,Name,Status,Tariff\n' + Array.from({ length: 12 }, (_, i) => `I-${i},Synthetic Interpreter,Activo,0.15\n`).join('');
    const response = await POST(request('interpreters', csv(input)));
    const body = await response.json();
    expectPrivate(response);
    expect(body.errorCount).toBe(12);
    expect(body.successCount).toBe(0);
    expect(body.errors).toEqual(Array.from({ length: 10 }, (_, i) => `Row ${i + 1}: Verify values and references`));
  });

  it('does not expose row identifiers or raw production-write errors', async () => {
    m.create.mockRejectedValueOnce(new Error(diagnostic));
    const response = await POST(request('production', csv(production)));
    expectPrivate(response);
    expect(await response.json()).toEqual({ success: true, successCount: 0, errorCount: 1, errors: ['Row 1: Verify values and references'] });
  });

  it('returns a generic private 500 and logs only a category on top-level failure', async () => {
    m.accounts.mockRejectedValueOnce(new Error(diagnostic));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const response = await POST(request('production', csv(production)));
      expect(response.status).toBe(500);
      expectPrivate(response);
      expect(await response.json()).toEqual({ error: 'Internal Server Error' });
      expect(log).toHaveBeenCalledWith('Import error:', 'Error');
      expect(JSON.stringify(log.mock.calls)).not.toContain(diagnostic);
      expect(m.create).not.toHaveBeenCalled();
    } finally { log.mockRestore(); }
  });
});
