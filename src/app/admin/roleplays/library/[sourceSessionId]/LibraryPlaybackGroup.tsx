'use client';

import { useEffect, useRef, type ReactNode } from 'react';

/** Coordinate native controls within this review only. Never autoplay or
 * rewind another scenario, and leave unrelated media outside the group alone. */
export default function LibraryPlaybackGroup({ children }: { children: ReactNode }) {
  const group = useRef<HTMLElement>(null);
  useEffect(() => {
    const section = group.current;
    if (!section) return;
    return () => {
      for (const audio of section.querySelectorAll('audio')) {
        if (!audio.paused) audio.pause();
      }
    };
  }, []);
  return (
    <section ref={group} aria-label="Escenarios de la plantilla" className="space-y-4"
      onPlayCapture={event => {
        const current = event.target;
        if (!(current instanceof HTMLAudioElement)) return;
        for (const audio of event.currentTarget.querySelectorAll('audio')) {
          if (audio !== current && !audio.paused) audio.pause();
        }
      }}>
      <p className="text-sm text-[var(--text-secondary)]">Al reproducir otro escenario se pausa el anterior. Puedes continuar desde donde lo dejaste.</p>
      {children}
    </section>
  );
}
