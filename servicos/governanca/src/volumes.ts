import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { Gauge, type Registry } from 'prom-client';

/**
 * Espaço que os arquivos de uma pasta ocupam em disco, recursivamente (como o `du`). Conta os blocos
 * alocados, não o tamanho aparente: o Badger, do Jaeger, cria arquivos esparsos de centenas de MB que quase não
 * ocupam disco. Pasta inexistente conta como vazia.
 */
export async function tamanhoDaPasta(pasta: string): Promise<number> {
  let entradas;
  try {
    entradas = await readdir(pasta, { withFileTypes: true });
  } catch {
    return 0;
  }
  let total = 0;
  for (const entrada of entradas) {
    const caminho = join(pasta, entrada.name);
    if (entrada.isDirectory()) total += await tamanhoDaPasta(caminho);
    else if (entrada.isFile()) total += ocupado(await lstat(caminho).catch(() => undefined));
  }
  return total;
}

function ocupado(info: { size: number; blocks?: number } | undefined): number {
  if (!info) return 0;
  // blocks vem em unidades de 512 bytes; em sistemas sem essa informação, o tamanho aparente.
  return info.blocks !== undefined && info.blocks > 0 ? Math.min(info.blocks * 512, info.size) : info.blocks === 0 ? 0 : info.size;
}

/**
 * Tamanho dos dados do Loki (logs) e do Jaeger (traces). Os volumes deles são montados só para leitura na
 * governança; o tamanho vai para /metrics, e o Prometheus calcula o ritmo de crescimento.
 */
export class MedidorVolumes {
  private readonly gauge: Gauge;
  readonly ultimo: Partial<Record<'logs' | 'traces', number>> = {};

  constructor(
    private readonly pastas: Record<'logs' | 'traces', string | undefined>,
    registro: Registry,
  ) {
    this.gauge = new Gauge({
      name: 'cinebridge_volume_bytes',
      help: 'Tamanho em disco dos dados de observabilidade (logs no Loki, traces no Jaeger)',
      labelNames: ['volume'],
      registers: [registro],
    });
  }

  async atualizar(): Promise<void> {
    for (const volume of ['logs', 'traces'] as const) {
      const pasta = this.pastas[volume];
      if (!pasta) continue;
      const bytes = await tamanhoDaPasta(pasta);
      this.ultimo[volume] = bytes;
      this.gauge.set({ volume }, bytes);
    }
  }
}
