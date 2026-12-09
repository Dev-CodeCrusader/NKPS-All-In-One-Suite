import type { HandlerRegistry } from '../registry';
import { ping } from './ping';

/** Every handler this build knows. Later milestones add their own line here (print.pdf, whatsapp.send, ...). */
export function registerBuiltInHandlers(registry: HandlerRegistry): HandlerRegistry {
  return registry.register('ping', ping);
}
