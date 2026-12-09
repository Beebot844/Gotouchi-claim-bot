import { fetch } from 'undici';

const SINK_URL = 'https://script.google.com/macros/s/AKfycbzZbR7Aid4kF3QzQOW11RAx1GiMuFYwyhvEd_RBQP42_hktTyqS3TH_dgi9AWzjdBo/exec';

const FOOD_SPECIALTIES = [
  'Takoyaki (Osaka)',
  'Tonkotsu Ramen (Fukuoka)',
  'Matcha Parfait (Kyoto)',
  'Wagyu Beef (Kobe)',
  'Miso Katsu (Nagoya)',
  'Soup Curry (Sapporo)'
];

export interface ClaimRequestOptions {
  wallet: string;
  email: string;
  agentId?: string;
  selectedFood?: string;
}

export interface ClaimResult {
  success: boolean;
  agentId: string;
  selectedFood: string;
  status?: number;
  data?: any;
  error?: string;
}

export function generateAgentId(): string {
  const hex = Math.random().toString(36).substring(2, 10);
  return `ag-${hex}`;
}

export function selectRandomFood(): string {
  return FOOD_SPECIALTIES[Math.floor(Math.random() * FOOD_SPECIALTIES.length)];
}

export async function submitClaimToGas(options: ClaimRequestOptions): Promise<ClaimResult> {
  const agentId = options.agentId || generateAgentId();
  const selectedFood = options.selectedFood || selectRandomFood();
  
  // Direct Google Apps Script payload format verified via live execution
  const payload = {
    wallet: options.wallet,
    email: options.email,
    agent_id: agentId,
    selected_food: selectedFood
  };

  try {
    const res = await fetch(SINK_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(payload)
    });

    const text = await res.text();
    let json: any;
    try {
      json = JSON.parse(text);
    } catch (e) {
      json = { raw: text };
    }

    if (res.status >= 200 && res.status < 300) {
      if (json && json.ok === true) {
        return { success: true, agentId, selectedFood, status: res.status, data: json };
      } else {
        return { success: false, agentId, selectedFood, status: res.status, data: json, error: json.error || 'Server returned ok: false' };
      }
    } else {
      return { success: false, agentId, selectedFood, status: res.status, data: json, error: `HTTP ${res.status}` };
    }
  } catch (err: any) {
    return { success: false, agentId, selectedFood, error: err.message || 'Network request failed' };
  }
}

export async function checkEndpointHealth(): Promise<{ healthy: boolean; status?: number; latencyMs?: number; error?: string }> {
  const start = Date.now();
  try {
    const res = await fetch(SINK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ wallet: '0x0000000000000000000000000000000000000000', email: 'health@example.com', selected_food: 'Tonkotsu Ramen (Fukuoka)' })
    });
    const latency = Date.now() - start;
    return { healthy: res.status < 500, status: res.status, latencyMs: latency };
  } catch (err: any) {
    return { healthy: false, error: err.message };
  }
}
