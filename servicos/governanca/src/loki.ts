/**
 * Pedido de exclusão de logs ao Loki (API de deleção, que o compactor executa). É a rotação: o que é mais antigo
 * que a retenção curta sai do armazenamento.
 */
export class ClienteLoki {
  constructor(
    private readonly url: string,
    private readonly seletor = '{projeto="cinebridge"}',
    /** A retenção do Loki (limits_config.retention_period): o que é mais antigo já sai sozinho. */
    private readonly retencaoH = 168,
  ) {}

  async apagarAnterioresA(limite: Date): Promise<void> {
    // O Loki recusa um início muito antigo (0, por exemplo); começar na retenção cobre tudo o que ainda existe.
    const fim = Math.floor(limite.getTime() / 1000);
    const parametros = new URLSearchParams({
      query: this.seletor,
      start: String(fim - this.retencaoH * 3600),
      end: String(fim),
    });
    const resposta = await fetch(`${this.url}/loki/api/v1/delete?${parametros}`, {
      method: 'POST',
      signal: AbortSignal.timeout(5000),
    });
    if (!resposta.ok) throw new Error(`Loki ${resposta.status}: ${await resposta.text()}`);
  }
}
