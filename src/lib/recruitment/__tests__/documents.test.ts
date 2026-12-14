import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/prisma', () => ({
  default: { recruitmentApplication: { findUnique: vi.fn(), findFirst: vi.fn() }, recruitmentDocument: { findFirst: vi.fn() } },
}));

vi.mock('@/lib/supabase/admin', () => ({
  supabaseAdmin: { storage: { getBucket: vi.fn(), createBucket: vi.fn(), from: vi.fn() } },
}));

import {
  buildDocumentStoragePath,
  findOwnedApplicationId,
  hasApprovedIdentityDocument,
  isUploadableDocumentType,
  validateDocumentFile,
} from '../documents';
import prisma from '@/lib/prisma';

const pdf = new Uint8Array([...new TextEncoder().encode('%PDF-1.7'), 0x0a]);
const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

describe('recruitment document validation', () => {
  it('accepts only CV and identity upload types', () => {
    expect(isUploadableDocumentType('CV')).toBe(true);
    expect(isUploadableDocumentType('IDENTITY')).toBe(true);
    expect(isUploadableDocumentType('CONTRACT')).toBe(false);
  });

  it('validates the real file signature, not only the declared MIME', () => {
    expect(validateDocumentFile('CV', { name: 'cv.pdf', type: 'application/pdf', size: pdf.length, bytes: pdf }))
      .toMatchObject({ valid: true, extension: '.pdf' });
    expect(validateDocumentFile('IDENTITY', { name: 'id.jpg', type: 'image/jpeg', size: jpeg.length, bytes: jpeg }))
      .toMatchObject({ valid: true, extension: '.jpg' });
    expect(validateDocumentFile('IDENTITY', { name: 'id.png', type: 'image/png', size: png.length, bytes: png }))
      .toMatchObject({ valid: true, extension: '.png' });
    expect(validateDocumentFile('IDENTITY', { name: 'fake.pdf', type: 'image/png', size: png.length, bytes: pdf }).valid)
      .toBe(false);
    expect(validateDocumentFile('IDENTITY', { name: 'script.pdf', type: 'application/pdf', size: 32, bytes: new TextEncoder().encode('<script>') }).valid)
      .toBe(false);
  });

  it('rejects empty and oversized files', () => {
    expect(validateDocumentFile('CV', { name: 'cv.pdf', type: 'application/pdf', size: 0, bytes: pdf }).valid).toBe(false);
    expect(validateDocumentFile('CV', { name: 'cv.pdf', type: 'application/pdf', size: 11 * 1024 * 1024, bytes: pdf }).valid).toBe(false);
  });

  it('does not trust client-controlled filenames in storage paths', () => {
    const path = buildDocumentStoragePath('app-1', 'IDENTITY', '..\\..\\private/id-card.png', '.png');
    expect(path).toMatch(/^app-1\/identity\/[0-9a-f-]+\.png$/);
    expect(path).not.toContain('id-card');
    expect(buildDocumentStoragePath('app-1', 'CV', 'synthetic-name-12345678901.pdf', '.pdf')).not.toMatch(/synthetic-name|12345678901/);
    expect(path).not.toContain('..');
    expect(path).not.toContain('\\');
  });
});

describe('recruitment document ownership', () => {
  it('uses the authoritative candidate link and never an email lookup', async () => {
    (prisma.recruitmentApplication.findUnique as any).mockResolvedValueOnce({ id: 'app-1' });
    const id = await findOwnedApplicationId({ role: 'candidate', candidateId: 7, interpreterId: null });
    expect(id).toBe('app-1');
    expect(prisma.recruitmentApplication.findUnique).toHaveBeenCalledWith({ where: { candidateId: 7 }, select: { id: true } });
    expect(prisma.recruitmentApplication.findFirst).not.toHaveBeenCalled();
  });

  it('denies ownership when no authoritative identity link exists', async () => {
    const id = await findOwnedApplicationId({ role: 'candidate', candidateId: null, interpreterId: null });
    expect(id).toBeNull();
  });

  it('requires an approved identity document', async () => {
    (prisma.recruitmentDocument.findFirst as any).mockResolvedValueOnce(null);
    expect(await hasApprovedIdentityDocument('app-1')).toBe(false);
    expect(prisma.recruitmentDocument.findFirst).toHaveBeenCalledWith({
      where: { applicationId: 'app-1', type: 'IDENTITY', status: 'APPROVED' },
      select: { id: true },
    });
  });
});
