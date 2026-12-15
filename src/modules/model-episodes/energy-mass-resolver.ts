import type { StrengthEnergyMassResolver } from "./model-episode.repository";

/**
 * Explicit "no independent energy mass": strength energy uses the Stage 02 mass only.
 * Pass it only where energy mass resolution is intentionally off (for example with
 * loadSources(..., { resolveEnergyMass: false })). Production readers pass the real resolver.
 */
export const STAGE02_ONLY_ENERGY_MASS: StrengthEnergyMassResolver = async () => undefined;
