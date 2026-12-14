import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ listMine: vi.fn(), listAdmin: vi.fn(), upload: vi.fn(), review: vi.fn(), refresh: vi.fn() }));
vi.mock('@/app/actions/recruitment-documents', () => ({
  listMyRecruitmentDocumentsAction: m.listMine,
  listCandidateDocumentsAction: m.listAdmin,
  uploadRecruitmentDocumentAction: m.upload,
  reviewRecruitmentDocumentAction: m.review,
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: m.refresh }) }));
import { DocumentUploadPanel } from './DocumentUploadPanel';
import { CandidateDocumentReview } from './CandidateDocumentReview';

beforeEach(() => vi.resetAllMocks());
afterEach(cleanup);

describe('private document state', () => {
  it('blocks replacement while the current CV status is unknown and allows retry', async () => {
    m.listMine.mockRejectedValueOnce(new Error('Synthetic unavailable')).mockResolvedValueOnce({ success: true, data: { documents: [], identityApproved: false } });
    render(<DocumentUploadPanel type="CV" title="Currículum" description="Documento privado" />);
    await screen.findByRole('alert');
    expect(m.listMine).toHaveBeenCalledWith('CV');
    expect((screen.getByRole('button', { name: 'Subir archivo' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar consulta' }));
    await waitFor(() => expect((screen.getByRole('button', { name: 'Subir archivo' }) as HTMLButtonElement).disabled).toBe(false));
    expect(m.upload).not.toHaveBeenCalled();
  });

  it('does not expose previous candidate documents while the next dossier loads or fails', async () => {
    m.listAdmin.mockResolvedValueOnce({ success: true, data: { documents: [{
      id: 'synthetic-doc', type: 'CV', status: 'UPLOADED', size: 100, createdAt: '2026-01-01T00:00:00Z', downloadUrl: 'https://signed.example/old',
    }] } }).mockRejectedValueOnce(new Error('Synthetic unavailable'));
    const { rerender } = render(<CandidateDocumentReview candidateId={7} />);
    expect(await screen.findByRole('link', { name: 'Abrir documento' })).toBeTruthy();
    rerender(<CandidateDocumentReview candidateId={8} />);
    expect(screen.queryByRole('link', { name: 'Abrir documento' })).toBeNull();
    await screen.findByRole('alert');
    expect(screen.queryByRole('link', { name: 'Abrir documento' })).toBeNull();
    expect(screen.queryByText('Todavía no hay documentos cargados.')).toBeNull();
    expect(m.listAdmin).toHaveBeenLastCalledWith(8);
  });
});
