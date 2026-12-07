import { passouDesde, sustentada, type Acao, type Regra } from './tipos';

/**
 * Ação 3: CPU média de um serviço acima de 70% por mais de 10 min sobe uma réplica; abaixo de 30% pelo mesmo
 * tempo, encerra as extras. "Por mais de 10 min" é a janela inteira acima (ou abaixo) do limite. Depois de
 * cada mudança, a regra espera outra janela inteira: a nova réplica precisa de tempo para dividir a carga
 * antes de a média dizer se foi suficiente.
 *
 * Só escala serviços que consomem filas (profissionais, projetos, notificações): uma réplica nova passa a
 * dividir as mensagens da fila com as outras sem nenhum balanceador. Veja docs/AV5.md.
 */
export const regraEscalonamento: Regra = (contexto) => {
  const { leituras, limiares } = contexto;
  const acoes: Acao[] = [];

  for (const servico of limiares.servicosEscalaveis) {
    const cpu = leituras.cpu[servico];
    const extras = leituras.replicas[servico] ?? 0;
    if (!sustentada(cpu) || !passouDesde(contexto, `escalar:${servico}`, limiares.janelaCpuS)) continue;

    if (cpu.minimo > limiares.cpuSubirPercentual && extras < limiares.replicasExtrasMax) {
      acoes.push({
        tipo: 'escalar',
        servico,
        direcao: 'subir',
        motivo:
          `CPU de ${servico} acima de ${limiares.cpuSubirPercentual}% durante ${limiares.janelaCpuS} s ` +
          `(mínimo na janela: ${cpu.minimo.toFixed(0)}%): réplica ${extras + 1} de ${limiares.replicasExtrasMax}`,
      });
    } else if (cpu.maximo < limiares.cpuDescerPercentual && extras > 0) {
      acoes.push({
        tipo: 'escalar',
        servico,
        direcao: 'descer',
        motivo:
          `CPU de ${servico} abaixo de ${limiares.cpuDescerPercentual}% durante ${limiares.janelaCpuS} s ` +
          `(máximo na janela: ${cpu.maximo.toFixed(0)}%): encerrando ${extras} réplica(s) extra(s)`,
      });
    }
  }
  return acoes;
};
