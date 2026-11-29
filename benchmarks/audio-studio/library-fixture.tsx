import { createRoot } from 'react-dom/client';
import '@/app/globals.css';
import LibraryPlaybackGroup, { LibraryScenarioReviewCheck, LibraryScenarioVisibility } from '@/app/admin/roleplays/library/[sourceSessionId]/LibraryPlaybackGroup';

const scenarios = Array.from({ length: 60 }, (_, index) => ({
  title: 'Escenario sintético ' + (index + 1),
  available: true,
  reviewCount: index % 3 === 0 ? 1 : 0,
}));

createRoot(document.getElementById('root')!).render(
  <main data-testid="library-scroll" className="h-dvh overflow-y-auto bg-[var(--background)] p-4 text-[var(--foreground)] md:p-8">
    <LibraryPlaybackGroup scenarios={scenarios}>
      {scenarios.map((scenario, index) => (
        <LibraryScenarioVisibility key={index} index={index}>
          <article id={'library-scenario-' + (index + 1)} tabIndex={-1} aria-label={scenario.title}
            className="scroll-mt-64 min-w-0 rounded-2xl border border-[var(--border)] bg-[var(--theme-panel)] p-4 sm:p-5">
            <h2 className="text-lg font-semibold">{scenario.title}</h2>
            <audio data-scenario-index={index} src={'/synthetic-audio/' + index + '.wav'} preload="none" controls
              className="w-full" aria-label={'Audio ' + index}/>
            <h3>Instrucciones del escenario</h3>
            <p>Fixture local: comprobar audio, idioma e instrucciones.</p>
            <LibraryScenarioReviewCheck index={index} available/>
          </article>
        </LibraryScenarioVisibility>
      ))}
    </LibraryPlaybackGroup>
  </main>
);
