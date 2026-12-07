import { emSpan } from '@cinebridge/comum';
import { Histogram, type Registry } from 'prom-client';
import type { MedirRecomendacao } from '../SistemaRecomendacao';

export interface Simulacao {
  /** Atraso somado a cada execução das estratégias afetadas. 0 desliga. */
  atrasoMs: number;
  /** Estratégias afetadas; vazio afeta todas, menos as listadas em `poupar`. */
  estrategias: string[];
}

const esperar = (ms: number) => new Promise((resolver) => setTimeout(resolver, ms));

/**
 * Mede cada execução de estratégia: histograma por estratégia (o tempo médio e os percentis de cada algoritmo
 * no Grafana) e um span no trace. As estratégias rodam em milissegundos, então, para demonstrar a regra de
 * latência da governança, dá para simular lentidão (POST /admin/simulacao). A estratégia rápida, para onde a
 * governança troca, não é afetada por padrão: é o que torna a troca eficaz, como seria com um recomendador
 * principal pesado (um modelo de machine learning, por exemplo) e um baseado em regras simples.
 */
export class InstrumentacaoRecomendacao {
  private simulacaoAtual: Simulacao = { atrasoMs: 0, estrategias: [] };
  private readonly duracao: Histogram;

  constructor(
    registro: Registry,
    private readonly poupar: readonly string[] = [],
  ) {
    this.duracao = new Histogram({
      name: 'cinebridge_recomendacao_duracao_segundos',
      help: 'Tempo de execução de cada estratégia de recomendação (busca dos candidatos e ranqueamento)',
      labelNames: ['estrategia'],
      buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 1.5, 2, 2.5, 3, 5, 10],
      registers: [registro],
    });
  }

  get simulacao(): Simulacao {
    return { ...this.simulacaoAtual, estrategias: [...this.simulacaoAtual.estrategias] };
  }

  simular(simulacao: Simulacao): void {
    if (!Number.isFinite(simulacao.atrasoMs) || simulacao.atrasoMs < 0) throw new RangeError('atrasoMs inválido');
    this.simulacaoAtual = { atrasoMs: simulacao.atrasoMs, estrategias: [...simulacao.estrategias] };
  }

  private atrasoPara(estrategia: string): number {
    const { atrasoMs, estrategias } = this.simulacaoAtual;
    const afetada = estrategias.length > 0 ? estrategias.includes(estrategia) : !this.poupar.includes(estrategia);
    return afetada ? atrasoMs : 0;
  }

  readonly medir: MedirRecomendacao = (estrategia, projeto, executar) =>
    emSpan(
      `recomendar ${estrategia}`,
      async (span) => {
        const inicio = performance.now();
        try {
          const atraso = this.atrasoPara(estrategia);
          if (atraso > 0) {
            span.setAttribute('cinebridge.atraso_simulado_ms', atraso);
            await esperar(atraso);
          }
          return await executar();
        } finally {
          this.duracao.observe({ estrategia }, (performance.now() - inicio) / 1000);
        }
      },
      { atributos: { 'cinebridge.estrategia': estrategia, 'cinebridge.projeto.tipo': projeto.tipo, 'cinebridge.projeto.id': projeto.id } },
    );
}
