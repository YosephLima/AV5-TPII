import { Counter, type Registry } from 'prom-client';
import type { Canal } from './Caixa';
import type { ResultadoEntrega } from './Expedicao';

/** Taxa de entrega por canal: entregues / (entregues + falhas), calculada no Grafana. */
export function registrarMetricasNotificacoes(registro: Registry) {
  const entregas = new Counter({
    name: 'cinebridge_notificacoes_total',
    help: 'Notificações expedidas, por canal e resultado da entrega',
    labelNames: ['canal', 'resultado'],
    registers: [registro],
  });
  // Séries em zero desde o início: sem elas, a taxa fica sem dado até a primeira falha.
  for (const canal of ['email', 'interna'] as const) {
    for (const resultado of ['entregue', 'falha'] as const) entregas.inc({ canal, resultado }, 0);
  }
  return (canal: Canal, resultado: ResultadoEntrega) => entregas.inc({ canal, resultado });
}
