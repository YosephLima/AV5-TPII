import { Gauge, type Registry } from 'prom-client';
import type { Cadastro } from './Cadastro';

/**
 * Métricas de domínio do cadastro, lidas do banco a cada coleta do Prometheus. Calculadas na hora, não somadas
 * em memória: o número continua certo depois de um reinício e com várias réplicas do serviço.
 */
export function registrarMetricasProfissionais(registro: Registry, cadastro: Cadastro): void {
  new Gauge({
    name: 'cinebridge_profissionais_total',
    help: 'Profissionais cadastrados',
    registers: [registro],
    async collect() {
      this.set((await cadastro.listar()).length);
    },
  });
  new Gauge({
    name: 'cinebridge_profissionais_por_especialidade',
    help: 'Profissionais cadastrados por especialidade (quem tem duas conta nas duas)',
    labelNames: ['especialidade'],
    registers: [registro],
    async collect() {
      const contagem = new Map<string, number>();
      for (const p of await cadastro.listar()) {
        for (const e of p.especialidades) contagem.set(e, (contagem.get(e) ?? 0) + 1);
      }
      this.reset();
      for (const [especialidade, total] of contagem) this.set({ especialidade }, total);
    },
  });
}
