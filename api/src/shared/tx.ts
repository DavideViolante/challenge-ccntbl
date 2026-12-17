import mongoose, { type ClientSession } from 'mongoose';
import { eventBus, type DomainEvent } from './events';

/**
 * Runs `fn` in a Mongo transaction (retried automatically on transient errors such as write
 * conflicts) and publishes the collected domain events only after a successful commit.
 */
export async function runInTransaction<T>(
  fn: (session: ClientSession, emit: (event: DomainEvent) => void) => Promise<T>,
): Promise<T> {
  let events: DomainEvent[] = [];
  const result = await mongoose.connection.transaction(async (session) => {
    events = []; // the callback can run several times when the transaction is retried
    return fn(session, (event) => events.push(event));
  });
  events.forEach((event) => eventBus.publish(event));
  return result;
}
