import { controllerPeerGate } from '../pairing/controllers';
import { computerId } from '../mesh/identity/computer';
import { readProviderModelCatalog } from '../provider-model-catalog';
import { TaskActivityPublisher, type ActivityPublisherOptions } from './publisher';
export { TaskActivityPublisher } from './publisher';
export { taskActivityLimits, taskActivitySnapshot } from './presentation';
export { activitySubscription } from './subscription';

export function startTaskActivities(options: Omit<ActivityPublisherOptions, 'peerAllowed'>): () => void {
  const publisher = new TaskActivityPublisher({...options, peerAllowed: controllerPeerGate(options.config),
    usage: options.usage ?? (() => readProviderModelCatalog(computerId()).accountUsage ?? [])});
  const timer = setInterval(() => void publisher.tick(), 15_000);
  timer.unref();
  void publisher.tick();
  return () => { clearInterval(timer); publisher.close(); };
}
