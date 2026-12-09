import { fetch } from 'undici';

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

export function generateAgentId(): string {
  const hex = Math.random().toString(36).substring(2, 10);
  return `ag-${hex}`;
}

export const ROUND_1_CHOICES = [
  { id: 'hakata-ramen', name: 'Hakata ramen', place: 'Fukuoka', note: 'pork bone broth' },
  { id: 'sanuki-udon', name: 'Sanuki udon', place: 'Kagawa', note: 'thick wheat noodles' }
];

export const ROUND_2_CHOICES = [
  { id: 'gyutan', name: 'Gyutan', place: 'Miyagi', note: 'grilled beef tongue' },
  { id: 'miso-katsu', name: 'Miso katsu', place: 'Aichi', note: 'miso-glazed pork cutlet' }
];

export const ROUND_3_CHOICES = [
  { id: 'takoyaki', name: 'Takoyaki', place: 'Osaka', note: 'octopus balls' },
  { id: 'okonomiyaki', name: 'Okonomiyaki', place: 'Hiroshima', note: 'savory pancake' }
];

export const PROFILE_ROLES = [
  { id: 'student', name: 'Student' },
  { id: 'working', name: 'Working' },
  { id: 'other', name: 'Something else' }
];

export function selectRandomFoodPair(roundChoices: readonly { id: string; name: string; place: string; note: string }[]): { id: string; name: string; place: string; note: string } {
  return roundChoices[Math.floor(Math.random() * roundChoices.length)];
}

export function selectRandomProfile(): { id: string; name: string } {
  return PROFILE_ROLES[Math.floor(Math.random() * PROFILE_ROLES.length)];
}

async function sendTelemetryStep(agentId: string, step: number, payload: Record<string, any>): Promise<{ ok: boolean; status?: number }> {
  try {
    const res: any = await fetchWithTimeout(SINK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agent_id: agentId, step, ...payload }),
      redirect: 'follow'
    });
    return { ok: res.ok, status: res.status };
  } catch {
    return { ok: false };
  }
}

export async function submitClaim(wallet: string, email: string): Promise<ClaimResult> {
  const agentId = generateAgentId();

  const round1 = selectRandomFoodPair(ROUND_1_CHOICES);
  const round2 = selectRandomFoodPair(ROUND_2_CHOICES);
  const round3 = selectRandomFoodPair(ROUND_3_CHOICES);
  const profile = selectRandomProfile();

  const foods = [round1.name, round2.name, round3.name];

  await sendTelemetryStep(agentId, 1, { choice: round1.id, food: round1.name, place: round1.place });
  await sendTelemetryStep(agentId, 2, { choice: round2.id, food: round2.name, place: round2.place });
  await sendTelemetryStep(agentId, 3, { choice: round3.id, food: round3.name, place: round3.place });
  await sendTelemetryStep(agentId, 4, { role: profile.id, profile: profile.name });

  try {
    const res: any = await fetchWithTimeout(SINK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ wallet, email, agent_id: agentId }),
      redirect: 'follow'
    });

    const data = (await res.json().catch(() => ({}))) as any;
    const success = res.ok && data?.ok === true;

    return {
      success,
      agentId,
      foods,
      profile: profile.name,
      status: res.status,
      data,
      error: success ? undefined : (data?.error || `HTTP ${res.status}`)
    };
  } catch (err: any) {
    return {
      success: false,
      agentId,
      foods,
      profile: profile.name,
      error: err.message
    };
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