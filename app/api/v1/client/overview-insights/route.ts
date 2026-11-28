import { NextRequest, NextResponse } from 'next/server';
import { validateRequest } from '@/lib/auth/validate-request';
import {
  getClientOverviewInsights,
  VALID_CLIENT_DATE_PRESETS,
  type ClientDatePreset,
} from '@/lib/server/client-spend';

export async function GET(req: NextRequest) {
  try {
    const auth = await validateRequest(req);
    if (!auth) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized' },
        { status: 401 },
      );
    }

    const { searchParams } = new URL(req.url);
    const rawPreset = (searchParams.get('date_preset') || 'last_30d') as ClientDatePreset;

    if (!VALID_CLIENT_DATE_PRESETS.has(rawPreset)) {
      return NextResponse.json(
        { success: false, error: `Invalid date_preset: ${rawPreset}` },
        { status: 400 },
      );
    }

    const since = searchParams.get('since') || undefined;
    const until = searchParams.get('until') || undefined;

    if (rawPreset === 'custom' && (!since || !until)) {
      return NextResponse.json(
        { success: false, error: 'Both since and until are required for custom range' },
        { status: 400 },
      );
    }

    const requestedUserId = searchParams.get('user_id');
    const targetUserId =
      auth.role === 'ADMIN' && requestedUserId ? requestedUserId : auth.id;

    const data = await getClientOverviewInsights({
      userId: targetUserId,
      preset: rawPreset,
      customSince: since,
      customUntil: until,
    });

    return NextResponse.json(
      { success: true, data },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (err: unknown) {
    const message =
      err instanceof Error ? err.message : 'Failed to load overview insights';
    const status = message === 'Invalid custom date range' ? 400 : 500;
    return NextResponse.json({ success: false, error: message }, { status });
  }
}
