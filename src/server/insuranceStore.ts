import { and, asc, desc, eq, isNull, or } from "drizzle-orm";
import { z } from "zod";
import * as schema from "@/db/schema";
import { supersededPolicyIds, validateInsurance, type PolicyValidationInput } from "@/domain/insurance";
import { getEquipment } from "./equipmentStore";
import type { AppDb } from "./fleetStore";
import { invalid, notFound, type Actor, type Failure } from "./result";

export type InsurancePolicyRow = typeof schema.insurancePolicies.$inferSelect;

export interface PolicyInput {
  equipmentId?: string | null;
  coverageType: string;
  carrier: string;
  policyNumber: string;
  broker?: string | null;
  coverageLimit?: number | null;
  deductible?: number | null;
  annualPremium?: number | null;
  effectiveDate?: string | null;
  expirationDate: string;
  notes?: string | null;
  renewedFromId?: string | null;
}

const isUuid = (id: string) => z.uuid().safeParse(id).success;

export async function listPolicies(db: AppDb, fleetId: string): Promise<InsurancePolicyRow[]> {
  return db.select().from(schema.insurancePolicies)
    .where(eq(schema.insurancePolicies.fleetId, fleetId))
    .orderBy(asc(schema.insurancePolicies.expirationDate), desc(schema.insurancePolicies.createdAt));
}

/** Both unit-specific policies for `equipmentId` and fleet-wide master policies (`equipmentId IS NULL`). */
export async function listPoliciesForUnit(db: AppDb, fleetId: string, equipmentId: string): Promise<InsurancePolicyRow[]> {
  if (!isUuid(equipmentId)) return [];
  return db.select().from(schema.insurancePolicies)
    .where(and(
      eq(schema.insurancePolicies.fleetId, fleetId),
      or(eq(schema.insurancePolicies.equipmentId, equipmentId), isNull(schema.insurancePolicies.equipmentId)),
    ))
    .orderBy(asc(schema.insurancePolicies.expirationDate), desc(schema.insurancePolicies.createdAt));
}

export async function getPolicy(db: AppDb, fleetId: string, id: string): Promise<InsurancePolicyRow | null> {
  if (!isUuid(id)) return null;
  const [row] = await db.select().from(schema.insurancePolicies)
    .where(and(eq(schema.insurancePolicies.fleetId, fleetId), eq(schema.insurancePolicies.id, id)));
  return row ?? null;
}

/**
 * Total annual insurance premium across current policies (superseded policies that have been
 * renewed are excluded so a renewed policy's old premium never counts twice).
 */
export async function fleetInsuranceSpend(db: AppDb, fleetId: string): Promise<number> {
  const rows = await db.select({
    id: schema.insurancePolicies.id,
    annualPremium: schema.insurancePolicies.annualPremium,
    renewedFromId: schema.insurancePolicies.renewedFromId,
  }).from(schema.insurancePolicies).where(eq(schema.insurancePolicies.fleetId, fleetId));

  const superseded = supersededPolicyIds(rows);
  let total = 0;
  for (const r of rows) {
    if (superseded.has(r.id)) continue;
    if (r.annualPremium != null && r.annualPremium > 0) total += r.annualPremium;
  }
  return Math.round(total * 100) / 100;
}

async function validateForFleet(db: AppDb, fleetId: string, input: PolicyValidationInput) {
  let unitList: { id: string; type: "tractor" | "trailer" | "reefer"; unitNumber: string }[] = [];
  if (input.equipmentId) {
    if (!isUuid(input.equipmentId)) return notFound("That unit");
    const unit = await getEquipment(db, fleetId, input.equipmentId);
    if (!unit) return notFound("That unit");
    unitList = [{ id: unit.id, type: unit.type, unitNumber: unit.unitNumber }];
  }

  if (input.renewedFromId) {
    const old = await getPolicy(db, fleetId, input.renewedFromId);
    if (!old) return notFound("The policy being renewed");
  }

  try {
    const validated = validateInsurance(input, unitList);
    return { ok: true as const, data: validated };
  } catch (err) {
    return invalid(err instanceof Error ? err.message : "Invalid policy details.");
  }
}

export async function createPolicy(
  db: AppDb,
  actor: Actor,
  input: PolicyInput,
): Promise<{ ok: true; policy: InsurancePolicyRow } | Failure> {
  const checked = await validateForFleet(db, actor.fleetId, input);
  if (!checked.ok) return checked;
  const d = checked.data;
  const [policy] = await db.insert(schema.insurancePolicies).values({
    fleetId: actor.fleetId,
    equipmentId: d.equipmentId,
    coverageType: d.coverageType,
    carrier: d.carrier,
    policyNumber: d.policyNumber,
    broker: d.broker,
    coverageLimit: d.coverageLimit,
    deductible: d.deductible,
    annualPremium: d.annualPremium,
    effectiveDate: d.effectiveDate,
    expirationDate: d.expirationDate,
    notes: d.notes,
    renewedFromId: d.renewedFromId,
    createdBy: actor.userId,
  }).returning();
  return { ok: true, policy };
}

export async function updatePolicy(
  db: AppDb,
  fleetId: string,
  id: string,
  input: PolicyInput,
): Promise<{ ok: true; policy: InsurancePolicyRow } | Failure> {
  const existing = await getPolicy(db, fleetId, id);
  if (!existing) return notFound("That policy");
  const checked = await validateForFleet(db, fleetId, { ...input, renewedFromId: existing.renewedFromId });
  if (!checked.ok) return checked;
  const d = checked.data;

  const [policy] = await db.update(schema.insurancePolicies).set({
    equipmentId: d.equipmentId,
    coverageType: d.coverageType,
    carrier: d.carrier,
    policyNumber: d.policyNumber,
    broker: d.broker,
    coverageLimit: d.coverageLimit,
    deductible: d.deductible,
    annualPremium: d.annualPremium,
    effectiveDate: d.effectiveDate,
    expirationDate: d.expirationDate,
    notes: d.notes,
    updatedAt: new Date(),
  }).where(and(eq(schema.insurancePolicies.fleetId, fleetId), eq(schema.insurancePolicies.id, id))).returning();

  return policy ? { ok: true, policy } : notFound("That policy");
}

export async function renewPolicy(
  db: AppDb,
  actor: Actor,
  oldPolicyId: string,
  input: Omit<PolicyInput, "renewedFromId">,
): Promise<{ ok: true; policy: InsurancePolicyRow } | Failure> {
  const existing = await getPolicy(db, actor.fleetId, oldPolicyId);
  if (!existing) return notFound("That policy");
  return createPolicy(db, actor, { ...input, renewedFromId: existing.id });
}

export async function deletePolicy(db: AppDb, fleetId: string, id: string): Promise<{ ok: true } | Failure> {
  if (!isUuid(id)) return notFound("That policy");
  const deleted = await db.delete(schema.insurancePolicies)
    .where(and(eq(schema.insurancePolicies.fleetId, fleetId), eq(schema.insurancePolicies.id, id)))
    .returning({ id: schema.insurancePolicies.id });
  return deleted.length ? { ok: true } : notFound("That policy");
}
