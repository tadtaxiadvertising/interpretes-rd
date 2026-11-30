// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { GET } from './route';

describe('frontend fallback health route', () => {
  it('reports the same service name as /api/health', async () => {
    const response = await GET();
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      status: 'healthy',
      service: 'interpretes-rd',
    });
    expect(response.headers.get('Cache-Control')).toBe('no-store, no-cache, must-revalidate');
  });
});
