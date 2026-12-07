import 'dotenv/config';
import { encerrarAoReceberSinal, exigirVariavel, iniciarObservabilidade, TransporteAmqp } from '@cinebridge/comum';
import { construirApp } from './app';
import { CaixaPostgres } from './CaixaPostgres';
import { iniciarConsumidores } from './consumidores';
import { Expedicao } from './Expedicao';
import { registrarMetricasNotificacoes } from './metricas';
import { criarPrisma } from './prisma';

// Primeiro a observabilidade: daqui em diante todo log sai em JSON, com o id do trace.
const obs = iniciarObservabilidade('cinebridge-notificacoes');
const prisma = criarPrisma(exigirVariavel('DATABASE_URL'));
const caixa = new CaixaPostgres(prisma);
const expedicao = new Expedicao(caixa, undefined, {
  probabilidadeFalha: Number(process.env.PROBABILIDADE_FALHA_ENTREGA ?? 0),
  registrar: registrarMetricasNotificacoes(obs.registro),
});

const amqp = await TransporteAmqp.conectar({ url: exigirVariavel('RABBITMQ_URL'), log: (m) => obs.logger.info(m) });
const transporte = obs.rastrear(amqp);
await iniciarConsumidores(transporte, caixa, expedicao);
await obs.seguirGovernanca(transporte);

const app = construirApp(
  caixa,
  {
    banco: () => caixa.verificar(),
    rabbitmq: () => {
      if (!transporte.conectado()) throw new Error('desconectado');
    },
  },
  { loggerInstance: obs.logger },
  obs.instrumentar,
);
await app.listen({ host: '0.0.0.0', port: Number(process.env.PORT ?? 3003) });

encerrarAoReceberSinal(
  () => app.close(),
  () => transporte.fechar(),
  () => prisma.$disconnect(),
  () => obs.encerrar(),
);
