import { EventEmitter } from 'node:events';
import { logger } from './logger';

export interface DomainEvent {
  readonly type: string;
}

type Handler<E extends DomainEvent> = (event: E) => void | Promise<void>;

/**
 * Minimal in-process domain event bus. Handlers must only enqueue idempotent
 * jobs (never do the real work inline) so a failure cannot break the publisher.
 */
class EventBus {
  private readonly emitter = new EventEmitter();

  subscribe<E extends DomainEvent>(type: E['type'], handler: Handler<E>) {
    this.emitter.on(type, (event: E) => {
      Promise.resolve()
        .then(() => handler(event))
        .catch((err) => logger.error({ err, eventType: type }, 'event handler failed'));
    });
  }

  publish<E extends DomainEvent>(event: E) {
    this.emitter.emit(event.type, event);
  }

  clear() {
    this.emitter.removeAllListeners();
  }
}

export const eventBus = new EventBus();
