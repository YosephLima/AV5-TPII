import 'dotenv/config';
import {
  ClienteRpc,
  encerrarAoReceberSinal,
  EVENTOS_RECOMENDACAO,
  FILAS,
  iniciarObservabilidade,
  PublicadorEventos,
  TransporteAmqp,
  type Verificacao,
} from '@cinebridge/comum';
import { adaptadoresDoAmbiente } from './adaptadores/doAmbiente';
import { criarSistema, type Dependencias } from './composicao';
import { profissionaisIniciais } from './dados/profissionais';
import { ArmazemCache } from './decoradores/CacheDecorator';
import { pilhaDoTexto } from './decoradores/PoliticaDecoradores';
import { construirApp } from './http/app';
import { rotasAdmin } from './observabilidade/admin';
import { medirCache, seguirEstadoApi } from './observabilidade/governanca';
import { InstrumentacaoRecomendacao } from './observabilidade/InstrumentacaoRecomendacao';
import { ObservadorMetricas } from './observabilidade/ObservadorMetricas';
import { BarramentoRabbitMQ } from './observadores/BarramentoRabbitMQ';
import { ArquivoPostgres } from './persistencia/ArquivoPostgres';
import { criarPrisma } from './persistencia/prisma';
import { ProjetosViaFila } from './projetos/Projetos';
import { RepositorioProfissionaisMemoria } from './repositorio/RepositorioProfissionais';

const env = process.env;
// Primeiro a observabilidade: daqui em diante todo log sai em JSON, com o id do trace.
const obs = iniciarObservabilidade('cinebridge-api');
/** A estratégia para onde a governança troca quando o recomendador principal fica lento. */
const estrategiaRapida = env.ESTRATEGIA_RAPIDA ?? 'orcamento';
const instrumentacao = new InstrumentacaoRecomendacao(obs.registro, [estrategiaRapida]);
const cache = new ArmazemCache({ aoLer: medirCache(obs.registro) });

const verificacoes: Record<string, Verificacao> = {};
const encerrar: (() => Promise<unknown>)[] = [];
const dependencias: Dependencias = {
  decoradores: pilhaDoTexto(env.DECORADORES ?? 'auditoria,cache,compressao'),
  nivelCompressao: Number(env.NIVEL_COMPRESSAO ?? 6),
  cache,
  medir: instrumentacao.medir,
};

// Com o broker: profissionais e projetos pelas filas RPC, eventos para o serviço de notificações.
// Sem ele, a api roda sozinha, como na AV3 (útil para desenvolver e para os testes).
let rpc: ClienteRpc | undefined;
let transporte: ReturnType<typeof obs.rastrear> | undefined;
if (env.RABBITMQ_URL) {
  const amqp = await TransporteAmqp.conectar({ url: env.RABBITMQ_URL, log: (m) => obs.logger.info(m) });
  const rastreado = obs.rastrear(amqp);
  transporte = rastreado;
  rpc = await new ClienteRpc(rastreado, Number(env.RPC_TEMPO_LIMITE_MS ?? 5000)).iniciar();
  const eventos = await new PublicadorEventos(rastreado, FILAS.eventosRecomendacao, 'cinebridge-api').iniciar();
  dependencias.barramento = new BarramentoRabbitMQ(eventos);
  dependencias.projetos = new ProjetosViaFila(rpc);
  dependencias.enviarEmail = (email) =>
    void eventos.publicar(EVENTOS_RECOMENDACAO.conviteEnviado, email).catch((erro: unknown) => console.error(erro));
  verificacoes.rabbitmq = () => {
    if (!amqp.conectado()) throw new Error('desconectado');
  };
  encerrar.push(() => amqp.fechar());
} else {
  console.warn('RABBITMQ_URL não definida: api rodando sozinha, com profissionais e projetos em memória.');
}

if (env.DATABASE_URL) {
  const prisma = criarPrisma(env.DATABASE_URL);
  const arquivo = new ArquivoPostgres(prisma);
  dependencias.arquivo = arquivo;
  verificacoes.banco = () => arquivo.verificar();
  encerrar.push(() => prisma.$disconnect());
}

const repositorio = new RepositorioProfissionaisMemoria(profissionaisIniciais());
const { sistema, fluxo } = criarSistema({
  ...dependencias,
  repositorio,
  adaptadores: adaptadoresDoAmbiente({ repositorio, rpc }, env),
});
sistema.adicionarObservador(new ObservadorMetricas(obs.registro, (evento) => sistema.estrategiaPara(evento.projeto).nome));

// A governança decide a estratégia global e os limites do cache; nível de log e amostragem valem para todos.
const aplicarEstado = seguirEstadoApi(obs.registro, sistema, cache);
if (transporte) await obs.seguirGovernanca(transporte, aplicarEstado);

const app = construirApp({ sistema, fluxo, verificacoes }, { loggerInstance: obs.logger }, obs.instrumentar);
rotasAdmin(app, instrumentacao, () => ({
  estrategiaGlobal: sistema.estrategiaGlobal?.nome ?? null,
  cache: { ...cache.configuracao, entradas: cache.tamanho, acertos: cache.acertos, falhas: cache.falhas },
  nivelLog: obs.logger.level,
  amostragemTraces: obs.amostragem.taxa,
}));

await app.listen({ host: '0.0.0.0', port: Number(env.PORT ?? 3000) });
encerrarAoReceberSinal(() => app.close(), ...encerrar, () => obs.encerrar());
