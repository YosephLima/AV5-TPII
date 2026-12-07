import type { Caixa, Canal, Notificacao } from './Caixa';

export type ResultadoEntrega = 'entregue' | 'falha';

export class EntregaFalhouError extends Error {
  constructor(n: Notificacao) {
    super(`Falha simulada ao entregar [${n.canal}] para ${n.destinatario}`);
    this.name = 'EntregaFalhouError';
  }
}

export interface OpcoesExpedicao {
  /** Fração das entregas que falham, para a taxa de entrega por canal ter o que mostrar. 0 desliga. */
  probabilidadeFalha?: number;
  /** Cada entrega, para as métricas. */
  registrar?: (canal: Canal, resultado: ResultadoEntrega) => void;
  sortear?: () => number;
}

/**
 * Registra e envia. O envio é simulado (uma linha no log), como os provedores externos da AV3; trocar por um
 * SMTP de verdade mexeria só aqui. Na AV5 o envio pode falhar de propósito (`probabilidadeFalha`): é o que um
 * provedor real faz de vez em quando, e é o que dá sentido à taxa de entrega por canal do painel.
 */
export class Expedicao {
  constructor(
    private readonly caixa: Caixa,
    private readonly enviar: (n: Notificacao) => void = (n) =>
      console.log(`[${n.canal}] para ${n.destinatario}: ${n.assunto}`),
    private readonly opcoes: OpcoesExpedicao = {},
  ) {}

  async expedir(notificacoes: Notificacao[]): Promise<void> {
    const { probabilidadeFalha = 0, registrar, sortear = Math.random } = this.opcoes;
    for (const nova of await this.caixa.guardar(notificacoes)) {
      try {
        if (sortear() < probabilidadeFalha) throw new EntregaFalhouError(nova);
        this.enviar(nova);
        registrar?.(nova.canal, 'entregue');
      } catch (erro) {
        // A notificação fica guardada (dá para consultar e reenviar); a falha vai para o log e para a métrica.
        registrar?.(nova.canal, 'falha');
        console.warn(erro instanceof Error ? erro.message : String(erro));
      }
    }
  }
}
