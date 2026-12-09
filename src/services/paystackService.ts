import { fetch } from 'undici';

const PAYSTACK_SECRET_KEY = (process.env.PAYSTACK_SECRET_KEY || process.env.PAYSTACK_KEY || '').trim();
const PRICE_NGN = parseInt(process.env.PRICE_NGN || '500', 10);

function fetchWithTimeout(url: string, options: any = {}): Promise<any> {
  return fetch(url, {
    ...options,
    signal: AbortSignal.timeout(15000)
  });
}

export async function initializePaystackTransaction(email: string, telegramId: number): Promise<{ authorization_url?: string; reference?: string; error?: string }> {
  if (!PAYSTACK_SECRET_KEY) {
    return { error: 'PAYSTACK_SECRET_KEY (or PAYSTACK_KEY) is not configured in environment variables.' };
  }

  const amountKobo = PRICE_NGN * 100;
  const reference = `gotouchi_${telegramId}_${Date.now()}`;

  try {
    const res: any = await fetchWithTimeout('https://api.paystack.co/transaction/initialize', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${PAYSTACK_SECRET_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        email: (email && email.includes('@') && email.endsWith('.com')) ? email : `tg.${telegramId}@gmail.com`,
        amount: amountKobo,
        reference,
        callback_url: 'https://t.me/' + (process.env.BOT_USERNAME || 'GotouchiClaimBot'),
        metadata: {
          telegram_id: telegramId,
          custom_fields: [
            { display_name: 'Telegram ID', variable_name: 'telegram_id', value: telegramId }
          ]
        }
      })
    });

    const data = (await res.json()) as any;
    if (res.status === 200 && data.status && data.data && data.data.authorization_url) {
      return {
        authorization_url: data.data.authorization_url,
        reference
      };
    } else {
      const errReason = data.message || `Paystack API returned status ${res.status}`;
      return { error: errReason };
    }
  } catch (err: any) {
    return { error: err.message || 'Network error initializing Paystack' };
  }
}

export async function verifyPaystackTransaction(reference: string): Promise<{ success: boolean; email?: string; amount?: number; error?: string }> {
  if (!PAYSTACK_SECRET_KEY) {
    return { success: false, error: 'PAYSTACK_SECRET_KEY (or PAYSTACK_KEY) is not configured.' };
  }

  try {
    const res: any = await fetchWithTimeout(`https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`, {
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${PAYSTACK_SECRET_KEY}`
      }
    });

    const data = (await res.json()) as any;
    if (res.status === 200 && data.status && data.data && data.data.status === 'success') {
      return {
        success: true,
        email: data.data.customer?.email,
        amount: data.data.amount / 100
      };
    } else {
      return { success: false, error: data.message || `Transaction not successful (status: ${data.data?.status || 'unknown'})` };
    }
  } catch (err: any) {
    return { success: false, error: err.message || 'Network error verifying Paystack transaction' };
  }
}
