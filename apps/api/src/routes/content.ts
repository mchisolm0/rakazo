import { planLimitsReader, readMemberPlanLimits, resolveBotWorkspacePath } from "@rakazo/adapters";
import type { ExportManifest, UsageRecord } from "@rakazo/contracts";
import { attachmentMaxBytes, resolveBotAvatarSet } from "@rakazo/contracts";
import { AttachmentValidationError, ClientError } from "@rakazo/core";
import { IsolationError, LISTED_ARTIFACT, parseComputerMode } from "@rakazo/db";
import { requireIdentityConfirmation } from "../auth/identity-confirmation.js";
import {
  MEDIA_OPERATION_KINDS,
  readUsageBreakdown,
  SUMMED_FIELDS,
  withApiCost,
  withTotalApiCost,
} from "../billing/usage-breakdown.js";
import {
  createOwnedArtifact,
  deleteArtifactFamily,
  getOwnedArtifact,
  getSpaceArtifact,
  getSpaceArtifactById,
  listArtifactVersions,
  listSpaceArtifacts,
} from "../content/artifacts.js";
import { querySpaceSearch } from "../content/search.js";
import { listSpaceRuns } from "../threads/runs.js";
import { loadAllMessages } from "../threads/thread-message-pages.js";
import type { RouterContext } from "./context.js";

const EXPORT_MESSAGE_PAGE_SIZE = 500;

export function contentRoutes(ctx: RouterContext) {
  const { deps, repos, favicons, groupRepos, authed, refreshExpiredCredential } = ctx;
  return {
    artifacts: {
      list: authed.artifacts.list.handler(async ({ context, input }) => {
        await repos.getBot(context.actor, input.botId);
        const rows = await deps.prisma.artifact.findMany({
          where: {
            botId: input.botId,
            groupId: null,
            spaceId: context.actor.spaceId,
            ...LISTED_ARTIFACT,
          },
        });
        return rows.map((row) => ({
          id: row.id,
          botId: row.botId,
          groupId: row.groupId,
          runId: row.runId,
          name: row.name,
          description: row.description,
          mimeType: row.mimeType,
          size: row.size,
          version: row.version,
          createdAt: row.createdAt.toISOString(),
        }));
      }),
      listSpace: authed.artifacts.listSpace.handler(async ({ context, input }) => {
        if (input.botId) await repos.getBot(context.actor, input.botId);
        return listSpaceArtifacts(deps, context.actor, input);
      }),
      listVersions: authed.artifacts.listVersions.handler(async ({ context, input }) => {
        return listArtifactVersions(deps, context.actor, input);
      }),
      create: authed.artifacts.create.handler(async ({ context, input }) => {
        const botId = input.botId
          ? (await repos.getBot(context.actor, input.botId)).id
          : (await groupRepos.getGroupTarget(context.actor, input.groupId!)).members[0]?.bot.id;
        if (!botId) throw new IsolationError();
        try {
          return await createOwnedArtifact(
            { ...deps, maxUploadSizeBytes: attachmentMaxBytes(deps.env) },
            context.actor,
            { ...input, botId },
          );
        } catch (error) {
          if (error instanceof AttachmentValidationError) {
            throw new ClientError("BAD_REQUEST", error.message);
          }
          throw error;
        }
      }),
      get: authed.artifacts.get.handler(async ({ context, input }) => {
        if (input.groupId) {
          const group = await groupRepos.getGroupTarget(context.actor, input.groupId);
          const contextBotId = group.members[0]?.bot.id;
          if (!contextBotId) throw new IsolationError();
          return getSpaceArtifact(deps, context.actor, {
            artifactId: input.artifactId,
            groupId: input.groupId,
            contextBotId,
          });
        }
        await repos.getBot(context.actor, input.botId!);
        try {
          return await getOwnedArtifact(deps, context.actor, {
            botId: input.botId!,
            artifactId: input.artifactId,
          });
        } catch (error) {
          if (error instanceof IsolationError) throw error;
          throw error;
        }
      }),
      getById: authed.artifacts.getById.handler(async ({ context, input }) => {
        return getSpaceArtifactById(deps, context.actor, input);
      }),
      remove: authed.artifacts.remove.handler(async ({ context, input }) => {
        return deleteArtifactFamily(deps, context.actor, { familyId: input.artifactId });
      }),
    },
    usage: {
      list: authed.usage.list.handler(async ({ context }) => {
        const rows = await deps.prisma.usageRecord.findMany({
          where: {
            spaceId: context.actor.spaceId,
            userId: context.actor.userId,
            fundingSource: "customer",
          },
          orderBy: { createdAt: "desc" },
          take: 100,
        });
        return rows.map((row) => ({
          id: row.id,
          botId: row.botId,
          runId: row.runId,
          provider: row.provider,
          model: row.model,
          inputTokens: row.inputTokens,
          outputTokens: row.outputTokens,
          cacheReadTokens: row.cacheReadTokens,
          cacheWriteTokens: row.cacheWriteTokens,
          cacheWrite1hTokens: row.cacheWrite1hTokens,
          reasoningTokens: row.reasoningTokens,
          totalTokens: row.totalTokens,
          costUsd: row.costUsd,
          costSource: row.costSource,
          pricingVersion: row.pricingVersion,
          usageSource: row.usageSource,
          callId: row.callId,
          operationId: row.operationId,
          operationKind: row.operationKind as UsageRecord["operationKind"],
          parentRunId: row.parentRunId,
          agentId: row.agentId,
          createdAt: row.createdAt.toISOString(),
        }));
      }),
      limits: authed.usage.limits.handler(({ context }) =>
        readMemberPlanLimits(
          deps.prisma,
          deps.secrets,
          context.actor.userId,
          deps.planLimits ?? planLimitsReader,
          (secretId, provider) => refreshExpiredCredential(context.actor, secretId, provider),
        ),
      ),
      summary: authed.usage.summary.handler(async ({ context }) => {
        const where = {
          spaceId: context.actor.spaceId,
          userId: context.actor.userId,
          fundingSource: "customer",
        };
        const sums = {
          inputTokens: true,
          outputTokens: true,
          totalTokens: true,
          costUsd: true,
        } as const satisfies Record<(typeof SUMMED_FIELDS)[number], true>;
        const counts = { _all: true, ...sums } as const;
        const [result, modelGroups, unpricedGroups, runGroups, mediaGroups] = await Promise.all([
          deps.prisma.usageRecord.aggregate({ where, _sum: sums, _count: counts }),
          deps.prisma.usageRecord.groupBy({
            by: ["provider", "model"],
            where,
            _sum: sums,
            _count: counts,
          }),
          deps.prisma.usageRecord.groupBy({
            by: ["provider", "model"],
            where: { ...where, costUsd: null, operationKind: { notIn: MEDIA_OPERATION_KINDS } },
            _sum: {
              inputTokens: true,
              outputTokens: true,
              cacheReadTokens: true,
              cacheWriteTokens: true,
            },
            _count: {
              _all: true,
              inputTokens: true,
              outputTokens: true,
              cacheReadTokens: true,
              cacheWriteTokens: true,
            },
          }),
          deps.prisma.usageRecord.groupBy({ by: ["runId", "parentRunId"], where }),
          deps.prisma.usageRecord.groupBy({
            by: ["provider", "model"],
            where: { ...where, operationKind: { in: MEDIA_OPERATION_KINDS } },
            _count: { _all: true, costUsd: true },
          }),
        ]);
        const unpriced = new Map(
          unpricedGroups.map((group) => [
            JSON.stringify([group.provider, group.model]),
            {
              calls: group._count._all,
              counted: group._count,
              tokens: {
                inputTokens: group._sum.inputTokens ?? 0,
                outputTokens: group._sum.outputTokens ?? 0,
                cacheReadTokens: group._sum.cacheReadTokens ?? 0,
                cacheWriteTokens: group._sum.cacheWriteTokens ?? 0,
              },
            },
          ]),
        );
        // Media counts no tokens, and one without a known cost leaves the cost total to the others.
        const mediaCalls = (group?: { provider: string; model: string }) =>
          mediaGroups
            .filter(
              (row) => !group || (row.provider === group.provider && row.model === group.model),
            )
            .reduce(
              (total, row) => ({
                all: total.all + row._count._all,
                unpriced: total.unpriced + row._count._all - row._count.costUsd,
              }),
              { all: 0, unpriced: 0 },
            );
        const runs = new Set(runGroups.map((row) => row.parentRunId ?? row.runId).filter(Boolean))
          .size;
        // A total that skips rows without a count understates, so it says which ones do.
        const knownSums = (
          group: {
            _sum: Record<keyof typeof sums, number | null>;
            _count: Record<keyof typeof counts, number>;
          },
          media: { all: number; unpriced: number },
        ) => ({
          ...group._sum,
          modelCalls: group._count._all,
          incomplete: SUMMED_FIELDS.filter(
            (field) =>
              group._count[field] + (field === "costUsd" ? media.unpriced : media.all) <
              group._count._all,
          ),
        });
        const models = modelGroups
          .map((group) =>
            withApiCost(
              {
                provider: group.provider,
                model: group.model,
                ...knownSums(group, mediaCalls(group)),
              },
              unpriced.get(JSON.stringify([group.provider, group.model])),
            ),
          )
          .sort(
            (a, b) => (b.totalTokens ?? 0) - (a.totalTokens ?? 0) || b.modelCalls - a.modelCalls,
          );
        return { ...withTotalApiCost(knownSums(result, mediaCalls()), models), runs, models };
      }),
      breakdown: authed.usage.breakdown.handler(({ context, input }) =>
        readUsageBreakdown(deps.prisma, context.actor, input),
      ),
    },
    export: {
      bot: authed.export.bot.handler(async ({ context, input }) => {
        const bot = await repos.getBot(context.actor, input.botId);
        if (!bot.thread || !bot.computer) throw new IsolationError();
        const homeKey = bot.computer.homeKey;
        const computerMode = parseComputerMode(bot.computer.scope);
        const exportContext = {
          operationId: "export",
          traceId: "export",
          spaceId: context.actor.spaceId,
          userId: context.actor.userId,
          signal: new AbortController().signal,
        };
        const [memory, routines, files, history] = await Promise.all([
          deps.prisma.memoryDocument.findMany({
            where: { botId: input.botId, spaceId: context.actor.spaceId },
          }),
          deps.prisma.routine.findMany({
            where: { botId: input.botId, spaceId: context.actor.spaceId },
          }),
          (async () => {
            const exported: ExportManifest["files"] = [];
            const directory = resolveBotWorkspacePath(computerMode, bot.id, "");
            // Root dotfiles contain computer state rather than portable bot files.
            for await (const file of deps.home.exportHome(homeKey, exportContext, {
              directory,
              skipHidden: true,
            })) {
              exported.push(exportFile(file.path, file.content));
            }
            return exported;
          })(),
          loadAllMessages(deps.prisma, bot.thread.id, EXPORT_MESSAGE_PAGE_SIZE),
        ]);
        return {
          version: 1 as const,
          exportedAt: new Date().toISOString(),
          bot: {
            name: bot.name,
            description: bot.description,
            instructions: bot.instructions,
            color: bot.color,
            avatarSet: resolveBotAvatarSet(bot.avatarSet),
          },
          memory: memory.map((m) => ({ path: m.path, content: m.content })),
          routines: routines.map((r) => ({
            name: r.name,
            prompt: r.prompt,
            crons: r.crons,
            timezone: r.timezone,
          })),
          files,
          history,
        };
      }),
      accountToken: authed.export.accountToken.handler(async ({ context }) => {
        await requireIdentityConfirmation(deps.auth, context);
        return { token: await deps.auth.issueAccountExportToken(context.actor.userId) };
      }),
    },
    search: {
      query: authed.search.query.handler(async ({ context, input }) => ({
        hits: await querySpaceSearch(deps.prisma, context.actor, input.q, context.signal),
      })),
    },
    links: {
      favicon: authed.links.favicon.handler(async ({ input }) => favicons.favicon(input.origin)),
    },
    runs: {
      list: authed.runs.list.handler(async ({ context, input }) => ({
        runs: await listSpaceRuns(deps.prisma, context.actor, input.filter, input.status),
      })),
    },
  };
}

/** Valid UTF-8 stays readable text; anything else is base64 so the bytes survive the JSON. */
function exportFile(path: string, content: Uint8Array): ExportManifest["files"][number] {
  try {
    return {
      path,
      content: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(content),
    };
  } catch {
    return { path, content: Buffer.from(content).toString("base64"), encoding: "base64" };
  }
}
