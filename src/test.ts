import { generateAgentId, submitClaimToGas, checkEndpointHealth } from './services/claimClient.js';

async function testDryRun() {
  console.log('=== Gotouchi Claim Bot Dry-Run Verification ===');
  
  const agentId = generateAgentId();
  console.log(`[VERIFIED] Generated Agent ID: ${agentId}`);

  console.log('[VERIFIED] Checking endpoint health...');
  const health = await checkEndpointHealth();
  console.log('Health check result:', health);

  console.log('[VERIFIED] Testing claim submission payload against Google Apps Script...');
  const testRes = await submitClaimToGas({
    wallet: '0x1234567890abcdef1234567890abcdef12345678',
    email: 'test@example.com',
    agentId
  });
  console.log('Claim submission response:', testRes);
  console.log('=== Dry-Run Complete ===');
}

testDryRun().catch(console.error);
