import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { isObject, Settings } from './config';
import { imouSign } from './imou-signature';

export class ImouError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

@Injectable()
export class ImouClient {
  private token?: { value: string; expiresAt: number };
  private refreshing?: Promise<string>;
  private retryTokenAt = 0;

  constructor(private readonly settings: Settings) {}

  async accessToken(): Promise<string> {
    if (this.token && this.token.expiresAt > Date.now()) return this.token.value;
    if (this.retryTokenAt > Date.now()) throw new ImouError('token-unavailable');
    this.refreshing ??= this.refreshToken().finally(() => { this.refreshing = undefined; });
    return this.refreshing;
  }

  private async refreshToken(): Promise<string> {
    try {
      const data = await this.request('accessToken', {});
      const { accessToken, expireTime } = data;
      const duration = Number(expireTime);
      if (typeof accessToken !== 'string' || !accessToken || !Number.isFinite(duration) || duration <= 0) {
        throw new ImouError('invalid-token-response');
      }
      this.token = { value: accessToken, expiresAt: Date.now() + Math.max(0, duration - 60) * 1000 };
      return accessToken;
    } catch (error) {
      this.retryTokenAt = Date.now() + 3000;
      throw error;
    }
  }

  async capture(token: string, deviceId: string, channelId: string): Promise<string> {
    try {
      const { url } = await this.request('setDeviceSnapEnhanced', { token, deviceId, channelId });
      if (typeof url !== 'string' || !url) throw new ImouError('missing-image-url');
      return url;
    } catch (error) {
      if (error instanceof ImouError && error.code === 'TK1002' && this.token?.value === token) {
        this.token = undefined;
      }
      throw error;
    }
  }

  private async request(method: 'accessToken' | 'setDeviceSnapEnhanced', params: Record<string, string>) {
    const time = Math.floor(Date.now() / 1000);
    const nonce = randomUUID();
    const { apiOrigin, appId, appSecret } = this.settings;
    const response = await fetch(new URL(`/openapi/${method}`, apiOrigin), {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        system: { ver: '1.0', appId, time, nonce, sign: imouSign(appSecret, time, nonce) },
        id: randomUUID(),
        params,
      }),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new ImouError(`api-http-${response.status}`);
    }
    const body: unknown = await response.json();
    if (!isObject(body) || !isObject(body.result)) throw new ImouError('invalid-api-response');
    const { code, data } = body.result;
    if (code !== '0' && code !== 0) {
      throw new ImouError(typeof code === 'string' && /^(?:DV|TK|OP|SN|SUB)\d{4}$/.test(code) ? code : 'api-rejected');
    }
    if (!isObject(data)) throw new ImouError('invalid-api-response');
    return data;
  }
}
