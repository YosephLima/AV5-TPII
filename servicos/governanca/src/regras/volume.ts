import { passouDesde, type Acao, type Contexto, type Regra } from './tipos';

const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

type Pressao = 'alta' | 'normal' | 'baixa';

/**
 * Pressão sobre um volume: alta se já passou do limite ou se, no ritmo de crescimento atual, passa dentro do
 * horizonte; baixa abaixo da metade do limite (folga para desfazer o que foi feito, sem oscilar).
 */
function pressao(contexto: Contexto, volume: 'logs' | 'traces', limite: number): { nivel: Pressao; descricao: string } {
  const leitura = contexto.leituras.volumes[volume];
  if (!leitura) return { nivel: 'normal', descricao: '' };
  const projecao = leitura.bytes + Math.max(leitura.crescimentoPorHora, 0) * contexto.limiares.horizonteCrescimentoH;
  const descricao =
    `${volume} com ${mb(leitura.bytes)} (limite ${mb(limite)}, ` +
    `crescendo ${mb(Math.max(leitura.crescimentoPorHora, 0))}/h)`;
  if (leitura.bytes > limite || projecao > limite) return { nivel: 'alta', descricao };
  if (leitura.bytes < limite / 2) return { nivel: 'baixa', descricao };
  return { nivel: 'normal', descricao };
}

/**
 * Ação 4: rotação de logs e compactação dos traces conforme o volume cresce.
 *
 * Logs: com pressão alta, o nível de log dos serviços sobe para `warn` (para de gerar o grosso do volume na
 * origem) e a governança pede ao Loki que apague as linhas mais antigas que a retenção curta (a rotação). Com
 * folga, o nível volta a `info`.
 *
 * Traces: com pressão alta, a amostragem cai pela metade (até o mínimo): o Jaeger passa a receber uma fração
 * dos traces, que continua representativa. Com folga, ela dobra de volta até 100%. A compactação do que já foi
 * gravado é feita pelo próprio Badger, o armazenamento do Jaeger, que descarta os traces vencidos.
 */
export const regraVolume: Regra = (contexto) => {
  const { estado, limiares, agora } = contexto;
  const acoes: Acao[] = [];

  const logs = pressao(contexto, 'logs', limiares.limiteLogsBytes);
  if (logs.nivel === 'alta') {
    if (estado.desejado.nivelLog !== 'warn' && estado.desejado.nivelLog !== 'error') {
      acoes.push({ tipo: 'ajustar_nivel_log', para: 'warn', motivo: `${logs.descricao}: nível de log elevado para warn` });
    }
    if (passouDesde(contexto, 'limpar_logs', limiares.volumeIntervaloS)) acoes.push({
      tipo: 'limpar_logs',
      anterioresA: new Date(agora - limiares.retencaoLogsH * 3600_000).toISOString(),
      motivo: `${logs.descricao}: apagando logs com mais de ${limiares.retencaoLogsH} h`,
    });
  } else if (
    logs.nivel === 'baixa' &&
    estado.desejado.nivelLog !== 'info' &&
    // Histerese: depois de uma limpeza o volume cai de repente; espera o intervalo antes de soltar o nível.
    passouDesde(contexto, 'ajustar_nivel_log', limiares.volumeIntervaloS)
  ) {
    acoes.push({ tipo: 'ajustar_nivel_log', para: 'info', motivo: `${logs.descricao}: nível de log de volta a info` });
  }

  const traces = pressao(contexto, 'traces', limiares.limiteTracesBytes);
  const taxa = estado.desejado.amostragemTraces;
  if (!passouDesde(contexto, 'ajustar_amostragem', limiares.volumeIntervaloS)) return acoes;
  if (traces.nivel === 'alta' && taxa > limiares.amostragemMinima) {
    const para = Math.max(taxa / 2, limiares.amostragemMinima);
    acoes.push({ tipo: 'ajustar_amostragem', para, motivo: `${traces.descricao}: amostragem de traces reduzida a ${para * 100}%` });
  } else if (traces.nivel === 'baixa' && taxa < 1) {
    const para = Math.min(taxa * 2, 1);
    acoes.push({ tipo: 'ajustar_amostragem', para, motivo: `${traces.descricao}: amostragem de traces de volta a ${para * 100}%` });
  }
  return acoes;
};
