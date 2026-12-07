import type { Prometheus } from './prometheus';
import type { Janela, Leituras, Limiares } from './regras';

/** Resolução das subconsultas: um ponto a cada 15 s, o intervalo de coleta do Prometheus. */
const PASSO_S = 15;

/**
 * Consultas PromQL das regras. "Por mais de N minutos" vira uma subconsulta sobre a janela: o mínimo, o máximo
 * e quantos pontos tiveram dado. Assim a governança não guarda histórico em memória (um reinício dela não
 * zera a contagem) e a decisão pode ser conferida no Grafana com a mesma consulta.
 */
export const CONSULTAS = {
  /** p90 da duração das estratégias, menos a rápida. O `>= 0` descarta os pontos sem tráfego (NaN). */
  latenciaPrincipal: (rapida: string) =>
    `(histogram_quantile(0.9, sum by (le) (rate(cinebridge_recomendacao_duracao_segundos_bucket{estrategia!="${rapida}"}[1m])))) >= 0`,
  cacheTaxa: (janelaS: number) =>
    `sum(rate(cinebridge_cache_leituras_total{resultado="acerto"}[${janelaS}s])) / sum(rate(cinebridge_cache_leituras_total[${janelaS}s]))`,
  cacheLeituras: (janelaS: number) => `sum(increase(cinebridge_cache_leituras_total[${janelaS}s]))`,
  cpuPorServico: (servicos: string[]) =>
    `avg by (servico_container) (cinebridge_container_cpu_percentual{servico_container=~"${servicos.join('|')}"})`,
  /** Bytes por hora, pela regressão linear dos últimos 30 min, só com 15 min de histórico (logo depois da partida, dois pontos dariam uma tendência sem sentido). */
  crescimentoVolumes: `(deriv(cinebridge_volume_bytes[30m]) * 3600) and on (volume) (count_over_time(cinebridge_volume_bytes[30m]) >= 60)`,
};

export class LeitorMetricas {
  constructor(
    private readonly prometheus: Prometheus,
    private readonly limiares: Limiares,
  ) {}

  /** Janela sustentada de uma expressão, agrupada pelo rótulo indicado (ou um valor só, com `''`). */
  async janela(expressao: string, janelaS: number, rotulo = ''): Promise<Record<string, Janela>> {
    const sub = `(${expressao})[${janelaS}s:${PASSO_S}s]`;
    const [minimos, maximos, contagens] = await Promise.all([
      this.prometheus.consultar(`min_over_time(${sub})`),
      this.prometheus.consultar(`max_over_time(${sub})`),
      this.prometheus.consultar(`count_over_time(${sub})`),
    ]);
    const esperado = janelaS / PASSO_S;
    const chave = (r: Record<string, string>) => (rotulo ? (r[rotulo] ?? '') : '');
    const resultado: Record<string, Janela> = {};
    for (const m of minimos) {
      const k = chave(m.rotulos);
      const maximo = maximos.find((x) => chave(x.rotulos) === k)?.valor ?? m.valor;
      const pontos = contagens.find((x) => chave(x.rotulos) === k)?.valor ?? 0;
      resultado[k] = { minimo: m.valor, maximo, cobertura: Math.min(pontos / esperado, 1) };
    }
    return resultado;
  }

  /** Lê tudo em paralelo; uma consulta que falha só deixa aquela leitura vazia (a regra dela não age). */
  async ler(replicas: Record<string, number>, volumes: Partial<Record<'logs' | 'traces', number>>): Promise<Leituras> {
    const l = this.limiares;
    const [latencia, taxa, leituras, cpu, crescimento] = await Promise.allSettled([
      this.janela(CONSULTAS.latenciaPrincipal(l.estrategiaRapida), l.janelaLatenciaS),
      this.prometheus.consultar(CONSULTAS.cacheTaxa(l.cacheIntervaloS)),
      this.prometheus.consultar(CONSULTAS.cacheLeituras(l.cacheIntervaloS)),
      this.janela(CONSULTAS.cpuPorServico(l.servicosEscalaveis), l.janelaCpuS, 'servico_container'),
      this.prometheus.consultar(CONSULTAS.crescimentoVolumes),
    ]);
    const ok = <T>(r: PromiseSettledResult<T>) => (r.status === 'fulfilled' ? r.value : undefined);

    const taxaAcerto = ok(taxa)?.[0]?.valor;
    const totalLeituras = ok(leituras)?.[0]?.valor ?? 0;
    const crescimentoDe = (volume: string) => ok(crescimento)?.find((a) => a.rotulos.volume === volume)?.valor ?? 0;
    const volume = (nome: 'logs' | 'traces') => {
      const bytes = volumes[nome];
      return bytes === undefined ? undefined : { bytes, crescimentoPorHora: crescimentoDe(nome) };
    };

    return {
      latenciaPrincipal: ok(latencia)?.[''],
      cache: taxaAcerto === undefined ? undefined : { taxaAcerto, leituras: totalLeituras },
      cpu: ok(cpu) ?? {},
      replicas,
      volumes: { logs: volume('logs'), traces: volume('traces') },
    };
  }
}
