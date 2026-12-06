// SECURECASEDESK_DETAINEES_V22_S3A
// Thin session-aware wrappers over the detainees core (not used by the screen until section 3b).
import { getDb } from '../database/db';
import { requirePerm } from '../security/guard';
import type { Session } from '../security/guard';
import * as core from '../modules/detainees/detainees-core';
import * as xl from '../modules/detainees/excel-import';
import { EXIT_TYPES } from '../modules/detainees/detainees-lists';
import * as Crypto from 'expo-crypto';

const ctx: core.Ctx = { newId: () => Crypto.randomUUID() };

async function coreDb(): Promise<core.CoreDb> {
  return (await getDb()) as unknown as core.CoreDb;
}

export async function createDetention(session: Session | null | undefined, input: core.CreateDetentionInput) {
  const s = requirePerm(session, 'detainees.manage');
  return core.createDetention(await coreDb(), String(s.userId), input, ctx);
}

export async function getPersonWithPeriods(session: Session | null | undefined, personId: string) {
  const s = requirePerm(session, 'detainees.view');
  return core.getPersonWithPeriods(await coreDb(), String(s.userId), personId);
}

export async function searchDetainees(session: Session | null | undefined, query: string) {
  const s = requirePerm(session, 'detainees.view');
  return core.searchDetainees(await coreDb(), String(s.userId), query);
}

export async function updatePerson(session: Session | null | undefined, personId: string, patch: core.PersonPatch) {
  const s = requirePerm(session, 'detainees.manage');
  return core.updatePerson(await coreDb(), String(s.userId), personId, patch, ctx);
}

export async function updatePeriod(session: Session | null | undefined, detaineeId: string, patch: core.PeriodPatch) {
  const s = requirePerm(session, 'detainees.manage');
  return core.updatePeriod(await coreDb(), String(s.userId), detaineeId, patch, ctx);
}

export async function correctPeriodField(session: Session | null | undefined, input: core.CorrectionInput) {
  const s = requirePerm(session, 'detainees.correct');
  return core.correctPeriodField(await coreDb(), String(s.userId), input, ctx);
}

export async function releasePeriod(session: Session | null | undefined, input: core.ReleaseInput) {
  const s = requirePerm(session, 'detainees.manage');
  return core.releasePeriod(await coreDb(), String(s.userId), input, ctx);
}

export async function transferPeriod(session: Session | null | undefined, input: core.TransferInput) {
  const s = requirePerm(session, 'detainees.manage');
  return core.transferPeriod(await coreDb(), String(s.userId), input, ctx);
}

// SECURECASEDESK_DETAINEES_V22_S6A
export async function exitPeriod(session: Session | null | undefined, input: core.ExitInput) {
  const s = requirePerm(session, 'detainees.manage');
  return core.exitPeriod(await coreDb(), String(s.userId), input, ctx);
}

export async function redetainPerson(session: Session | null | undefined, input: core.RedetainInput) {
  const s = requirePerm(session, 'detainees.manage');
  return core.redetainPerson(await coreDb(), String(s.userId), input, ctx);
}

export async function listPersonMovements(session: Session | null | undefined, personId: string) {
  const s = requirePerm(session, 'detainees.view');
  return core.listPersonMovements(await coreDb(), String(s.userId), personId);
}

// SECURECASEDESK_DETAINEES_V22_S9 - تنفيذ خطة استيراد Excel (معاملة واحدة: كل شيء أو لا شيء).
export async function importDetaineesPlan(session: Session | null | undefined, plan: xl.ImportPlan) {
  const s = requirePerm(session, 'detainees.manage');
  return xl.runImport(await coreDb(), String(s.userId), plan, { exitTypes: EXIT_TYPES, newId: ctx.newId });
}

// SECURECASEDESK_EXCEL_FLEX_V1 - فحص التكرار مقابل قاعدة البيانات قبل الاستيراد (قراءة فقط).
export async function checkImportDuplicates(session: Session | null | undefined, plan: xl.ImportPlan) {
  requirePerm(session, 'detainees.manage');
  return xl.findExistingDuplicates(await coreDb(), plan);
}
