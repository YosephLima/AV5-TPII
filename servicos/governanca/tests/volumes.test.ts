import { mkdtemp, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { tamanhoDaPasta } from '../src/volumes';

describe('tamanhoDaPasta', () => {
  it('conta o espaço ocupado, não o tamanho aparente de arquivos esparsos', async () => {
    const pasta = await mkdtemp(join(tmpdir(), 'volume-'));
    await writeFile(join(pasta, 'dados'), Buffer.alloc(64 * 1024, 1));
    await writeFile(join(pasta, 'esparso'), '');
    await truncate(join(pasta, 'esparso'), 512 * 1024 * 1024);

    const total = await tamanhoDaPasta(pasta);
    expect(total).toBeGreaterThanOrEqual(64 * 1024);
    expect(total).toBeLessThan(1024 * 1024);
  });

  it('pasta inexistente conta como vazia', async () => {
    expect(await tamanhoDaPasta('/nao/existe')).toBe(0);
  });
});
