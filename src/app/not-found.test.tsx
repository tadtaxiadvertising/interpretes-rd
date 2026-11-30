// @vitest-environment node
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import NotFound from './not-found';

describe('localized 404 page', () => {
  it('renders Spanish guidance and working navigation links', () => {
    const html = renderToStaticMarkup(<NotFound />);
    expect(html).toContain('Página no encontrada');
    expect(html).not.toContain('This page could not be found');
    expect(html).toContain('href="/"');
    expect(html).toContain('href="/dashboard"');
  });
});
