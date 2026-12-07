import type { EstadoDesejado } from '@cinebridge/comum';
import { Counter, Gauge, type Registry } from 'prom-client';
import type { ArmazemCache } from '../decoradores/CacheDecorator';
import { ESTRATEGIAS } from '../fluxo/solicitacao';
import type { SistemaRecomendacao } from '../SistemaRecomendacao';

/** Nome com que a métrica mostra o recomendador de cada fábrica, quando não há estratégia global. */
export const ESTRATEGIA_PADRAO = 'padrao-da-fabrica';

/**
 * O lado da api do estado desejado que a governança difunde: estratégia global e limites do cache. As métricas
 * mostram o que está em vigor, para o painel "Evolução Dinâmica" cruzar com a latência e a taxa de acerto.
 */
export function seguirEstadoApi(registro: Registry, sistema: SistemaRecomendacao, cache: ArmazemCache) {
  new Gauge({
    name: 'cinebridge_estrategia_ativa',
    help: 'Estratégia global em vigor (1 na ativa)',
    labelNames: ['estrategia'],
    registers: [registro],
    collect() {
      const ativa = sistema.estrategiaGlobal?.nome ?? ESTRATEGIA_PADRAO;
      for (const nome of [ESTRATEGIA_PADRAO, ...ESTRATEGIAS.keys()]) this.set({ estrategia: nome }, nome === ativa ? 1 : 0);
    },
  });
  new Gauge({
    name: 'cinebridge_cache_validade_segundos',
    help: 'Validade das entradas do cache de recomendações',
    registers: [registro],
    collect() {
      this.set(cache.configuracao.validadeMs / 1000);
    },
  });
  new Gauge({
    name: 'cinebridge_cache_capacidade',
    help: 'Quantas recomendações o cache guarda no máximo',
    registers: [registro],
    collect() {
      this.set(cache.configuracao.capacidade);
    },
  });
  new Gauge({
    name: 'cinebridge_cache_entradas',
    help: 'Recomendações guardadas no cache agora',
    registers: [registro],
    collect() {
      this.set(cache.tamanho);
    },
  });

  return (estado: EstadoDesejado) => {
    const estrategia = estado.estrategia ? ESTRATEGIAS.get(estado.estrategia) : undefined;
    sistema.definirEstrategia(estrategia);
    cache.reconfigurar(estado.cache);
  };
}

/** Contadores de leitura do cache; a taxa de acerto é acertos / (acertos + falhas), no Prometheus. */
export function medirCache(registro: Registry): (acerto: boolean) => void {
  const leituras = new Counter({
    name: 'cinebridge_cache_leituras_total',
    help: 'Leituras do cache de recomendações, por resultado',
    labelNames: ['resultado'],
    registers: [registro],
  });
  for (const resultado of ['acerto', 'falha']) leituras.inc({ resultado }, 0);
  return (acerto) => leituras.inc({ resultado: acerto ? 'acerto' : 'falha' });
}
