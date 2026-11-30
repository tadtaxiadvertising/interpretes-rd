'use client';

import { ChevronLeft, ChevronRight } from 'lucide-react';

interface QueueSortControlsProps {
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
}

/**
 * Interactive controls must live in a Client Component: inline handlers in a
 * Server Component are serialized as Server Actions and fail the RSC render.
 */
export default function QueueSortControls({ sortBy, sortOrder }: QueueSortControlsProps) {
  const navigateWith = (key: string, value: string) => {
    const url = new URL(window.location.href);
    url.searchParams.set(key, value);
    window.location.href = url.toString();
  };

  return (
    <div className="flex gap-2">
      <select
        name="sortBy"
        defaultValue={sortBy || 'submittedAt'}
        className="bg-white/5 border border-white/10 rounded-xl py-2 px-4 text-white focus:outline-none focus:border-blue-500/50 transition-colors text-sm"
        onChange={(event) => navigateWith('sortBy', event.target.value)}
      >
        <option value="submittedAt">Fecha de envío</option>
        <option value="createdAt">Fecha de creación</option>
        <option value="reviewStartedAt">Inicio de la revisión</option>
      </select>
      <button
        type="button"
        onClick={() => navigateWith('sortOrder', sortOrder === 'asc' ? 'desc' : 'asc')}
        className="p-2 bg-white/5 hover:bg-white/10 rounded-xl text-gray-400 hover:text-white transition-colors"
        title="Cambiar orden"
      >
        {sortOrder === 'asc' ? <ChevronLeft size={18} /> : <ChevronRight size={18} />}
      </button>
    </div>
  );
}
