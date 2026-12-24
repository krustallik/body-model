import type { Prisma } from "@prisma/client";
import { PhysiologyV7PersistenceRepository } from "./physiology-v7-persistence.repository";

/** What another feature may ask of the model lifecycle, without its repository. */

/** One writer per profile until the transaction ends. */
export function lockProfileLifecycle(tx: Prisma.TransactionClient, profileId: number): Promise<void> {
  return new PhysiologyV7PersistenceRepository(tx).lockProfile(profileId);
}

/** Days from `fromDate` stay unpublished until the source named here is calculated again. */
export function blockUnifiedPublication(
  tx: Prisma.TransactionClient,
  input: Parameters<PhysiologyV7PersistenceRepository["blockUnifiedPublication"]>[0],
): Promise<void> {
  return new PhysiologyV7PersistenceRepository(tx).blockUnifiedPublication(input);
}
