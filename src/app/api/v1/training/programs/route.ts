import { internalErrorResponse } from "@/lib/http/internal-error";
import { getSessionPrincipal, isTrustedOrigin, originRejected } from "@/modules/auth/access";

import { readJson, validationResponse } from "@/modules/days/day.http";
import { CreateProgramSchema, ProgramListQuerySchema } from "@/modules/training/training.schema";
import { trainingErrorResponse } from "@/modules/training/training.http";
import { trainingService } from "@/modules/training/training.service";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  const url = new URL(request.url);
  const parsed = ProgramListQuerySchema.safeParse({
    includeArchived: url.searchParams.get("includeArchived") ?? undefined,
  });
  if (!parsed.success) return validationResponse(parsed.error);

  try {
    const programs = await trainingService.listPrograms({
      profileId: principal.profileId,
      includeArchived: parsed.data.includeArchived,
    });
    return Response.json({ programs });
  } catch (error) {
    return internalErrorResponse(error, "GET v1/training/programs");
  }
}

export async function POST(request: Request): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (!isTrustedOrigin(request)) return originRejected();
  const body = await readJson(request);
  if (body instanceof Response) return body;

  const parsed = CreateProgramSchema.safeParse(body);
  if (!parsed.success) return validationResponse(parsed.error);

  try {
    const program = await trainingService.createProgram(parsed.data, principal.profileId);
    return Response.json({ program }, { status: 201 });
  } catch (error) {
    return trainingErrorResponse(error) ?? internalErrorResponse(error, "POST v1/training/programs");
  }
}