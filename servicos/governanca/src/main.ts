import 'dotenv/config';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { encerrarAoReceberSinal, exigirVariavel, iniciarObservabilidade, TransporteAmqp } from '@cinebridge/comum';
import { construirApp } from './app';
import { Auditoria } from './auditoria';
import { limiaresDoAmbiente } from './config';
import { ClienteDocker } from './docker';
import { ColetorContainers } from './estatisticas';
import { Governanca } from './Governanca';
import { LeitorMetricas } from './leituras';
import { ClienteLoki } from './loki';
import { ClientePrometheus } from './prometheus';
import { MedidorVolumes } from './volumes';

const env = process.env;
const obs = iniciarObservabilidade('cinebridge-governanca');
const limiares = limiaresDoAmbiente(env);
const intervaloMs = Number(env.INTERVALO_CICLO_S ?? 15) * 1000;
const dados = env.DADOS_DIR ?? 'dados';
await mkdir(dados, { recursive: true });

const docker = env.DOCKER_HABILITADO === 'false' ? undefined : new ClienteDocker(env.DOCKER_SOCKET, env.PROJETO_COMPOSE);
const coletor = docker && new ColetorContainers(docker, obs.registro);
const volumes = new MedidorVolumes({ logs: env.VOLUME_LOGS, traces: env.VOLUME_TRACES }, obs.registro);
const loki = env.LOKI_URL ? new ClienteLoki(env.LOKI_URL) : undefined;
const auditoria = new Auditoria(join(dados, 'auditoria.jsonl'), obs.logger, obs.registro);

const amqp = await TransporteAmqp.conectar({ url: exigirVariavel('RABBITMQ_URL'), log: (m) => obs.logger.info(m) });
const transporte = obs.rastrear(amqp);

const governanca = new Governanca({
  leitor: new LeitorMetricas(new ClientePrometheus(exigirVariavel('PROMETHEUS_URL')), limiares),
  transporte,
  orquestrador: docker,
  apagarLogs: loki && ((limite) => loki.apagarAnterioresA(limite)),
  volumes: () => volumes.ultimo,
  auditoria,
  limiares,
  logger: obs.logger,
  registro: obs.registro,
  arquivoEstado: join(dados, 'estado.json'),
});
await governanca.carregar();
obs.logger.info({ limiares, intervaloMs, docker: Boolean(docker) }, 'Governança iniciada');

const app = construirApp(
  governanca,
  auditoria,
  {
    rabbitmq: () => {
      if (!amqp.conectado()) throw new Error('desconectado');
    },
    ...(docker ? { docker: () => docker.versao() } : {}),
  },
  { loggerInstance: obs.logger },
  obs.instrumentar,
);
await app.listen({ host: '0.0.0.0', port: Number(env.PORT ?? 3004) });

/** Coleta (containers e volumes) e depois o ciclo das regras; um erro num ciclo não para os próximos. */
async function rodada() {
  await Promise.allSettled([coletor?.atualizar(), volumes.atualizar()]).then((r) =>
    r.forEach((x) => x.status === 'rejected' && obs.logger.warn({ err: x.reason }, 'Falha na coleta')),
  );
  await governanca.ciclo().catch((erro: unknown) => obs.logger.error({ err: erro }, 'Falha no ciclo da governança'));
}
await rodada();
const temporizador = setInterval(() => void rodada(), intervaloMs);

encerrarAoReceberSinal(
  async () => clearInterval(temporizador),
  () => app.close(),
  () => amqp.fechar(),
  () => obs.encerrar(),
);
