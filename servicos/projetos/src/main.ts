import 'dotenv/config';
import {
  encerrarAoReceberSinal,
  exigirVariavel,
  FILAS,
  iniciarObservabilidade,
  PublicadorEventos,
  TransporteAmqp,
} from '@cinebridge/comum';
import { construirApp } from './app';
import { servidorConsultas } from './consultas';
import { GestaoProjetos } from './GestaoProjetos';
import { registrarMetricasProjetos } from './metricas';
import { criarPrisma } from './prisma';
import { RepositorioPostgres } from './RepositorioPostgres';

// Primeiro a observabilidade: daqui em diante todo log sai em JSON, com o id do trace.
const obs = iniciarObservabilidade('cinebridge-projetos');
const prisma = criarPrisma(exigirVariavel('DATABASE_URL'));
const repositorio = new RepositorioPostgres(prisma);
const medidas = registrarMetricasProjetos(obs.registro, repositorio, Number(process.env.TAXA_PLATAFORMA ?? 0.1));

const amqp = await TransporteAmqp.conectar({ url: exigirVariavel('RABBITMQ_URL'), log: (m) => obs.logger.info(m) });
const transporte = obs.rastrear(amqp);
const eventos = await new PublicadorEventos(transporte, FILAS.eventosProjetos, 'cinebridge-projetos').iniciar();
const gestao = new GestaoProjetos(repositorio, (tipo, dados) => eventos.publicar(tipo, dados), medidas);
await servidorConsultas(transporte, gestao).iniciar();
await obs.seguirGovernanca(transporte);

const app = construirApp(
  gestao,
  {
    banco: () => gestao.verificar(),
    rabbitmq: () => {
      if (!transporte.conectado()) throw new Error('desconectado');
    },
  },
  { loggerInstance: obs.logger },
  obs.instrumentar,
);
await app.listen({ host: '0.0.0.0', port: Number(process.env.PORT ?? 3002) });

encerrarAoReceberSinal(
  () => app.close(),
  () => transporte.fechar(),
  () => prisma.$disconnect(),
  () => obs.encerrar(),
);
