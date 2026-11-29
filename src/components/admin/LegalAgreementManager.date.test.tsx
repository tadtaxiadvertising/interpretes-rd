import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/app/actions/legal-agreements', () => ({
  getLegalAgreementAdminData: vi.fn(),
  saveLegalAgreementDraft: vi.fn(),
  approveLegalAgreementDraft: vi.fn(),
  publishLegalAgreementDraft: vi.fn(),
}));

import LegalAgreementManager, { formatAgreementDate } from './LegalAgreementManager';

const ISO_DATE = '2026-11-28T16:30:00.000Z';
const originalTZ = process.env.TZ;

afterEach(() => {
  if (originalTZ === undefined) delete process.env.TZ;
  else process.env.TZ = originalTZ;
});

describe('legal agreement date rendering', () => {
  it('formats dates deterministically regardless of the host timezone', () => {
    const inDefaultZone = formatAgreementDate(ISO_DATE);
    process.env.TZ = 'Asia/Tokyo';
    const inOtherZone = formatAgreementDate(ISO_DATE);

    expect(inDefaultZone).toBe(inOtherZone);
    expect(inDefaultZone).not.toBe('—');
    expect(inDefaultZone).toMatch(/\d/);
  });

  it('uses a stable fallback for missing or invalid dates', () => {
    expect(formatAgreementDate(null)).toBe('—');
    expect(formatAgreementDate(undefined)).toBe('—');
    expect(formatAgreementDate('not-a-date')).toBe('—');
  });

  it('renders identical server markup for published and reviewed dates in any timezone', () => {
    const initialData = {
      published: {
        id: 'published-1', version: '2026-11-01', title: 'Contrato', content: 'texto',
        contentHash: 'abc123', publishedAt: new Date(ISO_DATE),
      },
      drafts: [{
        id: 'draft-1', version: '2026-11-02', title: 'Borrador', content: 'texto',
        legalReviewedAt: new Date(ISO_DATE), legalReviewedBy: 'Asesoría jurídica',
      }],
      acceptances: 3,
    };

    const defaultMarkup = renderToStaticMarkup(
      <LegalAgreementManager initialData={initialData} />,
    );
    process.env.TZ = 'Asia/Tokyo';
    const otherZoneMarkup = renderToStaticMarkup(
      <LegalAgreementManager initialData={initialData} />,
    );

    expect(otherZoneMarkup).toBe(defaultMarkup);
    expect(defaultMarkup).toContain('Publicada:');
    expect(defaultMarkup).toContain('Revisión registrada por Asesoría jurídica');
  });
});
