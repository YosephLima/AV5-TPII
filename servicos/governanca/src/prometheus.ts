export interface Amostra {
  rotulos: Record<string, string>;
  valor: number;
}

export interface Prometheus {
  consultar(promql: string): Promise<Amostra[]>;
}

interface RespostaPrometheus {
  status: 'success' | 'error';
  error?: string;
  data?: { resultType: string; result: { metric: Record<string, string>; value: [number, string] }[] };
}

/** Consulta instantânea na API HTTP do Prometheus (/api/v1/query). */
export class ClientePrometheus implements Prometheus {
  constructor(
    private readonly url: string,
    private readonly tempoLimiteMs = 5000,
  ) {}

  async consultar(promql: string): Promise<Amostra[]> {
    const resposta = await fetch(`${this.url}/api/v1/query?query=${encodeURIComponent(promql)}`, {
      signal: AbortSignal.timeout(this.tempoLimiteMs),
    });
    const corpo = (await resposta.json()) as RespostaPrometheus;
    if (corpo.status !== 'success' || !corpo.data) throw new Error(`Prometheus: ${corpo.error ?? resposta.statusText}`);
    return corpo.data.result
      .map((r) => ({ rotulos: r.metric, valor: Number(r.value[1]) }))
      .filter((a) => Number.isFinite(a.valor));
  }
}
