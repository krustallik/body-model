import { AgentProductPatchSchema } from "./agent-product-rules";
import { attachAgentProductBarcode, getAgentProduct, patchAgentProduct } from "./agent-product.repository";

export async function readAgentProduct(id: string) {
  return id.length > 0 && id.length <= 64 ? getAgentProduct(id) : null;
}

export async function correctAgentProduct(profileId: number, id: string, input: unknown) {
  if (!id || id.length > 64) return { status: 404, error: "not_found" } as const;
  const parsed = AgentProductPatchSchema.safeParse(input);
  if (!parsed.success) return { status: 400, error: "validation_error" } as const;
  return patchAgentProduct(profileId, id, parsed.data);
}
export async function associateAgentBarcode(profileId: number, id: string, barcode: string, name: string, brand: string | null) {
  return attachAgentProductBarcode(profileId, id, barcode, name, brand);
}
