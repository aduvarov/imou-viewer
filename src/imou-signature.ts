import { createHash, createHmac } from 'node:crypto';

export function imouSign(secret: string, time: number, nonce: string): string {
  const password = createHash('sha256').update(secret).digest('hex');
  const source = `time:${time},nonce:${nonce},appSecret:${secret}`;
  return createHmac('sha256', password).update(source).digest('base64');
}
