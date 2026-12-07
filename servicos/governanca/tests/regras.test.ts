import { ESTADO_INICIAL } from '@cinebridge/comum';
import { describe, expect, it } from 'vitest';
import { limiaresDoAmbiente } from '../src/config';
import { regraCache } from '../src/regras/cache';
import { regraEscalonamento } from '../src/regras/escalonamento';
import { regraEstrategia } from '../src/regras/estrategia';
import type { Contexto, Leituras } from '../src/regras/tipos';
import { regraVolume } from '../src/regras/volume';

const MB = 1024 * 1024;
const AGORA = Date.parse('2026-12-06T12:00:00Z');
const limiares = limiaresDoAmbiente({});

function contexto(leituras: Partial<Leituras> = {}, estado: Partial<Contexto['estado']> = {}): Contexto {
  return {
    agora: AGORA,
    limiares,
    leituras: { cpu: {}, replicas: {}, volumes: { logs: undefined, traces: undefined }, ...leituras },
    estado: { desejado: structuredClone(ESTADO_INICIAL), ultimaVez: {}, ...estado },
  };
}

const janela = (minimo: number, maximo = minimo, cobertura = 1) => ({ minimo, maximo, cobertura });

describe('limiares padrão', () => {
  it('seguem o enunciado', () => {
    expect(limiares).toMatchObject({
      latenciaMaximaS: 2,
      janelaLatenciaS: 300,
      cacheAcertoMinimo: 0.3,
      cacheAcertoMaximo: 0.8,
      cpuSubirPercentual: 70,
      cpuDescerPercentual: 30,
      janelaCpuS: 600,
    });
  });
});

describe('regra 1: estratégia de recomendação', () => {
  it('troca para a estratégia rápida com a janela inteira acima de 2 s', () => {
    const [acao] = regraEstrategia(contexto({ latenciaPrincipal: janela(2.4, 3.1) }));
    expect(acao).toMatchObject({ tipo: 'trocar_estrategia', para: 'orcamento' });
  });

  it('não troca por um pico: o mínimo da janela ficou abaixo do limite', () => {
    expect(regraEstrategia(contexto({ latenciaPrincipal: janela(0.3, 5) }))).toEqual([]);
  });

  it('não troca com a janela incompleta (pouco tráfego, ou lentidão há menos de 5 min)', () => {
    expect(regraEstrategia(contexto({ latenciaPrincipal: janela(3, 3, 0.5) }))).toEqual([]);
  });

  it('na estratégia rápida, devolve ao principal depois do tempo de reversão', () => {
    const desejado = { ...ESTADO_INICIAL, estrategia: 'orcamento' };
    const recente = contexto({}, { desejado, ultimaVez: { trocar_estrategia: AGORA - 60_000 } });
    expect(regraEstrategia(recente)).toEqual([]);

    const antiga = contexto({}, { desejado, ultimaVez: { trocar_estrategia: AGORA - 16 * 60_000 } });
    expect(regraEstrategia(antiga)).toEqual([expect.objectContaining({ tipo: 'trocar_estrategia', para: null })]);
  });
});

describe('regra 2: cache', () => {
  it('taxa de acerto abaixo de 30% dobra validade e capacidade', () => {
    const [acao] = regraCache(contexto({ cache: { taxaAcerto: 0.1, leituras: 100 } }));
    expect(acao).toMatchObject({ tipo: 'ajustar_cache', para: { validadeMs: 20 * 60_000, capacidade: 1000 } });
  });

  it('taxa acima de 80% reduz a validade pela metade e mantém a capacidade', () => {
    const [acao] = regraCache(contexto({ cache: { taxaAcerto: 0.95, leituras: 100 } }));
    expect(acao).toMatchObject({ tipo: 'ajustar_cache', para: { validadeMs: 5 * 60_000, capacidade: 500 } });
  });

  it('entre 30% e 80%, ou com poucas leituras, não mexe', () => {
    expect(regraCache(contexto({ cache: { taxaAcerto: 0.5, leituras: 100 } }))).toEqual([]);
    expect(regraCache(contexto({ cache: { taxaAcerto: 0.1, leituras: 5 } }))).toEqual([]);
  });

  it('espera o intervalo antes do próximo ajuste e respeita os limites', () => {
    const recente = contexto({ cache: { taxaAcerto: 0.1, leituras: 100 } }, { ultimaVez: { ajustar_cache: AGORA - 60_000 } });
    expect(regraCache(recente)).toEqual([]);

    const desejado = { ...ESTADO_INICIAL, cache: { validadeMs: limiares.cacheValidadeMinMs, capacidade: 500 } };
    expect(regraCache(contexto({ cache: { taxaAcerto: 0.99, leituras: 100 } }, { desejado }))).toEqual([]);
  });
});

describe('regra 3: escalonamento', () => {
  const servico = 'cinebridge-profissionais';

  it('CPU acima de 70% durante toda a janela sobe uma réplica', () => {
    const acoes = regraEscalonamento(contexto({ cpu: { [servico]: janela(85, 97) } }));
    expect(acoes).toEqual([expect.objectContaining({ tipo: 'escalar', servico, direcao: 'subir' })]);
  });

  it('abaixo de 30% durante toda a janela encerra as extras; sem extras, nada', () => {
    const baixa = { cpu: { [servico]: janela(2, 12) } };
    expect(regraEscalonamento(contexto({ ...baixa, replicas: { [servico]: 2 } }))).toEqual([
      expect.objectContaining({ direcao: 'descer' }),
    ]);
    expect(regraEscalonamento(contexto(baixa))).toEqual([]);
  });

  it('respeita o máximo de réplicas e espera uma janela depois de escalar', () => {
    const alta = { cpu: { [servico]: janela(90) } };
    expect(regraEscalonamento(contexto({ ...alta, replicas: { [servico]: 2 } }))).toEqual([]);
    expect(regraEscalonamento(contexto(alta, { ultimaVez: { [`escalar:${servico}`]: AGORA - 60_000 } }))).toEqual([]);
  });

  it('ignora serviços fora da lista de escaláveis (a api)', () => {
    expect(regraEscalonamento(contexto({ cpu: { 'cinebridge-api': janela(99) } }))).toEqual([]);
  });
});

describe('regra 4: volume de logs e traces', () => {
  it('logs acima do limite: nível warn e limpeza dos antigos', () => {
    const acoes = regraVolume(contexto({ volumes: { logs: { bytes: 600 * MB, crescimentoPorHora: 0 }, traces: undefined } }));
    expect(acoes.map((a) => a.tipo)).toEqual(['ajustar_nivel_log', 'limpar_logs']);
  });

  it('age antes de estourar quando o crescimento projetado passa do limite', () => {
    const acoes = regraVolume(
      contexto({ volumes: { logs: undefined, traces: { bytes: 300 * MB, crescimentoPorHora: 20 * MB } } }),
    );
    expect(acoes).toEqual([expect.objectContaining({ tipo: 'ajustar_amostragem', para: 0.5 })]);
  });

  it('com folga, desfaz: nível info e amostragem de volta', () => {
    const desejado = { ...ESTADO_INICIAL, nivelLog: 'warn' as const, amostragemTraces: 0.25 };
    const folga = { volumes: { logs: { bytes: 10 * MB, crescimentoPorHora: 0 }, traces: { bytes: 10 * MB, crescimentoPorHora: 0 } } };
    const acoes = regraVolume(contexto(folga, { desejado }));
    expect(acoes).toEqual([
      expect.objectContaining({ tipo: 'ajustar_nivel_log', para: 'info' }),
      expect.objectContaining({ tipo: 'ajustar_amostragem', para: 0.5 }),
    ]);
  });

  it('não volta o nível de log logo depois de tê-lo elevado (histerese)', () => {
    const desejado = { ...ESTADO_INICIAL, nivelLog: 'warn' as const };
    const folga = { volumes: { logs: { bytes: 1 * MB, crescimentoPorHora: 0 }, traces: undefined } };
    expect(regraVolume(contexto(folga, { desejado, ultimaVez: { ajustar_nivel_log: AGORA - 10_000 } }))).toEqual([]);
  });

  it('não reduz a amostragem abaixo do mínimo', () => {
    const desejado = { ...ESTADO_INICIAL, amostragemTraces: limiares.amostragemMinima };
    const cheio = { volumes: { logs: undefined, traces: { bytes: 900 * MB, crescimentoPorHora: 0 } } };
    expect(regraVolume(contexto(cheio, { desejado }))).toEqual([]);
  });
});
