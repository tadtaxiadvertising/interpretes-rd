// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const m = vi.hoisted(() => ({
  guard: vi.fn(),
  upsert: vi.fn(),
  findUnique: vi.fn(),
  findMany: vi.fn(),
  accounts: vi.fn(),
  create: vi.fn(),
}));
vi.mock('@/lib/api-auth', () => ({ guardApiAuth: m.guard }));
vi.mock('@/lib/prisma', () => ({
  default: {
    interpreter: { upsert: m.upsert, findUnique: m.findUnique, findMany: m.findMany },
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
  for (const mock of [m.upsert, m.findUnique, m.findMany, m.accounts, m.create]) expect(mock).not.toHaveBeenCalled();
}

describe('legacy CSV import administrative privacy and supported input', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    m.guard.mockResolvedValue(null);
    m.upsert.mockResolvedValue({});
    m.findUnique.mockResolvedValue({ id: 7, name: 'Synthetic Interpreter' });
    m.findMany.mockResolvedValue([{ id: 7, name: 'Synthetic Interpreter' }]);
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
    expect(req.bodyUsed).toBe(false);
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

  it.each(['interpreters', 'production'])('rejects an oversized file for %s before any DB operations', async (type) => {
    const req = request(type, new Blob([new Uint8Array(2 * 1024 * 1024 + 1)]));
    const response = await POST(req);
    expect(response.status).toBe(413);
    expectPrivate(response);
    expectNoDatabase();
  });

  it.each([undefined, '1'])('enforces the actual multipart byte cap with Content-Length %j', async (length) => {
    const req = request('interpreters', new Blob([new Uint8Array(2 * 1024 * 1024 + 64 * 1024 + 1)]));
    if (length === undefined) req.headers.delete('Content-Length');
    else req.headers.set('Content-Length', length);
    const response = await POST(req);
    expect(response.status).toBe(413);
    expectPrivate(response);
    expectNoDatabase();
  });

  it.each(['interpreters', 'production'])('rejects all rows before DB access when %s exceeds 500 records', async (type) => {
    const input = type === 'interpreters'
      ? 'ID,Name\n' + Array.from({ length: 501 }, (_, i) => 'I-' + i + ',Synthetic Interpreter\n').join('')
      : 'InterpreterID,Date,Minutes\n' + 'I-1,2026-12-01,10\n'.repeat(501);
    const response = await POST(request(type, csv(input)));
    expect(response.status).toBe(413);
    expectPrivate(response);
    expectNoDatabase();
  });

  it('accepts exactly 500 valid CSV records', async () => {
    const input = 'ID,Name\n' + Array.from({ length: 500 }, (_, i) => 'I-' + i + ',Synthetic Interpreter\n').join('');
    const response = await POST(request('interpreters', csv(input)));
    expect(response.status).toBe(200);
    expectPrivate(response);
    expect(await response.json()).toMatchObject({ successCount: 500, errorCount: 0 });
    expect(m.upsert).toHaveBeenCalledTimes(500);
  });

  it('counts logical CSV records rather than physical lines inside quoted cells', async () => {
    const input = 'ID,Name\nI-1,"Synthetic\nInterpreter"\n';
    const response = await POST(request('interpreters', csv(input)));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ successCount: 1, errorCount: 0 });
    expect(m.upsert).toHaveBeenCalledOnce();
  });

  it('returns a private 400 for malformed multipart without DB access', async () => {
    const req = new NextRequest('https://interpretes.example/api/import/csv', {
      method: 'POST',
      headers: { 'content-type': 'multipart/form-data; boundary=missing' },
      body: 'Synthetic malformed multipart',
    });
    const response = await POST(req);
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

  it('resolves an explicit ID using the unique key, without name fallback', async () => {
    const response = await POST(request('production', csv(production)));
    expect(await response.json()).toMatchObject({ successCount: 1, errorCount: 0 });
    expect(m.findUnique).toHaveBeenCalledWith({
      where: { externalId: 'I-1' }, select: { id: true, name: true },
    });
    expect(m.findMany).not.toHaveBeenCalled();
    expect(m.create).toHaveBeenCalledOnce();
  });

  it('accepts a matching ID and name including surrounding CSV whitespace', async () => {
    const input = 'InterpreterID,Interpreter,Date,Minutes\n I-1 , Synthetic Interpreter ,2026-12-01,10\n';
    const response = await POST(request('production', csv(input)));
    expect(await response.json()).toMatchObject({ successCount: 1, errorCount: 0 });
    expect(m.findMany).not.toHaveBeenCalled();
    expect(m.create).toHaveBeenCalledWith({ data: expect.objectContaining({ interpreterId: 7 }) });
  });

  it('rejects a known ID with a conflicting name before creating production', async () => {
    const input = 'InterpreterID,Interpreter,Date,Minutes\nI-1,Other Interpreter,2026-12-01,10\n';
    const response = await POST(request('production', csv(input)));
    expect(await response.json()).toMatchObject({ successCount: 0, errorCount: 1 });
    expect(m.findMany).not.toHaveBeenCalled();
    expect(m.create).not.toHaveBeenCalled();
  });

  it('never falls back to a valid name when an explicit ID is unknown', async () => {
    m.findUnique.mockResolvedValueOnce(null);
    const input = 'InterpreterID,Interpreter,Date,Minutes\nUnknown,Synthetic Interpreter,2026-12-01,10\n';
    const response = await POST(request('production', csv(input)));
    expect(await response.json()).toMatchObject({ successCount: 0, errorCount: 1 });
    expect(m.findMany).not.toHaveBeenCalled();
    expect(m.create).not.toHaveBeenCalled();
  });

  it('accepts a name-only row with exactly one matching interpreter', async () => {
    const input = 'Interpreter,Date,Minutes\nSynthetic Interpreter,2026-12-01,10\n';
    const response = await POST(request('production', csv(input)));
    expect(await response.json()).toMatchObject({ successCount: 1, errorCount: 0 });
    expect(m.findUnique).not.toHaveBeenCalled();
    expect(m.findMany).toHaveBeenCalledWith({
      where: { name: 'Synthetic Interpreter' }, select: { id: true, name: true }, take: 2,
    });
    expect(m.create).toHaveBeenCalledWith({ data: expect.objectContaining({ interpreterId: 7 }) });
  });

  it.each([0, 2])('rejects name-only rows with %i matches', async (count) => {
    m.findMany.mockResolvedValueOnce(Array.from({ length: count }, (_, i) => ({
      id: 7 + i, name: 'Synthetic Interpreter',
    })));
    const input = 'Interpreter,Date,Minutes\nSynthetic Interpreter,2026-12-01,10\n';
    const response = await POST(request('production', csv(input)));
    expect(await response.json()).toMatchObject({ successCount: 0, errorCount: 1 });
    expect(m.findUnique).not.toHaveBeenCalled();
    expect(m.create).not.toHaveBeenCalled();
  });

  it.each([
    'InterpreterID,Interpreter,Date,Minutes\n , ,2026-12-01,10\n',
    'InterpreterID,ID,Date,Minutes\nI-1,I-2,2026-12-01,10\n',
    'Interpreter,Name,Date,Minutes\nSynthetic Interpreter,Other Interpreter,2026-12-01,10\n',
  ])('rejects missing or contradictory identity cells before any interpreter query', async (input) => {
    const response = await POST(request('production', csv(input)));
    expect(await response.json()).toMatchObject({ successCount: 0, errorCount: 1 });
    expect(m.findUnique).not.toHaveBeenCalled();
    expect(m.findMany).not.toHaveBeenCalled();
    expect(m.create).not.toHaveBeenCalled();
  });

  it('accepts consistent legacy aliases without duplicating a production write', async () => {
    const input = 'InterpreterID,ID,Interpreter,Name,Date,Minutes\nI-1,I-1,Synthetic Interpreter,Synthetic Interpreter,2026-12-01,10\n';
    const response = await POST(request('production', csv(input)));
    expect(await response.json()).toMatchObject({ successCount: 1, errorCount: 0 });
    expect(m.findUnique).toHaveBeenCalledOnce();
    expect(m.create).toHaveBeenCalledOnce();
  });

  it('loads only account identity fields and keeps an omitted account null', async () => {
    const response = await POST(request('production', csv(production)));
    expect(await response.json()).toMatchObject({ successCount: 1, errorCount: 0 });
    expect(m.accounts).toHaveBeenCalledWith({ select: { id: true, name: true } });
    expect(m.create).toHaveBeenCalledWith({ data: expect.objectContaining({ accountId: null }) });
  });

  it('resolves a unique supplied account without case or surrounding whitespace sensitivity', async () => {
    m.accounts.mockResolvedValueOnce([{ id: 21, name: 'Synthetic Account' }]);
    const input = 'InterpreterID,Date,Minutes,Account\nI-1,2026-12-01,10, synthetic ACCOUNT \n';
    const response = await POST(request('production', csv(input)));
    expect(await response.json()).toMatchObject({ successCount: 1, errorCount: 0 });
    expect(m.create).toHaveBeenCalledWith({ data: expect.objectContaining({ accountId: 21 }) });
  });

  it('accepts the lower-case account alias', async () => {
    m.accounts.mockResolvedValueOnce([{ id: 21, name: 'Synthetic Account' }]);
    const response = await POST(request('production', csv('InterpreterID,Date,Minutes,account\nI-1,2026-12-01,10,Synthetic Account\n')));
    expect(await response.json()).toMatchObject({ successCount: 1, errorCount: 0 });
    expect(m.create).toHaveBeenCalledWith({ data: expect.objectContaining({ accountId: 21 }) });
  });

  it('keeps a blank optional account null', async () => {
    const response = await POST(request('production', csv('InterpreterID,Date,Minutes,Account,account\nI-1,2026-12-01,10, , \n')));
    expect(await response.json()).toMatchObject({ successCount: 1, errorCount: 0 });
    expect(m.create).toHaveBeenCalledWith({ data: expect.objectContaining({ accountId: null }) });
  });

  it('rejects a supplied unknown account rather than creating an unassigned log', async () => {
    const response = await POST(request('production', csv('InterpreterID,Date,Minutes,Account\nI-1,2026-12-01,10,Unknown Account\n')));
    expect(response.status).toBe(200);
    expectPrivate(response);
    expect(await response.json()).toEqual({ success: true, successCount: 0, errorCount: 1, errors: ['Row 1: Verify values and references'] });
    expect(m.create).not.toHaveBeenCalled();
  });

  it.each(['Synthetic Account', 'synthetic ACCOUNT', ' Synthetic Account '])(
    'rejects duplicate account matches after normalization: %j', async (duplicate) => {
      m.accounts.mockResolvedValueOnce([{ id: 21, name: 'Synthetic Account' }, { id: 22, name: duplicate }]);
      const response = await POST(request('production', csv('InterpreterID,Date,Minutes,Account\nI-1,2026-12-01,10,Synthetic Account\n')));
      expect(await response.json()).toMatchObject({ successCount: 0, errorCount: 1 });
      expect(m.create).not.toHaveBeenCalled();
    },
  );

  it('rejects contradictory account aliases even when both accounts exist', async () => {
    m.accounts.mockResolvedValueOnce([{ id: 21, name: 'Account A' }, { id: 22, name: 'Account B' }]);
    const response = await POST(request('production', csv('InterpreterID,Date,Minutes,Account,account\nI-1,2026-12-01,10,Account A,Account B\n')));
    expect(await response.json()).toMatchObject({ successCount: 0, errorCount: 1 });
    expect(m.create).not.toHaveBeenCalled();
  });

  it('accepts equivalent account aliases and creates only one log', async () => {
    m.accounts.mockResolvedValueOnce([{ id: 21, name: 'Account A' }]);
    const response = await POST(request('production', csv('InterpreterID,Date,Minutes,Account,account\nI-1,2026-12-01,10,Account A, account a \n')));
    expect(await response.json()).toMatchObject({ successCount: 1, errorCount: 0 });
    expect(m.create).toHaveBeenCalledOnce();
    expect(m.create).toHaveBeenCalledWith({ data: expect.objectContaining({ accountId: 21 }) });
  });

  it('keeps valid rows importable while rejecting an ambiguous account in another row', async () => {
    m.accounts.mockResolvedValueOnce([{ id: 21, name: 'Account A' }, { id: 22, name: 'Account A' }, { id: 23, name: 'Account B' }]);
    const input = 'InterpreterID,Date,Minutes,Account\nI-1,2026-12-01,10,Account A\nI-1,2026-12-02,20,Account B\n';
    const response = await POST(request('production', csv(input)));
    expect(await response.json()).toEqual({ success: true, successCount: 1, errorCount: 1, errors: ['Row 1: Verify values and references'] });
    expect(m.create).toHaveBeenCalledOnce();
    expect(m.create).toHaveBeenCalledWith({ data: expect.objectContaining({ accountId: 23, interpretedMinutes: 20 }) });
  });

  it.each(['0.15USD', '0.155', '1e-2', '0x10', '100000000', 'NaN', 'Infinity', '0,15'])(
    'rejects malformed or unrepresentable tariff %j without upsert', async (tariff) => {
      const input = 'ID,Name,Tariff\nI-1,Synthetic Interpreter,"' + tariff + '"\n';
      const response = await POST(request('interpreters', csv(input)));
      expect(await response.json()).toMatchObject({ successCount: 0, errorCount: 1 });
      expect(m.upsert).not.toHaveBeenCalled();
    },
  );

  it.each(['0.01', '.15', '99999999.99'])('accepts a representable positive tariff %j', async (tariff) => {
    const response = await POST(request('interpreters', csv('ID,Name,Tariff\nI-1,Synthetic Interpreter,' + tariff + '\n')));
    expect(await response.json()).toMatchObject({ successCount: 1, errorCount: 0 });
    expect(m.upsert).toHaveBeenCalledWith(expect.objectContaining({
      update: { name: 'Synthetic Interpreter', tariffPerMinute: Number(tariff) },
    }));
  });

  it('accepts numerically equivalent tariff aliases', async () => {
    const response = await POST(request('interpreters', csv('ID,Name,Tariff,tariffPerMinute\nI-1,Synthetic Interpreter,0.2,0.20\n')));
    expect(await response.json()).toMatchObject({ successCount: 1, errorCount: 0 });
    expect(m.upsert).toHaveBeenCalledOnce();
  });

  it.each(['0.25', '0.20USD'])('rejects a conflicting or invalid tariff alias %j', async (alias) => {
    const response = await POST(request('interpreters', csv('ID,Name,Tariff,tariffPerMinute\nI-1,Synthetic Interpreter,0.2,' + alias + '\n')));
    expect(await response.json()).toMatchObject({ successCount: 0, errorCount: 1 });
    expect(m.upsert).not.toHaveBeenCalled();
  });

  it.each([
    ['Minutes', '12abc'], ['Minutes', '1.5'], ['Minutes', '-1'],
    ['Minutes', '1e3'], ['Minutes', '2147483648'], ['Minutes', '1,000'],
    ['Calls', '2calls'], ['Calls', '2.5'], ['Calls', '0x10'],
    ['Calls', '2147483648'], ['Adherence', '90oops'], ['Adherence', '90%%'],
    ['Adherence', '101%'], ['Adherence', '99.999'], ['Adherence', '-1'],
    ['Adherence', 'NaN'],
  ])('rejects malformed or out-of-range %s cell %j before production write', async (field, value) => {
    const input = 'InterpreterID,Date,' + field + '\nI-1,2026-12-01,"' + value + '"\n';
    const response = await POST(request('production', csv(input)));
    expectPrivate(response);
    expect(await response.json()).toMatchObject({ successCount: 0, errorCount: 1 });
    expect(m.create).not.toHaveBeenCalled();
  });

  it('preserves zero quantities and null adherence for omitted or blank cells', async () => {
    const input = 'InterpreterID,Date,Minutes,Calls,Adherence\nI-1,2026-12-01, , , \n';
    const response = await POST(request('production', csv(input)));
    expect(await response.json()).toMatchObject({ successCount: 1, errorCount: 0 });
    expect(m.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      interpretedMinutes: 0, callsAttended: 0, adherence: null,
    }) });
  });

  it('accepts complete quantities, percentage and numerically equivalent aliases', async () => {
    const input = 'InterpreterID,Date,Minutes,interpretedMinutes,Calls,callsAttended,Adherence,adherence\nI-1,2026-12-01,0012,12,0,00, 98.50% ,98.5\n';
    const response = await POST(request('production', csv(input)));
    expect(await response.json()).toMatchObject({ successCount: 1, errorCount: 0 });
    expect(m.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      interpretedMinutes: 12, callsAttended: 0, adherence: 98.5,
    }) });
  });

  it.each([
    ['Minutes,interpretedMinutes', '12,13'],
    ['Calls,callsAttended', '0,1'],
    ['Adherence,adherence', '98%,99'],
    ['Minutes,interpretedMinutes', '12,12abc'],
  ])('rejects contradictory or invalid production aliases %s', async (headers, values) => {
    const input = 'InterpreterID,Date,' + headers + '\nI-1,2026-12-01,' + values + '\n';
    const response = await POST(request('production', csv(input)));
    expect(await response.json()).toMatchObject({ successCount: 0, errorCount: 1 });
    expect(m.create).not.toHaveBeenCalled();
  });

  it.each([
    '2024-02-29', '2000-02-29', '2026-12-31', '2027-01-01',
  ])('stores the exact valid calendar day %s at UTC midnight', async (date) => {
    const response = await POST(request('production', csv('InterpreterID,Date,Minutes\nI-1,' + date + ',10\n')));
    expect(await response.json()).toMatchObject({ successCount: 1, errorCount: 0 });
    expect(m.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      date: new Date(date + 'T00:00:00.000Z'),
    }) });
  });

  it.each([
    '', ' ', '2026-02-29', '1900-02-29', '2026-02-30', '2026-04-31',
    '2026-13-01', '2026-00-10', '2026-12-00', '2026-12-32',
    '2026-2-03', '01/02/2026', '2026/02/01', '2026-02-01T23:00:00-04:00',
    '2026-02-01T00:00:00Z', '46000', '0000-01-01', '2026-01-01junk',
  ])('rejects invalid or ambiguous date %j before interpreter lookup or write', async (date) => {
    const response = await POST(request('production', csv('InterpreterID,Date,Minutes\nI-1,' + date + ',10\n')));
    expectPrivate(response);
    expect(await response.json()).toMatchObject({ successCount: 0, errorCount: 1 });
    expect(m.findUnique).not.toHaveBeenCalled();
    expect(m.findMany).not.toHaveBeenCalled();
    expect(m.create).not.toHaveBeenCalled();
  });

  it('rejects a row without a date column', async () => {
    const response = await POST(request('production', csv('InterpreterID,Minutes\nI-1,10\n')));
    expect(await response.json()).toMatchObject({ successCount: 0, errorCount: 1 });
    expect(m.create).not.toHaveBeenCalled();
  });

  it.each([
    ['Date,date', '2026-12-01,2026-12-02'],
    ['Date,date', '2026-12-01,invalid'],
  ])('rejects contradictory date aliases %s %s', async (headers, values) => {
    const response = await POST(request('production', csv('InterpreterID,' + headers + ',Minutes\nI-1,' + values + ',10\n')));
    expect(await response.json()).toMatchObject({ successCount: 0, errorCount: 1 });
    expect(m.findUnique).not.toHaveBeenCalled();
    expect(m.create).not.toHaveBeenCalled();
  });

  it.each([
    ['date', '2026-12-01'],
    ['Date,date', ' ,2026-12-01'],
    ['Date,date', ' 2026-12-01 ,2026-12-01'],
  ])('accepts an unambiguous date alias %s %s', async (headers, values) => {
    const response = await POST(request('production', csv('InterpreterID,' + headers + ',Minutes\nI-1,' + values + ',10\n')));
    expect(await response.json()).toMatchObject({ successCount: 1, errorCount: 0 });
    expect(m.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      date: new Date('2026-12-01T00:00:00.000Z'),
    }) });
  });

  it('keeps valid rows importable without rolling invalid dates into the next month', async () => {
    const input = 'InterpreterID,Date,Minutes\nI-1,2026-02-30,10\nI-1,2026-03-01,20\n';
    const response = await POST(request('production', csv(input)));
    expect(await response.json()).toEqual({ success: true, successCount: 1, errorCount: 1, errors: ['Row 1: Verify values and references'] });
    expect(m.create).toHaveBeenCalledOnce();
    expect(m.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      date: new Date('2026-03-01T00:00:00.000Z'), interpretedMinutes: 20,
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
