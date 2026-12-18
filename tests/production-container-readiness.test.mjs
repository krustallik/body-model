import { describe, expect, it, vi } from 'vitest';
import { observedContainerHealth } from '../scripts/production-container-readiness.mjs';
const legacy = { Id: 'a'.repeat(64), Name: '/bodycast-app-prod', Image: 'sha256:b097cd391b216998cf239a80854540a9007f587a99485a4c6b6f3ba42ce153b0', Config: { Labels: { 'org.bodycast.release-sha': '14e5b0ae1c71f6808b3ac5e2a3a19bb93da362c1' } }, State: { Status: 'running' } };
describe('legacy readiness', () => {
  it('requires a successful probe for the pinned legacy image', () => {
    expect(observedContainerHealth(legacy, () => true)).toBe('healthy');
    expect(observedContainerHealth(legacy, () => false)).toBe('none');
    expect(observedContainerHealth(legacy, () => { throw Error(); })).toBe('none');
  });
  it('does not admit other images, stopped containers or unhealthy checks', () => {
    const probe = vi.fn(() => true);
    expect(observedContainerHealth({ ...legacy, Image: 'other' }, probe)).toBe('none');
    expect(observedContainerHealth({ ...legacy, State: { Status: 'exited' } }, probe)).toBe('none');
    expect(observedContainerHealth({ ...legacy, State: { Status: 'running', Health: { Status: 'unhealthy' } } }, probe)).toBe('unhealthy');
    expect(probe).not.toHaveBeenCalled();
  });
});
