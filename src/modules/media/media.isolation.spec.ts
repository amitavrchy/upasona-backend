import { contextFor, MAIN, runInTenant } from '../../common/tenancy/tenant-context.js';
import type { Tenant } from '../tenants/tenants.schema.js';
import { MediaService } from './media.service.js';

const media = new MediaService({} as never, {} as never, { get: () => undefined } as never);
const tenant = (code: string) => contextFor({ code, schemaName: `t_${code.replaceAll('-', '_')}` } as Tenant);

describe('media keys per organisation', () => {
  it("puts an organisation's files under its own folder", () => {
    expect(runInTenant(MAIN, () => media.ownKey('image/2026/12/a.png'))).toBe('image/2026/12/a.png');
    expect(runInTenant(tenant('shanti'), () => media.ownKey('avatars/u1/1.png'))).toBe('t/shanti/avatars/u1/1.png');
  });

  it("never serves another organisation's files or the main app's private ones", () => {
    const inShanti = (key: string) => runInTenant(tenant('shanti'), () => media.readable(key));
    const inMain = (key: string) => runInTenant(MAIN, () => media.readable(key));
    expect(inShanti('t/shanti/image/x.png')).toBe(true);
    expect(inShanti('t/seva/image/x.png')).toBe(false);
    expect(inShanti('t/shantix/image/x.png')).toBe(false);
    // Content copied from the main app keeps its files; people's private files stay out.
    expect(inShanti('image/2026/12/cover.png')).toBe(true);
    expect(inShanti('exports/u1/e.zip')).toBe(false);
    expect(inShanti('avatars/u1/1.png')).toBe(false);
    expect(inShanti('users/u1/recordings/r.mp3')).toBe(false);
    expect(inMain('t/shanti/image/x.png')).toBe(false);
    expect(inMain('avatars/u1/1.png')).toBe(true);
  });

  it('refuses to hand out a URL or bytes for a file that is not readable here', async () => {
    await expect(runInTenant(tenant('shanti'), () => media.url('t/seva/image/x.png'))).resolves.toBeNull();
    await expect(runInTenant(tenant('shanti'), () => media.getBuffer('exports/u1/e.zip'))).rejects.toThrow('File not found');
  });
});
