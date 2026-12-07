import { Counter, Histogram, type Registry } from 'prom-client';
import type { EventoRecomendacao } from '../observadores/EventoRecomendacao';
import type { Observador } from '../observadores/Observador';
import { CalculadorCompatibilidade } from '../visitantes/CalculadorCompatibilidade';

/**
 * Observer das métricas de negócio da api: mais um inscrito no barramento, ao lado da auditoria, sem mexer no
 * SistemaRecomendacao. Conta recomendações, convites e equipes, e registra a compatibilidade de cada equipe
 * recomendada, que é a "precisão" com que o painel compara as estratégias.
 */
export class ObservadorMetricas implements Observador {
  private readonly recomendacoes: Counter;
  private readonly convites: Counter;
  private readonly equipes: Counter;
  private readonly substituicoes: Counter;
  private readonly compatibilidade: Histogram;

  constructor(
    registro: Registry,
    /** A estratégia que o projeto usou, com os decoradores e a escolha da governança já resolvidos. */
    private readonly estrategiaDe: (evento: EventoRecomendacao) => string,
  ) {
    this.recomendacoes = new Counter({
      name: 'cinebridge_recomendacoes_total',
      help: 'Recomendações de equipe geradas',
      labelNames: ['estrategia', 'genero'],
      registers: [registro],
    });
    this.convites = new Counter({
      name: 'cinebridge_convites_total',
      help: 'Respostas dos profissionais aos convites',
      labelNames: ['resposta'],
      registers: [registro],
    });
    for (const resposta of ['aceito', 'recusado']) this.convites.inc({ resposta }, 0);
    this.equipes = new Counter({
      name: 'cinebridge_equipes_formadas_total',
      help: 'Equipes formadas (todos os convites aceitos)',
      labelNames: ['genero'],
      registers: [registro],
    });
    this.substituicoes = new Counter({
      name: 'cinebridge_substituicoes_total',
      help: 'Membros substituídos depois de uma recusa ou a pedido do produtor',
      registers: [registro],
    });
    this.compatibilidade = new Histogram({
      name: 'cinebridge_recomendacao_compatibilidade',
      help: 'Compatibilidade (0 a 1) da equipe recomendada com o projeto',
      labelNames: ['estrategia'],
      buckets: [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1],
      registers: [registro],
    });
  }

  atualizar(evento: EventoRecomendacao): void {
    const genero = evento.projeto.tipo;
    switch (evento.tipo) {
      case 'recomendacao_gerada': {
        const estrategia = this.estrategiaDe(evento);
        this.recomendacoes.inc({ estrategia, genero });
        this.compatibilidade.observe({ estrategia }, evento.projeto.aceitar(new CalculadorCompatibilidade()));
        break;
      }
      case 'convite_aceito':
        this.convites.inc({ resposta: 'aceito' });
        break;
      case 'convite_recusado':
        this.convites.inc({ resposta: 'recusado' });
        break;
      case 'equipe_formada':
        this.equipes.inc({ genero });
        break;
      case 'membro_substituido':
        this.substituicoes.inc();
        break;
      default:
        break;
    }
  }
}
