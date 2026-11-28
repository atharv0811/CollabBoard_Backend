import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { RealtimeError } from './realtime.errors.js';

export async function parseDto<T extends object>(
  type: new () => T,
  raw: unknown,
): Promise<T> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new RealtimeError('INVALID_PAYLOAD', 'Payload must be an object');
  }

  const instance = plainToInstance(type, raw);
  const errors = await validate(instance, {
    whitelist: true,
    forbidNonWhitelisted: true,
  });

  if (errors.length > 0) {
    const first = Object.values(errors[0]?.constraints ?? {})[0];
    throw new RealtimeError('INVALID_PAYLOAD', first ?? 'Invalid payload');
  }

  return instance;
}
