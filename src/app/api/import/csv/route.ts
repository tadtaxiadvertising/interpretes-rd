import type { NextRequest } from 'next/server';
import { privateAdminJson, privateAdminResponse } from '@/lib/security/private-admin-response';
import { safeServerErrorCategory } from '@/lib/security/safe-server-error';
import prisma from '@/lib/prisma';
import { guardApiAuth } from '@/lib/api-auth';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const db = prisma;
import { 
  InterpreterSchema, 
  ProductionLogSchema, 
  parsePercentage
} from '@/lib/validators';
import csv from 'csv-parser';
import { Readable } from 'stream';

export async function POST(req: NextRequest) {
  try {
    const denied = await guardApiAuth(req, 'admin');
    if (denied) return privateAdminResponse(denied);

    const formData = await req.formData();
    const file = formData.get('file');
    const type = formData.get('type');

    // Only the two implemented import contracts may reach the parser or DB.
    if (type !== 'interpreters' && type !== 'production') {
      return privateAdminJson({ error: 'Unsupported import type' }, { status: 400 });
    }
    
    if (!file || typeof file === 'string' || file.size === 0) {
      return privateAdminJson({ error: 'No valid file uploaded' }, { status: 400 });
    }

    const bytes = await file.arrayBuffer();
    const buffer = Buffer.from(bytes);
    const stream = Readable.from(buffer);
    
    const results: Record<string, string>[] = [];
    
    await new Promise((resolve, reject) => {
      stream
        .pipe(csv())
        .on('data', (data) => results.push(data))
        .on('end', resolve)
        .on('error', reject);
    });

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
          const tariff = row.Tariff?.trim() || row.tariffPerMinute?.trim();
          const validated = InterpreterSchema.parse({
            externalId: row.ID || row.externalId,
            name: row.Name || row.name,
            status: status || 'Activo',
            campaign,
            tariffPerMinute: parseFloat(tariff || '0.15'),
          });

          // Keep a single upsert; select only explicitly supported update
          // fields instead of spreading creation defaults into an update.
          await db.interpreter.upsert({
            where: { externalId: validated.externalId },
            update: {
              name: validated.name,
              ...(status ? { status: validated.status } : {}),
              ...(campaign ? { campaign: validated.campaign } : {}),
              ...(tariff ? { tariffPerMinute: validated.tariffPerMinute } : {}),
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
      // Pre-fetch accounts for mapping
      const accounts = await db.account.findMany();
      const accountMap = new Map(accounts.map((a: { name: string; id: number }) => [a.name.toLowerCase(), a.id]));

      for (const [rowIndex, row] of results.entries()) {
        try {
          // Find interpreter by externalId or Name
          const interpreter = await db.interpreter.findFirst({
            where: { 
              OR: [
                { externalId: row.InterpreterID || row.ID },
                { name: row.Interpreter || row.Name }
              ]
            }
          });

          if (!interpreter) throw new Error(`Interpreter not found: ${row.InterpreterID || row.Interpreter}`);

          // Try to match account
          const accountName = row.Account || row.account;
          const accountId = accountName ? accountMap.get(accountName.toLowerCase()) : null;

          const validated = ProductionLogSchema.parse({
            interpreterId: interpreter.id,
            date: new Date(row.Date || row.date),
            interpretedMinutes: parseInt(row.Minutes || row.interpretedMinutes || '0'),
            callsAttended: parseInt(row.Calls || row.callsAttended || '0'),
            adherence: parsePercentage(row.Adherence || row.adherence),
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
