import { internalErrorResponse } from "@/lib/http/internal-error";
import { isLocalDemoMode, localDemoReadOnlyResponse } from "@/modules/demo/local-demo-mode";
import { getSessionPrincipal, isTrustedOrigin, originRejected } from "@/modules/auth/access";
import { readJson, validationResponse } from "@/modules/days/day.http";
import { CalendarDateSchema } from "@/modules/days/day.schema";
import { todayInCalendarTimeZone } from "@/modules/days/calendar-range";
import {
  BodyCompositionReferenceMeasurementInputSchema,
} from "@/modules/body-composition/reference-measurement.schema";
import {
  BodyCompositionReferenceConflictError,
  bodyCompositionReferenceMeasurementRepository,
} from "@/modules/body-composition/reference-measurement.repository";
import { z } from "zod";

export const dynamic = "force-dynamic";

const AsOfQuerySchema = z.object({
  measuredOnThrough: CalendarDateSchema.optional(),
  enteredBefore: z.string().datetime({ offset: true }).optional(),
}).strict().refine((query) => query.measuredOnThrough === undefined
  ? query.enteredBefore === undefined
  : query.enteredBefore !== undefined, {
  message: "measuredOnThrough and enteredBefore must be provided together",
});

const PageQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(100_000),
  pageSize: z.coerce.number().int().min(1).max(50).default(10),
}).strict();

export async function GET(request: Request): Promise<Response> {
  if (isLocalDemoMode()) return Response.json({ measurements: [], total: 0 }, { headers: { "cache-control": "no-store" } });
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  const params = Object.fromEntries(new URL(request.url).searchParams.entries());
  // `page` asks for one page, newest first; without it the whole list is returned, oldest first, as before.
  if ("page" in params || "pageSize" in params) {
    const parsedPage = PageQuerySchema.safeParse(params);
    if (!parsedPage.success) return validationResponse(parsedPage.error);
    try {
      const result = await bodyCompositionReferenceMeasurementRepository.listPage(principal.profileId, parsedPage.data);
      return Response.json({ ...result, page: parsedPage.data.page, pageSize: parsedPage.data.pageSize }, { headers: { "cache-control": "no-store" } });
    } catch (error) {
      return internalErrorResponse(error, "GET v1/profile/body-composition-reference-measurements");
    }
  }
  const parsedQuery = AsOfQuerySchema.safeParse(params);
  if (!parsedQuery.success) return validationResponse(parsedQuery.error);
  try {
    return Response.json({
      measurements: await bodyCompositionReferenceMeasurementRepository.list(
        principal.profileId,
        parsedQuery.data.measuredOnThrough === undefined
          ? undefined
          : {
            measuredOnThrough: parsedQuery.data.measuredOnThrough,
            enteredBefore: parsedQuery.data.enteredBefore!,
          },
      ),
    }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return internalErrorResponse(error, "GET v1/profile/body-composition-reference-measurements");
  }
}

export async function POST(request: Request): Promise<Response> {
  if (isLocalDemoMode()) return localDemoReadOnlyResponse();
  if (!isTrustedOrigin(request)) return originRejected();
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  const body = await readJson(request);
  if (body instanceof Response) return body;
  const parsed = BodyCompositionReferenceMeasurementInputSchema.safeParse(body);
  if (!parsed.success) return validationResponse(parsed.error);
  if (parsed.data.measuredOn > todayInCalendarTimeZone()) {
    return Response.json({
      error: "validation_error",
      details: [{ path: ["measuredOn"], message: "measurement date must not be in the future" }],
    }, { status: 400 });
  }
  try {
    const result = await bodyCompositionReferenceMeasurementRepository.create(principal.profileId, parsed.data);
    return Response.json({ measurement: result.measurement }, {
      status: result.created ? 201 : 200,
      headers: { "cache-control": "no-store" },
    });
  } catch (error) {
    if (error instanceof BodyCompositionReferenceConflictError) {
      return Response.json({ error: "reference_measurement_conflict" }, { status: 409 });
    }
    return internalErrorResponse(error, "POST v1/profile/body-composition-reference-measurements");
  }
}
