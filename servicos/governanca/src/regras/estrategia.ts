import { passouDesde, sustentada, type Regra } from './tipos';

/**
 * Ação 1: latência do recomendador principal acima de 2 s por mais de 5 min troca a api para a estratégia
 * rápida (regras de orçamento). A janela inteira precisa estar acima do limite (o mínimo dela, não a média),
 * então um pico isolado não dispara nada.
 *
 * Com a estratégia rápida em uso, o principal deixa de ser medido. Depois de `reversaoEstrategiaS`, a
 * governança devolve o tráfego a ele, como um disjuntor (circuit breaker) que fecha para testar: se a lentidão
 * continuar, a mesma regra troca de novo depois de mais uma janela. Sem isso, a plataforma ficaria para sempre
 * na estratégia pior, mesmo com o problema resolvido.
 */
export const regraEstrategia: Regra = (contexto) => {
  const { leituras, estado, limiares } = contexto;
  const emUso = estado.desejado.estrategia;

  if (emUso === limiares.estrategiaRapida) {
    if (!passouDesde(contexto, 'trocar_estrategia', limiares.reversaoEstrategiaS)) return [];
    return [
      {
        tipo: 'trocar_estrategia',
        para: null,
        motivo: `${limiares.reversaoEstrategiaS} s na estratégia ${limiares.estrategiaRapida}: devolvendo ao recomendador principal para medir de novo`,
      },
    ];
  }

  const latencia = leituras.latenciaPrincipal;
  if (!sustentada(latencia) || latencia.minimo <= limiares.latenciaMaximaS) return [];
  return [
    {
      tipo: 'trocar_estrategia',
      para: limiares.estrategiaRapida,
      motivo:
        `latência p90 do recomendador principal acima de ${limiares.latenciaMaximaS} s durante ` +
        `${limiares.janelaLatenciaS} s (mínimo na janela: ${latencia.minimo.toFixed(2)} s)`,
    },
  ];
};
