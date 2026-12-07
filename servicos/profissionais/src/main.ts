import 'dotenv/config';
import { encerrarAoReceberSinal, exigirVariavel, iniciarObservabilidade, TransporteAmqp } from '@cinebridge/comum';
import { construirApp } from './app';
import { CadastroPostgres } from './CadastroPostgres';
import { servidorConsultas } from './consultas';
import { registrarMetricasProfissionais } from './metricas';
import { criarPrisma } from './prisma';

// Primeiro a observabilidade: daqui em diante todo log sai em JSON, com o id do trace.
const obs = iniciarObservabilidade('cinebridge-profissionais');
const prisma = criarPrisma(exigirVariavel('DATABASE_URL'));
const cadastro = new CadastroPostgres(prisma);
registrarMetricasProfissionais(obs.registro, cadastro);

const amqp = await TransporteAmqp.conectar({ url: exigirVariavel('RABBITMQ_URL'), log: (m) => obs.logger.info(m) });
const transporte = obs.rastrear(amqp);
await servidorConsultas(transporte, cadastro).iniciar();
await obs.seguirGovernanca(transporte);

const app = construirApp(
  cadastro,
  {
    banco: () => cadastro.verificar(),
    rabbitmq: () => {
      if (!transporte.conectado()) throw new Error('desconectado');
    },
  },
  { loggerInstance: obs.logger },
  obs.instrumentar,
);
await app.listen({ host: '0.0.0.0', port: Number(process.env.PORT ?? 3001) });

encerrarAoReceberSinal(
  () => app.close(),
  () => transporte.fechar(),
  () => prisma.$disconnect(),
  () => obs.encerrar(),
);
