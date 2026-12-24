import { internalErrorResponse } from "@/lib/http/internal-error";
import { getSessionPrincipal, isTrustedOrigin, originRejected } from "@/modules/auth/access";
import { readJson, validationResponse } from "@/modules/days/day.http";
import { isLocalDemoMode, localDemoReadOnlyResponse } from "@/modules/demo/local-demo-mode";
import {
  CalendarNoteListQuerySchema,
  DeleteCalendarNoteQuerySchema,
  UpsertCalendarNoteSchema,
} from "@/modules/training/training-calendar-note.schema";
import { trainingCalendarNoteService } from "@/modules/training/training-calendar-note.service";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  const parsed = CalendarNoteListQuerySchema.safeParse(
    Object.fromEntries(new URL(request.url).searchParams),
  );
  if (!parsed.success) return validationResponse(parsed.error);
  if (isLocalDemoMode()) return Response.json({ notes: [] });
  try {
    const notes = await trainingCalendarNoteService.listNotes(principal.profileId, parsed.data);
    return Response.json({ notes });
  } catch (error) {
    return internalErrorResponse(error, "GET v1/training/calendar-notes");
  }
}

export async function PUT(request: Request): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (!isTrustedOrigin(request)) return originRejected();
  if (isLocalDemoMode()) return localDemoReadOnlyResponse();
  const body = await readJson(request);
  if (body instanceof Response) return body;
  const parsed = UpsertCalendarNoteSchema.safeParse(body);
  if (!parsed.success) return validationResponse(parsed.error);
  try {
    const note = await trainingCalendarNoteService.saveNote(principal.profileId, parsed.data);
    return Response.json({ note });
  } catch (error) {
    return internalErrorResponse(error, "PUT v1/training/calendar-notes");
  }
}

export async function DELETE(request: Request): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (!isTrustedOrigin(request)) return originRejected();
  if (isLocalDemoMode()) return localDemoReadOnlyResponse();
  const parsed = DeleteCalendarNoteQuerySchema.safeParse(
    Object.fromEntries(new URL(request.url).searchParams),
  );
  if (!parsed.success) return validationResponse(parsed.error);
  try {
    const deleted = await trainingCalendarNoteService.deleteNote(principal.profileId, parsed.data.date);
    return Response.json({ deleted });
  } catch (error) {
    return internalErrorResponse(error, "DELETE v1/training/calendar-notes");
  }
}
