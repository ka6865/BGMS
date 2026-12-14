import { authorizeCollectionCronRequest } from '@/lib/pubg/collectionCronAuth';
import { runScheduledDiscoveryBatch } from '@/lib/pubg/scheduledDiscovery.server';
import { logDiscoveryFailures, logPubgCollectEvent } from '@/lib/pubg/collectionLog';

export const runtime = 'nodejs';
export const maxDuration = 60;

/** A fixed, bounded batch. Query parameters and request bodies cannot expand it. */
export async function POST(request: Request) {
  const headers = { 'Cache-Control': 'no-store' };
  if (!authorizeCollectionCronRequest(request)) {
    return Response.json({ ok: false, error: 'unauthorized' }, { status: 401, headers });
  }
  try {
    const summary = await runScheduledDiscoveryBatch();
    logDiscoveryFailures('/api/internal/pubg/collect', summary.failureCounts);
    return Response.json({ ok: true, ...summary }, { headers });
  } catch {
    logPubgCollectEvent('save_failed', { route: '/api/internal/pubg/collect', stage: 'discovery_batch' });
    // Do not expose keys, account identities, or upstream request details.
    return Response.json({ ok: false, error: 'pubg-collection-failed' }, { status: 503, headers });
  }
}
