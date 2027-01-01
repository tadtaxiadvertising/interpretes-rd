import { privateAdminJson, privateAdminResponse } from '@/lib/security/private-admin-response';
import { safeServerErrorCategory } from '@/lib/security/safe-server-error';
import prisma from '@/lib/prisma';
import { guardApiAuth } from '@/lib/api-auth';

export async function GET(request: Request) {
  try {
    const denied = await guardApiAuth(request, 'admin');
    if (denied) return privateAdminResponse(denied);

    const interpreters = await prisma.interpreter.findMany({
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    });
    return privateAdminJson(interpreters);
  } catch (error) {
    console.error('Error fetching interpreters for select:', safeServerErrorCategory(error));
    return privateAdminJson([], { status: 500 });
  }
}
