import { passouDesde, type Regra } from './tipos';

const percentual = (taxa: number) => `${(taxa * 100).toFixed(0)}%`;

/**
 * Ação 2: taxa de acerto abaixo de 30% dobra a validade e a capacidade (as entradas vivem mais e cabem mais
 * pedidos diferentes); acima de 80%, a validade cai pela metade, para o cache não servir recomendação velha
 * (o cadastro de profissionais muda). Cada ajuste respeita limites e espera um intervalo antes do próximo,
 * para medir o efeito do anterior. Com poucas leituras, a taxa não diz nada e a regra não age.
 */
export const regraCache: Regra = (contexto) => {
  const { leituras, estado, limiares } = contexto;
  const cache = leituras.cache;
  if (!cache || cache.leituras < limiares.cacheLeiturasMinimas) return [];
  if (!passouDesde(contexto, 'ajustar_cache', limiares.cacheIntervaloS)) return [];
  const atual = estado.desejado.cache;

  if (cache.taxaAcerto < limiares.cacheAcertoMinimo) {
    const para = {
      validadeMs: Math.min(atual.validadeMs * 2, limiares.cacheValidadeMaxMs),
      capacidade: Math.min(atual.capacidade * 2, limiares.cacheCapacidadeMax),
    };
    if (para.validadeMs === atual.validadeMs && para.capacidade === atual.capacidade) return [];
    return [
      {
        tipo: 'ajustar_cache',
        para,
        motivo: `taxa de acerto do cache em ${percentual(cache.taxaAcerto)} (abaixo de ${percentual(limiares.cacheAcertoMinimo)}): validade e capacidade aumentadas`,
      },
    ];
  }

  if (cache.taxaAcerto > limiares.cacheAcertoMaximo) {
    const validadeMs = Math.max(Math.round(atual.validadeMs / 2), limiares.cacheValidadeMinMs);
    if (validadeMs === atual.validadeMs) return [];
    return [
      {
        tipo: 'ajustar_cache',
        para: { ...atual, validadeMs },
        motivo: `taxa de acerto do cache em ${percentual(cache.taxaAcerto)} (acima de ${percentual(limiares.cacheAcertoMaximo)}): validade reduzida para evitar dados desatualizados`,
      },
    ];
  }
  return [];
};
