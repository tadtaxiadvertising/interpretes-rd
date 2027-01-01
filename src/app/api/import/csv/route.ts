import type { NextRequest } from 'next/server';
import { privateAdminJson, privateAdminResponse } from '@/lib/security/private-admin-response';
import { safeServerErrorCategory } from '@/lib/security/safe-server-error';
import prisma from '@/lib/prisma';
import { guardApiAuth } from '@/lib/api-auth';
import {
  MultipartBodyTooLargeError,
  MultipartBodyIdleTimeoutError,
  readBoundedMultipartFormData,
} from '@/lib/roleplay-studio/bounded-multipart';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// Align the file/row budget with the existing bounded production CSV chunks.
const MAX_CSV_BYTES = 2 * 1024 * 1024;
const MAX_CSV_ROWS = 500;
const MAX_MULTIPART_BYTES = MAX_CSV_BYTES + 64 * 1024;
const MULTIPART_IDLE_TIMEOUT_MS = 15_000;

const db = prisma;
import { 
  InterpreterSchema, 
  ProductionLogSchema
} from '@/lib/validators';
import csv from 'csv-parser';
import { Readable } from 'stream';

// Aliases describe the same identity. Reject conflicting nonblank values
// instead of silently preferring the first CSV column.
function identityCell(primary: string | undefined, alias: string | undefined): string | undefined {
  const first = primary?.trim();
  const second = alias?.trim();
  if (first && second && first !== second) throw new Error('Conflicting interpreter references');
  return first || second || undefined;
}

// Validate the entire numeric cell before converting it. Optional blank
// cells retain the existing create/update semantics; supplied invalid cells
// are row errors, not defaults. Compare both aliases after numeric parsing.
function numericCell(
  primary: string | undefined,
  alias: string | undefined,
  parse: (value: string) => number,
): number | undefined {
  const first = primary?.trim();
  const second = alias?.trim();
  const a = first ? parse(first) : undefined;
  const b = second ? parse(second) : undefined;
  if (a !== undefined && b !== undefined && a !== b) {
    throw new Error('Conflicting numeric values');
  }
  return a ?? b;
}

function parseCount(value: string): number {
  if (!/^\d+$/.test(value)) throw new Error('Invalid count');
  const number = Number(value);
  // PostgreSQL Int, not a floating-point or partially parsed quantity.
  if (!Number.isSafeInteger(number) || number > 2147483647) throw new Error('Count out of range');
  return number;
}

function parseTariff(value: string): number {
  if (!/^(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/.test(value)) throw new Error('Invalid tariff');
  const number = Number(value);
  // Match Decimal(10, 2); reject rounding or overflow rather than silently
  // changing the submitted financial amount.
  if (!Number.isFinite(number) || number <= 0 || number > 99999999.99) throw new Error('Tariff out of range');
  return number;
}

function parseAdherence(value: string): number {
  const raw = value.endsWith('%') ? value.slice(0, -1).trim() : value;
  if (!/^(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/.test(raw)) throw new Error('Invalid adherence');
  const number = Number(raw);
  if (!Number.isFinite(number) || number > 100) throw new Error('Adherence out of range');
  return number;
}

// ProductionLog.date is a calendar DATE, not an instant in the user's
// timezone. Require an unambiguous ISO day and reject JS date normalization.
function productionDate(primary: string | undefined, alias: string | undefined): Date {
  const first = primary?.trim();
  const second = alias?.trim();
  if (first && second && first !== second) throw new Error('Conflicting production dates');
  const value = first || second;
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000-')) {
    throw new Error('Invalid production calendar date');
  }
  const date = new Date(value + 'T00:00:00.000Z');
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new Error('Invalid production calendar date');
  }
  return date;
}

export async function POST(req: NextRequest) {
  try {
    const denied = await guardApiAuth(req, 'admin');
    if (denied) return privateAdminResponse(denied);

    let formData: FormData;
    try {
      // Limit actual bytes, not just the caller-controlled Content-Length.
      formData = await readBoundedMultipartFormData(req, MAX_MULTIPART_BYTES, MULTIPART_IDLE_TIMEOUT_MS);
    } catch (error) {
      if (error instanceof MultipartBodyTooLargeError) {
        return privateAdminJson({ error: 'Import request too large' }, { status: 413 });
      }
      if (error instanceof MultipartBodyIdleTimeoutError) {
        return privateAdminJson({ error: 'Import upload timed out' }, { status: 408 });
      }
      return privateAdminJson({ error: 'Invalid import request' }, { status: 400 });
    }
    const file = formData.get('file');
    const type = formData.get('type');

    // Only the two implemented import contracts may reach the parser or DB.
    if (type !== 'interpreters' && type !== 'production') {
      return privateAdminJson({ error: 'Unsupported import type' }, { status: 400 });
    }
    
    if (!file || typeof file === 'string' || file.size === 0) {
      return privateAdminJson({ error: 'No valid file uploaded' }, { status: 400 });
    }

    if (file.size > MAX_CSV_BYTES) {
      return privateAdminJson({ error: 'CSV file too large' }, { status: 413 });
    }

    const bytes = await file.arrayBuffer();
    const stream = Readable.from([Buffer.from(bytes)]);
    const parser = stream.pipe(csv({ maxRowBytes: MAX_CSV_BYTES }));
    const results: Record<string, string>[] = [];

    // Complete bounded parsing before any DB operation. An oversized file
    // must never import its first 500 rows and then report a rejection.
    try {
      for await (const row of parser) {
        if (results.length >= MAX_CSV_ROWS) {
          return privateAdminJson({ error: 'CSV row limit exceeded' }, { status: 413 });
        }
        results.push(row as Record<string, string>);
      }
    } catch {
      return privateAdminJson({ error: 'Invalid CSV file' }, { status: 400 });
    } finally {
      parser.destroy();
      stream.destroy();
    }

    let successCount = 0;
    let errorCount = 0;
    const errors: string[] = [];

    if (type === 'interpreters') {
      for (const [rowIndex, row] of results.entries()) {
        try {
          // Creation defaults must never overwrite an existing interpreter.
          // Blank optional CSV cells mean "not supplied", not "reset".
          const status = row.Status?.trim() || row.status?.trim();
          const campaign = row.Campaign?.trim() || row.campaign?.trim();
          const tariff = numericCell(row.Tariff, row.tariffPerMinute, parseTariff);
          const validated = InterpreterSchema.parse({
            externalId: row.ID || row.externalId,
            name: row.Name || row.name,
            status: status || 'Activo',
            campaign,
            tariffPerMinute: tariff ?? 0.15,
          });

          // Keep a single upsert; select only explicitly supported update
          // fields instead of spreading creation defaults into an update.
          await db.interpreter.upsert({
            where: { externalId: validated.externalId },
            update: {
              name: validated.name,
              ...(status ? { status: validated.status } : {}),
              ...(campaign ? { campaign: validated.campaign } : {}),
              ...(tariff !== undefined ? { tariffPerMinute: validated.tariffPerMinute } : {}),
            },
            create: validated,
          });
          successCount++;
        } catch {
          errorCount++;
          // Keep row numbers useful without returning Prisma diagnostics or input values.
          if (errors.length < 10) errors.push(`Row ${rowIndex + 1}: Verify values and references`);
        }
      }
    } else if (type === 'production') {
      // Account names are unique only within a client, not globally.
      // Keep an ambiguity sentinel instead of silently overwriting a match.
      const accounts = await db.account.findMany({ select: { id: true, name: true } });
      const accountMap = new Map<string, number | null>();
      for (const account of accounts) {
        const key = account.name.trim().toLowerCase();
        accountMap.set(key, accountMap.has(key) ? null : account.id);
      }

      for (const [rowIndex, row] of results.entries()) {
        try {
          const date = productionDate(row.Date, row.date);
          const externalId = identityCell(row.InterpreterID, row.ID);
          const name = identityCell(row.Interpreter, row.Name);
          if (!externalId && !name) throw new Error('Missing interpreter reference');

          // An explicit external ID is authoritative. An unknown ID must
          // never fall back to a name; a supplied name must agree with it.
          let interpreter: { id: number; name: string } | null;
          if (externalId) {
            interpreter = await db.interpreter.findUnique({
              where: { externalId },
              select: { id: true, name: true },
            });
            if (!interpreter || (name && interpreter.name.trim() !== name)) {
              throw new Error('Interpreter reference does not match');
            }
          } else {
            // Names are not unique. Read at most two matches and reject
            // ambiguity rather than attributing financial data arbitrarily.
            const matches = await db.interpreter.findMany({
              where: { name },
              select: { id: true, name: true },
              take: 2,
            });
            if (matches.length !== 1) throw new Error('Interpreter name is not unique');
            interpreter = matches[0];
          }

          // Preserve optional accounts, but never drop or guess a supplied
          // reference. Both aliases use the same case-insensitive matching.
          const accountPrimary = row.Account?.trim().toLowerCase();
          const accountAlias = row.account?.trim().toLowerCase();
          if (accountPrimary && accountAlias && accountPrimary !== accountAlias) {
            throw new Error('Conflicting account references');
          }
          const accountName = accountPrimary || accountAlias;
          const accountId = accountName ? accountMap.get(accountName) : null;
          if (accountName && accountId == null) {
            throw new Error('Account reference is unknown or ambiguous');
          }

          const validated = ProductionLogSchema.parse({
            interpreterId: interpreter.id,
            date,
            interpretedMinutes: numericCell(row.Minutes, row.interpretedMinutes, parseCount) ?? 0,
            callsAttended: numericCell(row.Calls, row.callsAttended, parseCount) ?? 0,
            adherence: numericCell(row.Adherence, row.adherence, parseAdherence) ?? null,
            campaign: row.Campaign || row.campaign,
            accountId: accountId
          });

          await db.productionLog.create({ data: validated });
          successCount++;
        } catch {
          errorCount++;
          // Keep row numbers useful without returning Prisma diagnostics or input values.
          if (errors.length < 10) errors.push(`Row ${rowIndex + 1}: Verify values and references`);
        }
      }
    }

    return privateAdminJson({ 
      success: true, 
      successCount, 
      errorCount, 
      errors: errors.slice(0, 10) 
    });

  } catch (error: unknown) {
    console.error('Import error:', safeServerErrorCategory(error));
    return privateAdminJson({ error: 'Internal Server Error' }, { status: 500 });
  }
}
