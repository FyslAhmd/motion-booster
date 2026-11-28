import { prisma } from '@/lib/db/prisma';
import { cachedFetch } from '@/lib/meta/cache';

export const FX_RATE_BDT_PER_USD = 145;

export type ClientDatePreset =
  | 'today'
  | 'yesterday'
  | 'last_7d'
  | 'last_14d'
  | 'last_30d'
  | 'last_90d'
  | 'this_month'
  | 'last_month'
  | 'maximum'
  | 'custom';

export const VALID_CLIENT_DATE_PRESETS = new Set<ClientDatePreset>([
  'today',
  'yesterday',
  'last_7d',
  'last_14d',
  'last_30d',
  'last_90d',
  'this_month',
  'last_month',
  'maximum',
  'custom',
]);

// ───────────────────────────────────────────────
// Storage Resilience Guard
// ───────────────────────────────────────────────

let ensureStoragePromise: Promise<void> | null = null;

/**
 * Ensures the daily_spend_snapshots table exists even if a deployment started
 * before running Prisma migrations.
 */
export async function ensureDailySpendSnapshotsStorage(): Promise<void> {
  if (ensureStoragePromise) {
    await ensureStoragePromise;
    return;
  }

  ensureStoragePromise = (async () => {
    await prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS "daily_spend_snapshots" (
        "id" TEXT NOT NULL,
        "user_id" TEXT NOT NULL,
        "date_str" TEXT NOT NULL,
        "total_spend_usd" DECIMAL(14,2) NOT NULL,
        "total_spend_bdt" DECIMAL(14,2) NOT NULL,
        "total_reach" INTEGER NOT NULL DEFAULT 0,
        "total_impressions" INTEGER NOT NULL DEFAULT 0,
        "total_clicks" INTEGER NOT NULL DEFAULT 0,
        "campaigns" JSONB NOT NULL,
        "email_sent_at" TIMESTAMP(3),
        "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "daily_spend_snapshots_pkey" PRIMARY KEY ("id")
      );
    `);

    await prisma.$executeRawUnsafe(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conname = 'daily_spend_snapshots_user_id_fkey'
        ) THEN
          ALTER TABLE "daily_spend_snapshots"
            ADD CONSTRAINT "daily_spend_snapshots_user_id_fkey"
            FOREIGN KEY ("user_id") REFERENCES "users"("id")
            ON DELETE CASCADE ON UPDATE CASCADE;
        END IF;
      END
      $$;
    `);

    await prisma.$executeRawUnsafe(`
      CREATE UNIQUE INDEX IF NOT EXISTS "daily_spend_snapshots_user_id_date_str_key"
        ON "daily_spend_snapshots"("user_id", "date_str");
    `);

    await prisma.$executeRawUnsafe(`
      CREATE INDEX IF NOT EXISTS "daily_spend_snapshots_date_str_idx"
        ON "daily_spend_snapshots"("date_str");
    `);
  })().catch((err) => {
    ensureStoragePromise = null;
    throw err;
  });

  await ensureStoragePromise;
}

export interface DailySpendSnapshotRow {
  id: string;
  userId: string;
  dateStr: string;
  totalSpendUsd: number;
  totalSpendBdt: number;
  totalReach: number;
  totalImpressions: number;
  totalClicks: number;
  campaigns: unknown;
  emailSentAt: Date | null;
}

interface RawSnapshotDbRow {
  id: string;
  userId: string;
  dateStr: string;
  totalSpendUsd: unknown;
  totalSpendBdt: unknown;
  totalReach: number;
  totalImpressions: number;
  totalClicks: number;
  campaigns: unknown;
  emailSentAt: Date | null;
}

export async function findDailySpendSnapshot(
  userId: string,
  dateStr: string,
): Promise<DailySpendSnapshotRow | null> {
  await ensureDailySpendSnapshotsStorage();

  const rows = await prisma.$queryRaw<RawSnapshotDbRow[]>`
    SELECT
      id,
      user_id AS "userId",
      date_str AS "dateStr",
      total_spend_usd AS "totalSpendUsd",
      total_spend_bdt AS "totalSpendBdt",
      total_reach AS "totalReach",
      total_impressions AS "totalImpressions",
      total_clicks AS "totalClicks",
      campaigns,
      email_sent_at AS "emailSentAt"
    FROM daily_spend_snapshots
    WHERE user_id = ${userId} AND date_str = ${dateStr}
    LIMIT 1
  `;

  const row = rows[0];
  if (!row) return null;

  return {
    id: row.id,
    userId: row.userId,
    dateStr: row.dateStr,
    totalSpendUsd: Number(row.totalSpendUsd),
    totalSpendBdt: Number(row.totalSpendBdt),
    totalReach: Number(row.totalReach || 0),
    totalImpressions: Number(row.totalImpressions || 0),
    totalClicks: Number(row.totalClicks || 0),
    campaigns: row.campaigns,
    emailSentAt: row.emailSentAt ? new Date(row.emailSentAt) : null,
  };
}

export async function upsertDailySpendSnapshot(input: {
  userId: string;
  dateStr: string;
  totalSpendUsd: number;
  totalSpendBdt: number;
  totalReach: number;
  totalImpressions: number;
  totalClicks: number;
  campaigns: unknown;
  emailSentAt: Date | null;
}): Promise<void> {
  await ensureDailySpendSnapshotsStorage();

  const id = crypto.randomUUID();
  const campaignsJson = JSON.stringify(input.campaigns ?? []);

  await prisma.$executeRaw`
    INSERT INTO daily_spend_snapshots (
      id,
      user_id,
      date_str,
      total_spend_usd,
      total_spend_bdt,
      total_reach,
      total_impressions,
      total_clicks,
      campaigns,
      email_sent_at,
      created_at,
      updated_at
    )
    VALUES (
      ${id},
      ${input.userId},
      ${input.dateStr},
      ${input.totalSpendUsd}::numeric(14,2),
      ${input.totalSpendBdt}::numeric(14,2),
      ${input.totalReach}::integer,
      ${input.totalImpressions}::integer,
      ${input.totalClicks}::integer,
      ${campaignsJson}::jsonb,
      ${input.emailSentAt},
      NOW(),
      NOW()
    )
    ON CONFLICT (user_id, date_str)
    DO UPDATE SET
      total_spend_usd = EXCLUDED.total_spend_usd,
      total_spend_bdt = EXCLUDED.total_spend_bdt,
      total_reach = EXCLUDED.total_reach,
      total_impressions = EXCLUDED.total_impressions,
      total_clicks = EXCLUDED.total_clicks,
      campaigns = EXCLUDED.campaigns,
      email_sent_at = EXCLUDED.email_sent_at,
      updated_at = NOW()
  `;
}

export async function deleteDailySpendSnapshot(
  userId: string,
  dateStr: string,
): Promise<void> {
  await ensureDailySpendSnapshotsStorage();
  await prisma.$executeRaw`
    DELETE FROM daily_spend_snapshots
    WHERE user_id = ${userId} AND date_str = ${dateStr}
  `;
}

// ───────────────────────────────────────────────
// Dhaka Timezone & Preset Window Helpers
// ───────────────────────────────────────────────

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Returns today's calendar date string ("YYYY-MM-DD") in Asia/Dhaka (UTC+6).
 */
export function getDhakaTodayDateStr(baseDate = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Dhaka',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(baseDate);
}

/**
 * Shifts an ISO "YYYY-MM-DD" date string by offsetDays using pure UTC calendar math.
 */
export function shiftIsoDate(dateStr: string, offsetDays: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + offsetDays)).toISOString().slice(0, 10);
}

/**
 * Formats an ISO "YYYY-MM-DD" string into a long human-readable label without
 * applying local timezone shifts.
 */
export function formatDateStrLong(dateStr: string): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC',
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  }).format(new Date(Date.UTC(y, m - 1, d, 12, 0, 0)));
}

/**
 * Returns date information in Asia/Dhaka for offsetDays relative to today.
 */
export function getDhakaDateParts(
  offsetDays = 0,
  baseDate = new Date(),
): { dateStr: string; formatted: string } {
  const dateStr = shiftIsoDate(getDhakaTodayDateStr(baseDate), offsetDays);
  return {
    dateStr,
    formatted: formatDateStrLong(dateStr),
  };
}

/**
 * Resolves a Meta preset or custom date range to exact Asia/Dhaka calendar boundaries
 * matching Meta Marketing API's preset semantics. Returns null for `maximum`.
 */
export function resolvePresetDateWindow(
  preset: ClientDatePreset,
  customSince?: string,
  customUntil?: string,
  baseDate = new Date(),
): { since: string; until: string } | null {
  const today = getDhakaTodayDateStr(baseDate);
  const yesterday = shiftIsoDate(today, -1);
  const [y, m] = today.split('-').map(Number);

  switch (preset) {
    case 'today':
      return { since: today, until: today };
    case 'yesterday':
      return { since: yesterday, until: yesterday };
    case 'last_7d':
      return { since: shiftIsoDate(yesterday, -6), until: yesterday };
    case 'last_14d':
      return { since: shiftIsoDate(yesterday, -13), until: yesterday };
    case 'last_30d':
      return { since: shiftIsoDate(yesterday, -29), until: yesterday };
    case 'last_90d':
      return { since: shiftIsoDate(yesterday, -89), until: yesterday };
    case 'this_month':
      return { since: `${y}-${String(m).padStart(2, '0')}-01`, until: today };
    case 'last_month': {
      const firstDayPrev = new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 10);
      const lastDayPrev = new Date(Date.UTC(y, m - 1, 0)).toISOString().slice(0, 10);
      return { since: firstDayPrev, until: lastDayPrev };
    }
    case 'custom': {
      if (
        !customSince ||
        !customUntil ||
        !ISO_DATE_RE.test(customSince) ||
        !ISO_DATE_RE.test(customUntil) ||
        customSince > customUntil
      ) {
        throw new Error('Invalid custom date range');
      }
      return { since: customSince, until: customUntil };
    }
    case 'maximum':
      return null;
    default:
      return { since: shiftIsoDate(yesterday, -29), until: yesterday };
  }
}

/**
 * Enumerates every calendar date between since and until inclusive (capped at 3660 days).
 */
export function enumerateIsoDates(since: string, until: string): string[] {
  const dates: string[] = [];
  if (!ISO_DATE_RE.test(since) || !ISO_DATE_RE.test(until) || since > until) {
    return dates;
  }

  let current = since;
  for (let i = 0; i < 3660 && current <= until; i++) {
    dates.push(current);
    current = shiftIsoDate(current, 1);
  }
  return dates;
}

// ───────────────────────────────────────────────
// Integer-Cent Currency & Number Helpers
// ───────────────────────────────────────────────

export function usdToCents(raw: unknown): number {
  const n = Number.parseFloat(String(raw ?? '0'));
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

export function centsToUsd(cents: number): number {
  return Math.round(cents) / 100;
}

export function centsToBdt(cents: number): number {
  return Math.round(cents * FX_RATE_BDT_PER_USD) / 100;
}

export function toSafeInt(raw: unknown): number {
  const n = Number.parseInt(String(raw ?? '0'), 10);
  return Number.isFinite(n) ? n : 0;
}

// ───────────────────────────────────────────────
// Retry-Hardened Bulk Meta Graph API Fetchers
// ───────────────────────────────────────────────

const GRAPH_BASE = 'https://graph.facebook.com/v25.0';
const TRANSIENT_META_CODES = new Set([1, 2, 4, 17, 32, 613, 80004]);
const RETRY_BACKOFF_MS = [1000, 2500, 5000];
const MISSING_OBJECT_META_CODES = new Set([100, 803]);

interface MetaApiErrorShape {
  error?: {
    message?: string;
    type?: string;
    code?: number;
    is_transient?: boolean;
    fbtrace_id?: string;
  };
}

export class MetaApiError extends Error {
  metaCode?: number;
  httpStatus?: number;
  isTransient: boolean;

  constructor(
    message: string,
    opts: { metaCode?: number; httpStatus?: number; isTransient?: boolean } = {},
  ) {
    super(message);
    this.name = 'MetaApiError';
    this.metaCode = opts.metaCode;
    this.httpStatus = opts.httpStatus;
    this.isTransient = Boolean(opts.isTransient);
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function getMetaToken(): string {
  const token = process.env.META_ACCESS_TOKEN;
  if (!token) throw new Error('META_ACCESS_TOKEN is not configured');
  return token;
}

function isRetryableHttpStatus(status: number): boolean {
  return status === 429 || (status >= 500 && status <= 599);
}

/**
 * Performs a Meta Graph API GET request with retry + exponential backoff on
 * transient Meta error codes, HTTP 429/5xx, and network errors.
 */
export async function metaGetWithRetry<T = unknown>(
  path: string,
  params: Record<string, string> = {},
  maxAttempts = 3,
): Promise<T> {
  const token = getMetaToken();
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const url = new URL(`${GRAPH_BASE}${path}`);
    url.searchParams.set('access_token', token);
    for (const [k, v] of Object.entries(params)) {
      url.searchParams.set(k, v);
    }

    try {
      const res = await fetch(url.toString());
      let json: unknown = null;
      try {
        json = await res.json();
      } catch {
        if (!res.ok) {
          throw new MetaApiError(`Meta HTTP ${res.status}`, {
            httpStatus: res.status,
            isTransient: isRetryableHttpStatus(res.status),
          });
        }
        throw new MetaApiError('Invalid JSON response from Meta API', {
          httpStatus: res.status,
          isTransient: true,
        });
      }

      const apiErr = (json as MetaApiErrorShape)?.error;
      if (apiErr) {
        const code = typeof apiErr.code === 'number' ? apiErr.code : undefined;
        const isTransient =
          Boolean(apiErr.is_transient) ||
          (code !== undefined && TRANSIENT_META_CODES.has(code)) ||
          isRetryableHttpStatus(res.status);

        throw new MetaApiError(
          `Meta API ${code ?? res.status}: ${apiErr.message || 'Unknown error'}`,
          {
            metaCode: code,
            httpStatus: res.status,
            isTransient,
          },
        );
      }

      if (!res.ok) {
        throw new MetaApiError(`Meta HTTP ${res.status}`, {
          httpStatus: res.status,
          isTransient: isRetryableHttpStatus(res.status),
        });
      }

      return json as T;
    } catch (err) {
      lastError = err;
      const retryable =
        err instanceof MetaApiError
          ? err.isTransient
          : true; // Network / fetch errors are transient

      if (attempt < maxAttempts && retryable) {
        const delayMs = RETRY_BACKOFF_MS[attempt - 1] ?? 5000;
        await sleep(delayMs);
        continue;
      }

      throw err;
    }
  }

  throw lastError;
}

export interface CampaignNodeBasic {
  id: string;
  account_id?: string;
  name?: string;
  status?: string;
  effective_status?: string;
  configured_status?: string;
  stop_time?: string;
  start_time?: string;
  daily_budget?: string;
  lifetime_budget?: string;
  budget_remaining?: string;
  spend_cap?: string;
  objective?: string;
}

const CAMPAIGN_NODE_FIELDS = [
  'id',
  'account_id',
  'name',
  'status',
  'effective_status',
  'configured_status',
  'stop_time',
  'start_time',
  'daily_budget',
  'lifetime_budget',
  'budget_remaining',
  'spend_cap',
  'objective',
].join(',');

function chunkArray<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

export function normalizeActId(rawAccountId?: string | null): string | null {
  if (typeof rawAccountId !== 'string') return null;
  const trimmed = rawAccountId.trim();
  if (!trimmed) return null;
  return trimmed.startsWith('act_') ? trimmed : `act_${trimmed}`;
}

/**
 * Batch-fetches campaign metadata (including true account_id) for up to 50 IDs per request.
 * Falls back to per-ID queries only if Meta rejects a chunk with code 100/803 (missing/deleted object).
 */
export async function fetchCampaignNodesByIds(
  campaignIds: string[],
  opts: { bypassCache?: boolean } = {},
): Promise<Map<string, CampaignNodeBasic>> {
  const uniqueIds = Array.from(new Set(campaignIds.filter(Boolean)));
  const resultMap = new Map<string, CampaignNodeBasic>();
  if (uniqueIds.length === 0) return resultMap;

  const chunks = chunkArray(uniqueIds, 50);

  for (const chunk of chunks) {
    const fetchChunk = async (): Promise<Record<string, CampaignNodeBasic>> => {
      try {
        return await metaGetWithRetry<Record<string, CampaignNodeBasic>>('/', {
          ids: chunk.join(','),
          fields: CAMPAIGN_NODE_FIELDS,
        });
      } catch (err) {
        if (
          err instanceof MetaApiError &&
          err.metaCode !== undefined &&
          MISSING_OBJECT_META_CODES.has(err.metaCode)
        ) {
          const singleResults: Record<string, CampaignNodeBasic> = {};
          for (const id of chunk) {
            try {
              const node = await metaGetWithRetry<CampaignNodeBasic>(`/${id}`, {
                fields: CAMPAIGN_NODE_FIELDS,
              });
              if (node?.id) singleResults[node.id] = node;
            } catch (singleErr) {
              if (
                singleErr instanceof MetaApiError &&
                singleErr.metaCode !== undefined &&
                MISSING_OBJECT_META_CODES.has(singleErr.metaCode)
              ) {
                continue;
              }
              throw singleErr;
            }
          }
          return singleResults;
        }
        throw err;
      }
    };

    const cacheKey = `client-spend:nodes:${chunk.join(',')}`;
    const chunkMap = opts.bypassCache
      ? await fetchChunk()
      : await cachedFetch(cacheKey, fetchChunk, 2 * 60 * 1000);

    for (const [key, node] of Object.entries(chunkMap || {})) {
      if (node && typeof node === 'object') {
        const id = node.id || key;
        resultMap.set(id, { ...node, id });
      }
    }
  }

  return resultMap;
}

interface MetaPaginatedInsights<T> {
  data?: T[];
  paging?: {
    cursors?: { before?: string; after?: string };
    next?: string;
  };
}

/**
 * Fetches campaign-level insights filtered strictly to the given campaignIds
 * using Meta's `campaign.id IN [...]` filter and up to 50 pages per chunk.
 */
export async function fetchFilteredAccountCampaignInsights<T = Record<string, unknown>>(
  accountId: string,
  campaignIds: string[],
  opts: {
    fields: string;
    timeRange?: { since: string; until: string };
    datePreset?: string;
    timeIncrement?: string;
    bypassCache?: boolean;
  },
): Promise<T[]> {
  const actId = normalizeActId(accountId);
  if (!actId) return [];

  const uniqueIds = Array.from(new Set(campaignIds.filter(Boolean)));
  if (uniqueIds.length === 0) return [];

  const allowedSet = new Set(uniqueIds);
  const chunks = chunkArray(uniqueIds, 50);
  const allRows: T[] = [];

  for (const chunk of chunks) {
    const fetchChunkPages = async (): Promise<T[]> => {
      const rows: T[] = [];
      let after: string | undefined;
      const maxPages = 50;

      for (let page = 0; page < maxPages; page++) {
        const params: Record<string, string> = {
          fields: opts.fields,
          level: 'campaign',
          limit: '500',
          filtering: JSON.stringify([
            { field: 'campaign.id', operator: 'IN', value: chunk },
          ]),
        };

        if (opts.timeRange) {
          params.time_range = JSON.stringify(opts.timeRange);
        } else {
          params.date_preset = opts.datePreset || 'maximum';
        }

        if (opts.timeIncrement) {
          params.time_increment = opts.timeIncrement;
        }
        if (after) {
          params.after = after;
        }

        const res = await metaGetWithRetry<MetaPaginatedInsights<T>>(
          `/${actId}/insights`,
          params,
        );
        rows.push(...(res.data ?? []));

        if (!res.paging?.cursors?.after || !res.paging?.next) break;
        after = res.paging.cursors.after;
      }

      return rows;
    };

    const cacheKey = `client-spend:insights:${actId}:${chunk.join(',')}:${opts.fields}:${
      opts.timeRange ? `${opts.timeRange.since}_${opts.timeRange.until}` : opts.datePreset || 'maximum'
    }:${opts.timeIncrement || 'none'}`;

    const chunkRows = opts.bypassCache
      ? await fetchChunkPages()
      : await cachedFetch(cacheKey, fetchChunkPages, 2 * 60 * 1000);

    for (const row of chunkRows) {
      const cid = String((row as Record<string, unknown>)?.campaign_id ?? '');
      if (cid && allowedSet.has(cid)) {
        allRows.push(row);
      }
    }
  }

  return allRows;
}

// ───────────────────────────────────────────────
// Client Overview Insights Resolver
// ───────────────────────────────────────────────

export interface OverviewInsightRow {
  spend: string;
  reach: string;
  impressions: string;
  clicks?: string;
  ctr?: string;
  cpc?: string;
  cpm?: string;
  frequency?: string;
  date_start: string;
  date_stop: string;
}

export interface ClientOverviewInsightsResult {
  source: 'snapshot' | 'live';
  lifetimeSpendUsd: number;
  insights: OverviewInsightRow[];
  dailySpend: OverviewInsightRow[];
}

export async function getClientOverviewInsights(input: {
  userId: string;
  preset: ClientDatePreset;
  customSince?: string;
  customUntil?: string;
}): Promise<ClientOverviewInsightsResult> {
  const assignments = await prisma.metaAdAssignment.findMany({
    where: { userId: input.userId, metaObjectType: 'CAMPAIGN' },
    select: { metaObjectId: true, metaAccountId: true },
  });

  const assignmentByCampaign = new Map<string, string>();
  for (const row of assignments) {
    if (!row.metaObjectId || assignmentByCampaign.has(row.metaObjectId)) continue;
    assignmentByCampaign.set(row.metaObjectId, row.metaAccountId);
  }

  const campaignIds = Array.from(assignmentByCampaign.keys());
  if (campaignIds.length === 0) {
    return {
      source: 'live',
      lifetimeSpendUsd: 0,
      insights: [],
      dailySpend: [],
    };
  }

  const todayDhaka = getDhakaTodayDateStr();
  const dateWindow = resolvePresetDateWindow(
    input.preset,
    input.customSince,
    input.customUntil,
  );

  const nodesMap = await fetchCampaignNodesByIds(campaignIds);
  const groupedByAccount = new Map<string, string[]>();
  for (const cid of campaignIds) {
    const node = nodesMap.get(cid);
    const actId =
      normalizeActId(node?.account_id) ||
      normalizeActId(assignmentByCampaign.get(cid));
    if (!actId) continue;
    const list = groupedByAccount.get(actId) ?? [];
    list.push(cid);
    groupedByAccount.set(actId, list);
  }

  const accountEntries = Array.from(groupedByAccount.entries());

  const computeLifetimeSpendUsd = async (): Promise<number> => {
    const maxRowsByAcc = await Promise.all(
      accountEntries.map(([actId, ids]) =>
        fetchFilteredAccountCampaignInsights(actId, ids, {
          fields: 'campaign_id,spend',
          datePreset: 'maximum',
        }),
      ),
    );
    const totalCents = maxRowsByAcc
      .flat()
      .reduce((sum, r) => sum + usdToCents(r.spend), 0);
    return centsToUsd(totalCents);
  };

  // Use immutable emailed snapshot for single closed historical days (e.g. "Yesterday")
  if (
    dateWindow !== null &&
    dateWindow.since === dateWindow.until &&
    dateWindow.since < todayDhaka
  ) {
    const snapshot = await findDailySpendSnapshot(input.userId, dateWindow.since);

    if (snapshot && snapshot.emailSentAt !== null) {
      const spend = Number(snapshot.totalSpendUsd);
      const reach = snapshot.totalReach;
      const impressions = snapshot.totalImpressions;
      const clicks = snapshot.totalClicks;

      const ctr = impressions > 0 ? (clicks / impressions) * 100 : 0;
      const cpc = clicks > 0 ? spend / clicks : 0;
      const cpm = impressions > 0 ? (spend / impressions) * 1000 : 0;
      const frequency = reach > 0 ? impressions / reach : 0;
      const lifetimeSpendUsd = await computeLifetimeSpendUsd();

      return {
        source: 'snapshot',
        lifetimeSpendUsd,
        insights: [
          {
            spend: spend.toFixed(2),
            reach: String(reach),
            impressions: String(impressions),
            clicks: String(clicks),
            ctr: ctr.toFixed(2),
            cpc: cpc.toFixed(2),
            cpm: cpm.toFixed(2),
            frequency: frequency.toFixed(2),
            date_start: dateWindow.since,
            date_stop: dateWindow.until,
          },
        ],
        dailySpend: [
          {
            date_start: dateWindow.since,
            date_stop: dateWindow.until,
            spend: spend.toFixed(2),
            reach: String(reach),
            impressions: String(impressions),
          },
        ],
      };
    }
  }

  // Live calculation path (multi-day presets, today, maximum, or pre-email single day)
  const perAccountResults = await Promise.all(
    accountEntries.map(async ([actId, ids]) => {
      const [periodRows, dailyRows, maxRows] = await Promise.all([
        fetchFilteredAccountCampaignInsights(actId, ids, {
          fields: 'campaign_id,spend,impressions,clicks,reach,date_start,date_stop',
          timeRange: dateWindow ?? undefined,
          datePreset: dateWindow ? undefined : 'maximum',
        }),
        fetchFilteredAccountCampaignInsights(actId, ids, {
          fields: 'campaign_id,spend,impressions,reach,date_start,date_stop',
          timeRange: dateWindow ?? undefined,
          datePreset: dateWindow ? undefined : 'maximum',
          timeIncrement: '1',
        }),
        input.preset === 'maximum'
          ? Promise.resolve(null)
          : fetchFilteredAccountCampaignInsights(actId, ids, {
              fields: 'campaign_id,spend',
              datePreset: 'maximum',
            }),
      ]);

      return {
        periodRows,
        dailyRows,
        maxRows: maxRows ?? periodRows,
      };
    }),
  );

  const flatPeriodRows = perAccountResults.flatMap((entry) => entry.periodRows);
  const flatDailyRows = perAccountResults.flatMap((entry) => entry.dailyRows);
  const flatMaxRows = perAccountResults.flatMap((entry) => entry.maxRows);

  let periodSpendCents = 0;
  let reach = 0;
  let impressions = 0;
  let clicks = 0;

  for (const row of flatPeriodRows) {
    periodSpendCents += usdToCents(row.spend);
    reach += toSafeInt(row.reach);
    impressions += toSafeInt(row.impressions);
    clicks += toSafeInt(row.clicks);
  }

  const spend = centsToUsd(periodSpendCents);

  const dailyMap = new Map<
    string,
    { spendCents: number; reach: number; impressions: number }
  >();
  for (const row of flatDailyRows) {
    const key = String(row.date_start || '');
    if (!key) continue;
    const prev = dailyMap.get(key) ?? { spendCents: 0, reach: 0, impressions: 0 };
    dailyMap.set(key, {
      spendCents: prev.spendCents + usdToCents(row.spend),
      reach: prev.reach + toSafeInt(row.reach),
      impressions: prev.impressions + toSafeInt(row.impressions),
    });
  }

  const ctr = impressions > 0 ? (clicks / impressions) * 100 : 0;
  const cpc = clicks > 0 ? spend / clicks : 0;
  const cpm = impressions > 0 ? (spend / impressions) * 1000 : 0;
  const frequency = reach > 0 ? impressions / reach : 0;

  const insights: OverviewInsightRow[] =
    flatPeriodRows.length === 0
      ? []
      : [
          {
            spend: spend.toFixed(2),
            reach: String(reach),
            impressions: String(impressions),
            clicks: String(clicks),
            ctr: ctr.toFixed(2),
            cpc: cpc.toFixed(2),
            cpm: cpm.toFixed(2),
            frequency: frequency.toFixed(2),
            date_start: dateWindow?.since || String(flatPeriodRows[0]?.date_start || ''),
            date_stop:
              dateWindow?.until ||
              String(flatPeriodRows[flatPeriodRows.length - 1]?.date_stop || ''),
          },
        ];

  let chartDates: string[];
  if (dateWindow) {
    chartDates = enumerateIsoDates(dateWindow.since, dateWindow.until);
  } else {
    const sorted = flatDailyRows
      .map((r) => String(r.date_start || ''))
      .filter((d) => ISO_DATE_RE.test(d))
      .sort((a, b) => a.localeCompare(b));
    chartDates =
      sorted.length > 0
        ? enumerateIsoDates(sorted[0], sorted[sorted.length - 1])
        : [todayDhaka];
  }

  const dailySpend: OverviewInsightRow[] = chartDates.map((date) => {
    const val = dailyMap.get(date) ?? { spendCents: 0, reach: 0, impressions: 0 };
    return {
      date_start: date,
      date_stop: date,
      spend: centsToUsd(val.spendCents).toFixed(2),
      reach: String(val.reach),
      impressions: String(val.impressions),
    };
  });

  const lifetimeCents = flatMaxRows.reduce(
    (sum, row) => sum + usdToCents(row.spend),
    0,
  );

  return {
    source: 'live',
    lifetimeSpendUsd: centsToUsd(lifetimeCents),
    insights,
    dailySpend,
  };
}
