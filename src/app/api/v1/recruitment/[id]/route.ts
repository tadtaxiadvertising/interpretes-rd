import { NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { RecruitmentCandidatePatchSchema } from '@/lib/api-schemas';
import { apiError, numericIdParamSchema, parseJsonBody } from '@/lib/api-responses';
import { guardApiAuth } from '@/lib/api-auth';
import { corsHeaders } from '@/lib/cors';
import { safeServerErrorCategory } from '@/lib/security/safe-server-error';
import { normalizeEmail } from '@/lib/admin-identity';
import { deleteCandidateWithoutRoleplayHistory } from '@/lib/recruitment/delete-candidate-without-roleplay-history';

const METHODS = 'GET, PATCH, DELETE, OPTIONS';

function privateCandidateResponse(response: NextResponse): NextResponse {
  response.headers.set('Cache-Control', 'private, no-store');
  const vary = (response.headers.get('Vary') || '').split(',').map(v => v.trim()).filter(Boolean);
  for (const required of ['Authorization', 'Cookie', 'Origin']) {
    if (!vary.some(v => v.toLowerCase() === required.toLowerCase())) vary.push(required);
  }
  response.headers.set('Vary', vary.join(', '));
  return response;
}

function privateCandidateJson(body: unknown, init?: ResponseInit): NextResponse {
  return privateCandidateResponse(NextResponse.json(body, init));
}

export async function OPTIONS(request: Request) {
  return NextResponse.json({}, { headers: corsHeaders(request, METHODS) });
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const denied = await guardApiAuth(request, 'admin');
    if (denied) return privateCandidateResponse(denied);

    const { id } = numericIdParamSchema.parse(await params);

    const candidate = await prisma.recruitmentCandidate.findUnique({
      where: { id },
    });

    if (!candidate) {
      return privateCandidateJson({ success: false, error: 'Candidate not found' }, { status: 404 });
    }

    return privateCandidateJson(candidate, { headers: corsHeaders(request, METHODS) });
  } catch (error) {
    console.error('Error fetching candidate:', safeServerErrorCategory(error));
    return privateCandidateResponse(apiError({ error, fallback: 'Unable to fetch candidate', exposeMessage: false }));
  }
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const denied = await guardApiAuth(request, 'admin');
    if (denied) return privateCandidateResponse(denied);

    const { id } = numericIdParamSchema.parse(await params);

    const { email, ...data } = await parseJsonBody(request, RecruitmentCandidatePatchSchema);
    let expectedEmail: string | undefined;
    if (email !== undefined) {
      const existing = await prisma.recruitmentCandidate.findUnique({ where: { id } });
      if (!existing) return privateCandidateJson({ success: false, error: 'Candidate not found' }, { status: 404 });
      if (normalizeEmail(email) !== normalizeEmail(existing.email)) {
        return privateCandidateJson(
          { success: false, error: 'El correo de identidad requiere un procedimiento de verificación independiente.' },
          { status: 409, headers: corsHeaders(request, METHODS) },
        );
      }
      // Accept the unchanged email for older clients, but never write it.
      if (Object.keys(data).length === 0) return privateCandidateJson(existing, { headers: corsHeaders(request, METHODS) });
      expectedEmail = existing.email;
    }

    const updatedCandidate = await prisma.recruitmentCandidate.update({
      where: { id, ...(expectedEmail !== undefined ? { email: expectedEmail } : {}) },
      data,
    });

    return privateCandidateJson(updatedCandidate, { headers: corsHeaders(request, METHODS) });
  } catch (error) {
    console.error('Error updating candidate:', safeServerErrorCategory(error));
    const isPrismaError = error && typeof error === 'object' && 'code' in error;
    if (isPrismaError && error.code === 'P2025') {
      return privateCandidateJson({ success: false, error: 'Candidate not found' }, { status: 404 });
    }
    return privateCandidateResponse(apiError({ error, fallback: 'Unable to update candidate', exposeMessage: false }));
  }
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const denied = await guardApiAuth(request, 'admin');
    if (denied) return privateCandidateResponse(denied);

    const { id } = numericIdParamSchema.parse(await params);

    const result=await deleteCandidateWithoutRoleplayHistory(prisma,id);
    if(result.outcome==='invalid') return privateCandidateJson({success:false,error:'Invalid candidate id'},{status:400});
    if(result.outcome==='missing') return privateCandidateJson({success:false,error:'Candidate not found'},{status:404});
    if(result.outcome==='protected') return privateCandidateJson({success:false,error:'Candidate has roleplay history and cannot be deleted'},{status:409});
    if(result.outcome!=='deleted') return privateCandidateJson({success:false,error:'Candidate changed during deletion; reload and retry'},{status:409});

    return privateCandidateJson({ success: true, message: 'Candidate deleted successfully' }, {
      headers: corsHeaders(request, METHODS),
    });
  } catch (error) {
    console.error('Error deleting candidate:', safeServerErrorCategory(error));
    const isPrismaError = error && typeof error === 'object' && 'code' in error;
    if (isPrismaError && error.code === 'P2025') {
      return privateCandidateJson({ success: false, error: 'Candidate not found' }, { status: 404 });
    }
    return privateCandidateResponse(apiError({ error, fallback: 'Unable to delete candidate', exposeMessage: false }));
  }
}
