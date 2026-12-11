// SECURECASEDESK_CORRESPONDENCE_V1 — ربط الصادر والوارد بقاعدة التطبيق. المنطق كله في modules/correspondence.
import * as Crypto from 'expo-crypto';
import { getDb } from '@/database/db';
import type { Session } from '@/security/guard';
import * as core from '@/modules/correspondence/correspondence-core';

export { CorrespondenceError, OPEN_STATUSES } from '@/modules/correspondence/correspondence-core';
export type { CorrespondenceItem, CorrespondenceFilter, CorrespondenceStats, NewCorrespondenceInput, CorrespondencePatch } from '@/modules/correspondence/correspondence-core';
export { CORRESPONDENCE_STATUSES, CORRESPONDENCE_PRIORITIES, DIRECTION_LABEL, CANCELLED_STATUS } from '@/modules/correspondence/correspondence-schema';
export type { CorrespondenceDirection, CorrespondenceStatus } from '@/modules/correspondence/correspondence-schema';

async function deps(): Promise<core.CorrespondenceDeps> {
  return { db: await getDb(), now: () => Date.now(), uuid: () => Crypto.randomUUID() };
}
type S = Session | null | undefined;
export const listCorrespondence = async (s: S, f?: core.CorrespondenceFilter) => core.listCorrespondence(await deps(), s, f);
export const getCorrespondence = async (s: S, id: string) => core.getCorrespondence(await deps(), s, id);
export const getCorrespondenceStats = async (s: S) => core.getCorrespondenceStats(await deps(), s);
export const createCorrespondence = async (s: S, input: core.NewCorrespondenceInput) => core.createCorrespondence(await deps(), s, input);
export const updateCorrespondence = async (s: S, id: string, patch: core.CorrespondencePatch) => core.updateCorrespondence(await deps(), s, id, patch);
export const changeCorrespondenceStatus = async (s: S, id: string, status: string, reason?: string) => core.changeCorrespondenceStatus(await deps(), s, id, status, reason);
export const suggestNextNumber = async (s: S, dir: string, date?: string | number) => core.suggestNextNumber(await deps(), s, dir, date);
export const listCorrespondenceEntities = async (s: S) => core.listCorrespondenceEntities(await deps(), s);
