import type { ProjetoDTO } from '@cinebridge/comum';
import { Gauge, Histogram, type Registry } from 'prom-client';
import type { RepositorioProjetos, ResumoProjetos } from './Repositorio';

/** O "gênero" do enunciado é o tipo do projeto: documentário, animação, publicitário ou ficção. */
const genero = (projeto: ProjetoDTO) => projeto.tipo;

export interface MedidasProjetos {
  /** Chamado quando a equipe é formada, com o tempo desde a criação do projeto. */
  equipeFormada(projeto: ProjetoDTO, segundos: number): void;
}

/**
 * Métricas de domínio dos projetos. As contagens e a receita são lidas do banco a cada coleta; o tempo de
 * formação de equipe é medido no momento em que ela se forma.
 *
 * Receita potencial: a plataforma fica com uma comissão (`taxa`, 10% por padrão) sobre o que o produtor paga
 * à equipe. Em projetos ainda em formação, a base é o custo estimado (receita em negociação); com a equipe
 * formada, o preço dos membros contratados (receita contratada).
 */
export function registrarMetricasProjetos(registro: Registry, repositorio: RepositorioProjetos, taxa: number): MedidasProjetos {
  // Os três gauges leem o mesmo resumo: uma consulta agregada por coleta do Prometheus, não uma por gauge.
  let resumo: { em: number; grupos: Promise<ResumoProjetos[]> } | undefined;
  const grupos = () => {
    if (!resumo || Date.now() - resumo.em > 1000) resumo = { em: Date.now(), grupos: repositorio.resumir() };
    return resumo.grupos;
  };

  new Gauge({
    name: 'cinebridge_projetos',
    help: 'Projetos por gênero e status',
    labelNames: ['genero', 'status'],
    registers: [registro],
    async collect() {
      const lista = await grupos();
      this.reset();
      for (const g of lista) this.set({ genero: g.tipo, status: g.status }, g.total);
    },
  });
  new Gauge({
    name: 'cinebridge_projetos_ativos',
    help: 'Projetos ativos (ainda não finalizados) por gênero',
    labelNames: ['genero'],
    registers: [registro],
    async collect() {
      const lista = await grupos();
      this.reset();
      for (const g of lista) if (g.status !== 'finalizado') this.inc({ genero: g.tipo }, g.total);
    },
  });
  new Gauge({
    name: 'cinebridge_receita_potencial_reais',
    help: 'Comissão da plataforma sobre os projetos, em reais',
    labelNames: ['genero', 'situacao'],
    registers: [registro],
    async collect() {
      const lista = await grupos();
      this.reset();
      for (const g of lista) {
        if (g.status === 'em_formacao') this.inc({ genero: g.tipo, situacao: 'em_negociacao' }, g.custoEstimado * taxa);
        else this.inc({ genero: g.tipo, situacao: 'contratada' }, g.custoEquipes * taxa);
      }
    },
  });
  const formacao = new Histogram({
    name: 'cinebridge_formacao_equipe_segundos',
    help: 'Tempo entre a criação do projeto e a equipe formada (todos os convites aceitos)',
    labelNames: ['genero'],
    buckets: [1, 5, 15, 30, 60, 300, 900, 3600, 4 * 3600, 24 * 3600, 7 * 24 * 3600],
    registers: [registro],
  });
  return { equipeFormada: (projeto, segundos) => formacao.observe({ genero: genero(projeto) }, segundos) };
}
