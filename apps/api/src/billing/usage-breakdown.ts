import type { UnpricedUsage } from "@rakazo/adapters";
import { modelListCost, USAGE_TOKEN_BUCKETS } from "@rakazo/adapters";
import type {
  Actor,
  UsageBreakdown,
  UsageBreakdownInput,
  UsageTotalField,
} from "@rakazo/contracts";
import { MediaModelRoleSchema } from "@rakazo/contracts";
import { validTimezoneOrUtc, wallClock, zonedDateTime } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { Prisma, runAsSystem } from "@rakazo/db";

/**
 * Images and videos made on a member's own key. They count no tokens, and one without a known cost
 * leaves the cost total to the others, so neither makes a total incomplete.
 */
export const MEDIA_OPERATION_KINDS = [...MediaModelRoleSchema.options];
const DAY_MS = 86_400_000;
const isMedia = Prisma.sql`u."operationKind" IN (${Prisma.join(MEDIA_OPERATION_KINDS)})`;

/** The totals summed straight from usage rows; the API cost is priced from them per model. */
export const SUMMED_FIELDS = [
  "inputTokens",
  "outputTokens",
  "totalTokens",
  "costUsd",
] as const satisfies readonly UsageTotalField[];

/** A model's API cost: its calls' own costs, plus the calls without one at its list price. */
export function withApiCost<
  T extends {
    provider: string;
    model: string;
    costUsd: number | null;
    incomplete: UsageTotalField[];
  },
>(group: T, unpriced: UnpricedUsage | undefined) {
  const listed = !unpriced?.calls
    ? { usd: 0, complete: true }
    : // Calls with no token counts at all leave nothing to price.
      USAGE_TOKEN_BUCKETS.some((bucket) => unpriced.counted[bucket] > 0)
      ? modelListCost(group.provider, group.model, unpriced)
      : null;
  return {
    ...group,
    // With nothing to estimate, the cost stays as the calls reported it, null included.
    apiCostUsd:
      listed === null || !unpriced?.calls ? group.costUsd : (group.costUsd ?? 0) + listed.usd,
    apiCostEstimated: (listed?.usd ?? 0) > 0,
    incomplete: listed?.complete ? group.incomplete : [...group.incomplete, "apiCostUsd" as const],
  };
}

/** The models' API costs added up; null only when there are models and none has one. */
export function withTotalApiCost<T extends { incomplete: UsageTotalField[] }>(
  totals: T,
  models: readonly {
    apiCostUsd: number | null;
    apiCostEstimated: boolean;
    incomplete: readonly UsageTotalField[];
  }[],
) {
  const known = models.flatMap((model) => (model.apiCostUsd === null ? [] : [model.apiCostUsd]));
  return {
    ...totals,
    apiCostUsd: models.length && !known.length ? null : known.reduce((sum, cost) => sum + cost, 0),
    apiCostEstimated: models.some((model) => model.apiCostEstimated),
    incomplete: models.some((model) => model.incomplete.includes("apiCostUsd"))
      ? [...totals.incomplete, "apiCostUsd" as const]
      : totals.incomplete,
  };
}

type Measures = {
  modelCalls: number | null;
  inputTokens: number | null;
  inputComplete: boolean | null;
  outputTokens: number | null;
  outputComplete: boolean | null;
  totalTokens: number | null;
  totalComplete: boolean | null;
  costUsd: number | null;
  costComplete: boolean | null;
};
type Totals = Measures & { runs: number };
type Unpriced = {
  provider: string;
  model: string;
  unpricedCalls: number;
  unpricedInputCounted: number;
  unpricedOutputCounted: number;
  unpricedCacheReadCounted: number;
  unpricedCacheWriteCounted: number;
  unpricedInput: number;
  unpricedOutput: number;
  unpricedCacheRead: number;
  unpricedCacheWrite: number;
};
type BreakdownRow = {
  totals: Totals;
  models: (Totals & Unpriced & { cachedTokens: number | null; cachedComplete: boolean | null })[];
  days: (Measures & Unpriced & { day: number })[];
  bots: (Totals & { botId: string; name: string | null; deleted: boolean })[];
  modelOptions: { provider: string; model: string }[];
  routines: (Totals & { routineId: string | null; name: string | null; botName: string | null })[];
};

const nextDay = (day: string) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10);

// Each total sums the calls that report it, and names the ones that leave calls out, as floors.
// A measured sum with nothing in it is a group of media only, which has no such figure; a point
// on the chart counts that as nothing.
const totalsOf = (row: Measures, nothing: 0 | null = null) => {
  const complete = {
    inputTokens: row.inputComplete,
    outputTokens: row.outputComplete,
    totalTokens: row.totalComplete,
    costUsd: row.costComplete,
  };
  const sum = (value: number | null, measured: boolean | null) =>
    value ?? (measured ? nothing : null);
  return {
    modelCalls: row.modelCalls ?? 0,
    inputTokens: sum(row.inputTokens, row.inputComplete),
    outputTokens: sum(row.outputTokens, row.outputComplete),
    totalTokens: sum(row.totalTokens, row.totalComplete),
    costUsd: sum(row.costUsd, row.costComplete),
    incomplete: SUMMED_FIELDS.filter((field) => complete[field] === false),
  };
};

const unpricedOf = (row: Unpriced): UnpricedUsage => ({
  calls: row.unpricedCalls,
  counted: {
    inputTokens: row.unpricedInputCounted,
    outputTokens: row.unpricedOutputCounted,
    cacheReadTokens: row.unpricedCacheReadCounted,
    cacheWriteTokens: row.unpricedCacheWriteCounted,
  },
  tokens: {
    inputTokens: row.unpricedInput,
    outputTokens: row.unpricedOutput,
    cacheReadTokens: row.unpricedCacheRead,
    cacheWriteTokens: row.unpricedCacheWrite,
  },
});

/**
 * The member's own usage in every Space they belong to, or in the one `input.spaceId` names.
 * Days are cut in JavaScript and handed to the query as instants, so the database never needs
 * to know the member's timezone, whose name it may not recognise.
 */
export function readUsageBreakdown(
  prisma: PrismaClient,
  actor: Pick<Actor, "userId">,
  input: UsageBreakdownInput,
): Promise<UsageBreakdown> {
  // Every statement below is limited to the member's own rows in Spaces they belong to.
  return runAsSystem("a member's usage across their Spaces", async () => {
    const memberships = await prisma.spaceMember.findMany({
      where: { userId: actor.userId, ...(input.spaceId ? { spaceId: input.spaceId } : {}) },
      select: { spaceId: true },
    });
    return breakdown(
      prisma,
      actor.userId,
      memberships.map((membership) => membership.spaceId),
      input,
    );
  });
}

async function breakdown(
  prisma: PrismaClient,
  userId: string,
  spaceIds: string[],
  input: UsageBreakdownInput,
): Promise<UsageBreakdown> {
  const inSpaces = Prisma.sql`ANY(${spaceIds}::text[])`;
  const now = new Date();
  const member = await prisma.user.findUnique({
    where: { id: userId },
    select: { timezone: true },
  });
  const timezone = validTimezoneOrUtc(member?.timezone ?? "UTC");
  const localDay = (at: Date) => wallClock(at, timezone).slice(0, 10);
  const lastDay = localDay(now);

  const owned = Prisma.sql`u."spaceId" = ${inSpaces} AND u."userId" = ${userId} AND u."fundingSource" = 'customer'`;
  const selection = Prisma.sql`
    ${input.provider ? Prisma.sql`AND u.provider = ${input.provider}` : Prisma.empty}
    ${input.model ? Prisma.sql`AND u.model = ${input.model}` : Prisma.empty}
    ${input.botId ? Prisma.sql`AND u."botId" = ${input.botId}` : Prisma.empty}
  `;

  let firstDay = lastDay;
  if (input.range === "all") {
    const [first] = await prisma.$queryRaw<{ at: Date | null }[]>(Prisma.sql`
      SELECT MIN(u."createdAt") AS at FROM usage_records u
      WHERE ${owned} AND u."createdAt" <= ${now}::timestamp(3) ${selection}
    `);
    if (first?.at) firstDay = localDay(first.at);
  } else {
    const days = input.range === "today" ? 1 : input.range === "7d" ? 7 : 30;
    firstDay = new Date(Date.parse(`${lastDay}T00:00:00Z`) - (days - 1) * DAY_MS)
      .toISOString()
      .slice(0, 10);
  }
  const days: string[] = [];
  for (let day = firstDay; day <= lastDay; day = nextDay(day)) days.push(day);
  const dayStarts = days.map((day) => zonedDateTime(day, timezone)!.toISOString());
  const since =
    input.range === "all"
      ? Prisma.empty
      : Prisma.sql`AND u."createdAt" >= ${dayStarts[0]}::timestamp(3)`;

  const runs = Prisma.sql`COUNT(DISTINCT u."runId")::int AS runs`;
  const measures = Prisma.sql`
    SUM(u."modelCalls")::double precision AS "modelCalls",
    SUM(u."inputTokens") AS "inputTokens",
    BOOL_AND(u."inputComplete") AS "inputComplete",
    SUM(u."outputTokens") AS "outputTokens",
    BOOL_AND(u."outputComplete") AS "outputComplete",
    SUM(u."totalTokens") AS "totalTokens",
    BOOL_AND(u."totalComplete") AS "totalComplete",
    SUM(u."costUsd") AS "costUsd",
    BOOL_AND(u."costComplete") AS "costComplete"
  `;
  // A model's calls without a cost of their own, for pricing at its list rates.
  const unpriced = Prisma.sql`
    SUM(u."unpricedCalls")::double precision AS "unpricedCalls",
    SUM(u."unpricedInputCounted")::double precision AS "unpricedInputCounted",
    SUM(u."unpricedOutputCounted")::double precision AS "unpricedOutputCounted",
    SUM(u."unpricedCacheReadCounted")::double precision AS "unpricedCacheReadCounted",
    SUM(u."unpricedCacheWriteCounted")::double precision AS "unpricedCacheWriteCounted",
    SUM(u."unpricedInput")::double precision AS "unpricedInput",
    SUM(u."unpricedOutput")::double precision AS "unpricedOutput",
    SUM(u."unpricedCacheRead")::double precision AS "unpricedCacheRead",
    SUM(u."unpricedCacheWrite")::double precision AS "unpricedCacheWrite"
  `;
  const unpricedCall = Prisma.sql`u."costUsd" IS NULL AND NOT (${isMedia})`;
  const largestFirst = Prisma.sql`COALESCE(t."totalTokens", 0) DESC, t."modelCalls" DESC`;

  // One statement reads one snapshot, and its single pass over the member's calls folds them
  // into one row per run, day, model and bot before every section sums those.
  const [row] = await prisma.$queryRaw<BreakdownRow[]>(Prisma.sql`
    WITH RECURSIVE calls AS (
      SELECT COALESCE(u."parentRunId", u."runId") AS "runId",
        width_bucket(u."createdAt", ${dayStarts}::timestamp(3)[]) AS day,
        u.provider, u.model, u."botId",
        COUNT(*) AS "modelCalls",
        SUM(u."inputTokens")::double precision AS "inputTokens",
        BOOL_AND(u."inputTokens" IS NOT NULL OR ${isMedia}) AS "inputComplete",
        SUM(u."outputTokens")::double precision AS "outputTokens",
        BOOL_AND(u."outputTokens" IS NOT NULL OR ${isMedia}) AS "outputComplete",
        SUM(u."totalTokens")::double precision AS "totalTokens",
        BOOL_AND(u."totalTokens" IS NOT NULL OR ${isMedia}) AS "totalComplete",
        SUM(u."costUsd")::double precision AS "costUsd",
        BOOL_AND(u."costUsd" IS NOT NULL OR ${isMedia}) AS "costComplete",
        SUM(u."cacheReadTokens")::double precision AS "cachedTokens",
        -- Rows from before cache reads were measured hold a zero and no total, so a zero counts
        -- as measured only where the row's total is; any other count was measured.
        BOOL_AND(COALESCE(u."cacheReadTokens" > 0 OR (u."cacheReadTokens" = 0 AND u."totalTokens" IS NOT NULL), false) OR ${isMedia}) AS "cachedComplete",
        COUNT(*) FILTER (WHERE ${unpricedCall}) AS "unpricedCalls",
        COUNT(u."inputTokens") FILTER (WHERE ${unpricedCall}) AS "unpricedInputCounted",
        COUNT(u."outputTokens") FILTER (WHERE ${unpricedCall}) AS "unpricedOutputCounted",
        COUNT(u."cacheReadTokens") FILTER (WHERE ${unpricedCall}) AS "unpricedCacheReadCounted",
        COUNT(u."cacheWriteTokens") FILTER (WHERE ${unpricedCall}) AS "unpricedCacheWriteCounted",
        COALESCE(SUM(u."inputTokens") FILTER (WHERE ${unpricedCall}), 0) AS "unpricedInput",
        COALESCE(SUM(u."outputTokens") FILTER (WHERE ${unpricedCall}), 0) AS "unpricedOutput",
        COALESCE(SUM(u."cacheReadTokens") FILTER (WHERE ${unpricedCall}), 0) AS "unpricedCacheRead",
        COALESCE(SUM(u."cacheWriteTokens") FILTER (WHERE ${unpricedCall}), 0) AS "unpricedCacheWrite"
      FROM usage_records u
      WHERE ${owned} AND u."createdAt" <= ${now}::timestamp(3) ${since}
      GROUP BY 1, 2, 3, 4, 5
    ), selected AS (
      SELECT * FROM calls u WHERE true ${selection}
    ), by_run AS (
      SELECT u."runId", ${measures} FROM selected u GROUP BY 1
    ), chain AS (
      SELECT u."runId", r."routineId", r."delegatedFromRunId", 0 AS depth
      FROM by_run u
      JOIN runs r ON r.id = u."runId" AND r."spaceId" = ${inSpaces} AND r."userId" = ${userId}
      UNION ALL
      SELECT chain."runId", r."routineId", r."delegatedFromRunId", chain.depth + 1
      FROM chain
      JOIN runs r ON r.id = chain."delegatedFromRunId" AND r."spaceId" = ${inSpaces} AND r."userId" = ${userId}
      WHERE chain."routineId" IS NULL AND chain.depth < 16
    )
    SELECT
      (SELECT row_to_json(t) FROM (SELECT ${runs}, ${measures} FROM selected u) t) AS totals,
      (SELECT COALESCE(json_agg(t ORDER BY ${largestFirst}), '[]') FROM (
        SELECT u.provider, u.model, ${runs}, ${measures}, ${unpriced},
          SUM(u."cachedTokens") AS "cachedTokens", BOOL_AND(u."cachedComplete") AS "cachedComplete"
        FROM selected u GROUP BY u.provider, u.model
      ) t) AS models,
      -- Each day comes split by model, since list prices are per model.
      (SELECT COALESCE(json_agg(t), '[]') FROM (
        SELECT u.day, u.provider, u.model, ${measures}, ${unpriced}
        FROM selected u GROUP BY u.day, u.provider, u.model
      ) t) AS days,
      -- The selectors list everything used in the range, so any bot/model pair stays selectable.
      (SELECT COALESCE(json_agg(t ORDER BY ${largestFirst}), '[]') FROM (
        SELECT u."botId", COALESCE(b.name, bd.name) AS name, (b.id IS NULL) AS deleted, ${runs}, ${measures}
        FROM calls u
        LEFT JOIN bots b ON b.id = u."botId"
        LEFT JOIN bot_deletions bd ON bd.id = u."botId"
        WHERE u."botId" IS NOT NULL
        GROUP BY u."botId", b.id, b.name, bd.name
      ) t) AS bots,
      (SELECT COALESCE(json_agg(json_build_object('provider', t.provider, 'model', t.model) ORDER BY ${largestFirst}), '[]') FROM (
        SELECT u.provider, u.model, SUM(u."totalTokens") AS "totalTokens", SUM(u."modelCalls") AS "modelCalls"
        FROM calls u GROUP BY u.provider, u.model
      ) t) AS "modelOptions",
      (SELECT COALESCE(json_agg(t ORDER BY t."routineId" IS NULL, ${largestFirst}, t."routineId"), '[]') FROM (
        SELECT ro.id AS "routineId", ro.name, b.name AS "botName", COUNT(u."runId")::int AS runs, ${measures}
        FROM by_run u
        LEFT JOIN chain c ON c."runId" = u."runId" AND c."routineId" IS NOT NULL
        LEFT JOIN routines ro ON ro.id = c."routineId" AND ro."spaceId" = ${inSpaces}
        LEFT JOIN bots b ON b.id = ro."botId" AND b."spaceId" = ${inSpaces}
        GROUP BY ro.id, ro.name, b.name
      ) t) AS routines
  `);
  if (!row) throw new Error("usage breakdown returned no row");

  const totals = row.totals.modelCalls
    ? { runs: row.totals.runs, ...totalsOf(row.totals) }
    : {
        runs: 0,
        modelCalls: 0,
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        costUsd: 0,
        incomplete: [],
      };

  type Point = {
    modelCalls: number;
    inputTokens: number | null;
    outputTokens: number | null;
    totalTokens: number | null;
    costUsd: number | null;
    apiCostUsd: number | null;
    apiCostEstimated: boolean;
    incomplete: UsageTotalField[];
  };
  const modelTotals = (model: Measures & Unpriced, nothing: 0 | null = null) => ({
    provider: model.provider,
    model: model.model,
    ...totalsOf(model, nothing),
  });
  // A figure no call reported adds nothing, so a sum stays known while any part of it is.
  const add = (a: number | null, b: number | null) => (a == null ? b : b == null ? a : a + b);
  const merge = (a: Point, b: Point): Point => ({
    modelCalls: a.modelCalls + b.modelCalls,
    inputTokens: add(a.inputTokens, b.inputTokens),
    outputTokens: add(a.outputTokens, b.outputTokens),
    totalTokens: add(a.totalTokens, b.totalTokens),
    costUsd: add(a.costUsd, b.costUsd),
    apiCostUsd: add(a.apiCostUsd, b.apiCostUsd),
    apiCostEstimated: a.apiCostEstimated || b.apiCostEstimated,
    incomplete: [...new Set([...a.incomplete, ...b.incomplete])],
  });
  const points = new Map<string, Point>();
  for (const dayRow of row.days) {
    const day = days[dayRow.day - 1]!;
    const {
      provider: _provider,
      model: _model,
      ...point
    } = withApiCost(modelTotals(dayRow, 0), unpricedOf(dayRow));
    const previous = points.get(day);
    points.set(day, previous ? merge(previous, point) : point);
  }
  const overTimeUnit =
    input.range === "all" && Date.parse(lastDay) - Date.parse(firstDay) > 60 * DAY_MS
      ? "month"
      : "day";
  const empty: Point = {
    modelCalls: 0,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    costUsd: 0,
    apiCostUsd: 0,
    apiCostEstimated: false,
    incomplete: [],
  };
  const overTime: ({ date: string } & Point)[] = [];
  // Every day or month in the range gets a point, so quiet stretches show as gaps.
  for (const day of row.days.length > 0 ? days : []) {
    const date = overTimeUnit === "month" ? `${day.slice(0, 7)}-01` : day;
    const point = points.get(day);
    const last = overTime.at(-1);
    if (last?.date !== date) {
      overTime.push({ date, ...(point ?? empty) });
      continue;
    }
    // A quiet day adds nothing, so a month whose calls lack a figure still reads unknown.
    if (!point) continue;
    overTime[overTime.length - 1] = {
      date,
      ...(last.modelCalls === 0 ? point : merge(last, point)),
    };
  }

  const models = row.models.map((model) =>
    withApiCost(
      {
        ...modelTotals(model),
        cachedTokens: model.cachedComplete ? model.cachedTokens : null,
      },
      unpricedOf(model),
    ),
  );

  return {
    range: input.range,
    totals: withTotalApiCost(totals, models),
    modelOptions: row.modelOptions,
    models,
    routines: row.routines.map((routine) => ({
      id: routine.routineId,
      name: routine.name,
      botName: routine.botName,
      runs: routine.runs,
      ...totalsOf(routine),
    })),
    overTimeUnit,
    overTime,
    bots: row.bots.map((bot) => ({
      id: bot.botId,
      name: bot.name,
      deleted: bot.deleted,
      runs: bot.runs,
      ...totalsOf(bot),
    })),
  };
}
