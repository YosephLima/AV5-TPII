import { regraCache } from './cache';
import { regraEscalonamento } from './escalonamento';
import { regraEstrategia } from './estrategia';
import type { Regra } from './tipos';
import { regraVolume } from './volume';

export * from './tipos';

/** As quatro ações autônomas do enunciado, na ordem em que são avaliadas a cada ciclo. */
export const REGRAS: Record<string, Regra> = {
  estrategia: regraEstrategia,
  cache: regraCache,
  escalonamento: regraEscalonamento,
  volume: regraVolume,
};
