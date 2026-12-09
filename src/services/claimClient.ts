import { fetch, ProxyAgent } from 'undici';

const SINK_URL = 'https://script.google.com/macros/s/AKfycbzZbR7Aid4kF3QzQOW11RAx1GiMuFYwyhvEd_RBQP42_hktTyqS3TH_dgi9AWzjdBo/exec';

function fetchWithTimeout(url: string, options: any = {}): Promise<any> {
  return fetch(url, {
    ...options,
    signal: AbortSignal.timeout(15000)
  });
}

export interface ClaimRequestOptions {
  wallet: string;
  email: string;
  agentId?: string;
  selectedFoods?: string[];
  profileRole?: string;
}

export interface ClaimResult {
  success: boolean;
  agentId: string;
  foods: string[];
  profile: string;
  status?: number;
  data?: any;
  error?: string;
}

export interface ProxyExitIpResult {
  enabled: boolean;
  ok: boolean;
  ip?: string;
  country?: string;
  countryCode?: string;
  isp?: string;
  latencyMs: number;
  error?: string;
}

export function generateAgentId(): string {
  const hex = Math.random().toString(36).substring(2, 10);
  return `ag-${hex}`;
}

export const ROUND_1_CHOICES = [
  { id: 'hakata-ramen', name: 'Hakata ramen', place: 'Fukuoka', note: 'pork bone broth' },
  { id: 'sanuki-udon', name: 'Sanuki udon', place: 'Kagawa', note: 'chewy wheat noodles' }
];

export const ROUND_2_CHOICES = [
  { id: 'gyutan', name: 'Gyutan', place: 'Sendai', note: 'grilled beef tongue' },
  { id: 'hiroshima-okonomiyaki', name: 'Hiroshima okonomiyaki', place: 'Hiroshima', note: 'layered savory pancake' }
];

export const ROUND_3_CHOICES = [
  { id: 'matcha-parfait', name: 'Uji matcha parfait', place: 'Kyoto', note: 'ceremonial green tea dessert' },
  { id: 'takoyaki', name: 'Takoyaki', place: 'Osaka', note: 'octopus fritter balls' }
];

export const PROFILES = [
  { id: 'Student', name: 'Student' },
  { id: 'Working', name: 'Working' },
  { id: 'Something else', name: 'Something else' }
];

function selectRandomFoodPair(choices: Array<{ id: string; name: string; place: string; note: string }>) {
  const idx = Math.floor(Math.random() * choices.length);
  return choices[idx];
}

function selectRandomProfile() {
  const idx = Math.floor(Math.random() * PROFILES.length);
  return PROFILES[idx];
}

const ANDROID_UA = 'Mozilla/5.0 (Linux; Android 14; SM-S928B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.1 Mobile Safari/537.36';
const PH_HEADERS = {
  'Content-Type': 'application/json',
  'User-Agent': ANDROID_UA,
  'Accept-Language': 'en-PH,en;q=0.9,tl;q=0.8'
};

function getDispatcher(): { dispatcher?: ProxyAgent; sessionId?: string } {
  const proxyUrl = process.env.PROXY_URL?.trim();
  if (!proxyUrl) return {};

  const sessionId = Math.random().toString(36).substring(2, 12);
  const resolvedUrl = proxyUrl.includes('{SESSION}')
    ? proxyUrl.replace(/\{SESSION\}/g, sessionId)
    : proxyUrl;

  try {
    const dispatcher = new ProxyAgent({
      uri: resolvedUrl,
      connectTimeout: 10000
    });
    return { dispatcher, sessionId };
  } catch (err) {
    return {};
  }
}

async function sendTelemetryStepWithDispatcher(
  agentId: string,
  stepNumber: number,
  stepData: any,
  dispatcher?: ProxyAgent
): Promise<void> {
  const url = `${SINK_URL}?agent_id=${encodeURIComponent(agentId)}&step=${stepNumber}`;
  const options: any = {
    method: 'POST',
    headers: PH_HEADERS,
    body: JSON.stringify(stepData),
    redirect: 'follow'
  };
  if (dispatcher) {
    options.dispatcher = dispatcher;
  }
  await fetchWithTimeout(url, options);
}

export async function submitClaim(wallet: string, email: string): Promise<ClaimResult> {
  const agentId = generateAgentId();
  const round1 = selectRandomFoodPair(ROUND_1_CHOICES);
  const round2 = selectRandomFoodPair(ROUND_2_CHOICES);
  const round3 = selectRandomFoodPair(ROUND_3_CHOICES);
  const profile = selectRandomProfile();

  const foods = [round1.name, round2.name, round3.name];
  const { dispatcher, sessionId } = getDispatcher();
  const strictProxy = process.env.PROXY_STRICT === 'true';

  try {
    // Attempt claim via sticky proxy dispatcher
    try {
      await sendTelemetryStepWithDispatcher(agentId, 1, { choice: round1.id, food: round1.name, place: round1.place }, dispatcher);
      await sendTelemetryStepWithDispatcher(agentId, 2, { choice: round2.id, food: round2.name, place: round2.place }, dispatcher);
      await sendTelemetryStepWithDispatcher(agentId, 3, { choice: round3.id, food: round3.name, place: round3.place }, dispatcher);
      await sendTelemetryStepWithDispatcher(agentId, 4, { role: profile.id, profile: profile.name }, dispatcher);

      const sinkOpts: any = {
        method: 'POST',
        headers: PH_HEADERS,
        body: JSON.stringify({ wallet, email, agent_id: agentId }),
        redirect: 'follow'
      };
      if (dispatcher) sinkOpts.dispatcher = dispatcher;

      const res: any = await fetchWithTimeout(SINK_URL, sinkOpts);
      const data = (await res.json().catch(() => ({}))) as any;
      const success = res.ok && data?.ok === true;

      console.log(JSON.stringify({
        event: 'CLAIM_SUBMISSION',
        agentId,
        foods,
        profile: profile.name,
        status: res.status,
        success,
        response: data
      }));

      return {
        success,
        agentId,
        foods,
        profile: profile.name,
        status: res.status,
        data,
        error: success ? undefined : (data?.error || `HTTP ${res.status}`)
      };
    } catch (proxyErr: any) {
      if (strictProxy || !dispatcher) {
        throw proxyErr;
      }
      // Fallback to direct fetch if proxy fails and strict is not true
      await sendTelemetryStepWithDispatcher(agentId, 1, { choice: round1.id, food: round1.name, place: round1.place }, undefined);
      await sendTelemetryStepWithDispatcher(agentId, 2, { choice: round2.id, food: round2.name, place: round2.place }, undefined);
      await sendTelemetryStepWithDispatcher(agentId, 3, { choice: round3.id, food: round3.name, place: round3.place }, undefined);
      await sendTelemetryStepWithDispatcher(agentId, 4, { role: profile.id, profile: profile.name }, undefined);

      const res: any = await fetchWithTimeout(SINK_URL, {
        method: 'POST',
        headers: PH_HEADERS,
        body: JSON.stringify({ wallet, email, agent_id: agentId }),
        redirect: 'follow'
      });
      const data = (await res.json().catch(() => ({}))) as any;
      const success = res.ok && data?.ok === true;

      console.log(JSON.stringify({
        event: 'CLAIM_SUBMISSION_FALLBACK',
        agentId,
        foods,
        profile: profile.name,
        status: res.status,
        success,
        response: data
      }));

      return {
        success,
        agentId,
        foods,
        profile: profile.name,
        status: res.status,
        data,
        error: success ? undefined : (data?.error || `HTTP ${res.status}`)
      };
    }
  } catch (err: any) {
    return {
      success: false,
      agentId,
      foods,
      profile: profile.name,
      error: err.message
    };
  } finally {
    if (dispatcher) {
      await dispatcher.close().catch(() => {});
    }
  }
}

export async function checkEndpointHealth(): Promise<{ healthy: boolean; status?: number; latencyMs?: number; error?: string }> {
  const start = Date.now();
  try {
    const res: any = await fetchWithTimeout(SINK_URL, { method: 'HEAD', redirect: 'follow' });
    const latency = Date.now() - start;
    return { healthy: res.status < 500, status: res.status, latencyMs: latency };
  } catch (err: any) {
    return { healthy: false, error: err.message };
  }
}

export async function checkProxyExitIp(): Promise<ProxyExitIpResult> {
  const proxyUrl = process.env.PROXY_URL?.trim();
  const start = Date.now();
  if (!proxyUrl) {
    return {
      enabled: false,
      ok: false,
      latencyMs: 0,
      error: 'PROXY_URL not configured'
    };
  }

  const sessionId = Math.random().toString(36).substring(2, 12);
  const resolvedUrl = proxyUrl.includes('{SESSION}')
    ? proxyUrl.replace(/\{SESSION\}/g, sessionId)
    : proxyUrl;

  let dispatcher: ProxyAgent | undefined;
  try {
    dispatcher = new ProxyAgent({
      uri: resolvedUrl,
      connectTimeout: 10000
    });

    const res: any = await fetch('https://ipwho.is/', {
      headers: {
        'User-Agent': ANDROID_UA,
        'Accept-Language': 'en-PH,en;q=0.9,tl;q=0.8'
      },
      dispatcher,
      signal: AbortSignal.timeout(10000)
    });

    const latencyMs = Date.now() - start;
    if (!res.ok) {
      return {
        enabled: true,
        ok: false,
        latencyMs,
        error: `HTTP ${res.status}`
      };
    }

    const json = (await res.json().catch(() => ({}))) as any;
    if (!json.success) {
      return {
        enabled: true,
        ok: false,
        latencyMs,
        error: json.message || 'ipwho.is query failed'
      };
    }

    return {
      enabled: true,
      ok: true,
      ip: json.ip,
      country: json.country,
      countryCode: json.country_code,
      isp: json.connection?.isp || json.isp,
      latencyMs
    };
  } catch (err: any) {
    return {
      enabled: true,
      ok: false,
      latencyMs: Date.now() - start,
      error: err.message
    };
  } finally {
    if (dispatcher) {
      await dispatcher.close().catch(() => {});
    }
  }
}
