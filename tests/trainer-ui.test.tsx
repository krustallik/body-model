/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }));
vi.mock("next/link", () => ({
  default: ({ href, children, replace: _replace, scroll: _scroll, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string; replace?: boolean; scroll?: boolean }) => <a href={String(href)} {...props}>{children}</a>,
}));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/i18n/i18n-provider", () => ({ useI18n: () => ({ locale: "uk", setLocale: vi.fn() }) }));
vi.mock("@/modules/days/calendar-range", async (original) => ({ ...await original<object>(), todayInCalendarTimeZone: () => "2043-06-11" }));

import { ProfileTrainer } from "@/app/settings/profile/profile-trainer";
import { TraineeClient } from "@/app/trainer/[linkId]/trainee-client";
import { setLoadText } from "@/app/trainer/[linkId]/trainee-training";
import { TrainerClient } from "@/app/trainer/trainer-client";
import { relativeDay, weekStart, workoutsWord } from "@/app/trainer/trainer-format";
import { AppNav } from "@/components/app-nav";
import { TRAINER_CONSENT_TEXT, TRAINER_CONSENT_VERSION } from "@/modules/trainer/trainer.contract";

type Handler = (init: RequestInit | undefined, url: string) => Response;
let routes: Record<string, Handler>;
const calls: Array<{ key: string; body: unknown }> = [];
const confirm = vi.fn();

beforeEach(() => {
  routes = { "GET /api/v1/profile": () => Response.json({ profile: { healthSyncPreferences: null, trainerMode: false } }) };
  calls.length = 0;
  confirm.mockReset().mockReturnValue(true);
  vi.stubGlobal("confirm", confirm);
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const key = `${init?.method ?? "GET"} ${String(url).split("?")[0]}`;
    calls.push({ key, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
    const handler = routes[key];
    if (!handler) throw new Error(`unexpected ${key}`);
    return handler(init, String(url));
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); });
const sent = (key: string) => calls.filter((call) => call.key === key);

describe("trainer tab of the profile", () => {
  const TRAINER = "/api/v1/profile/trainer";

  it("connects only after the person saw what opens and agreed", async () => {
    const user = userEvent.setup();
    routes[`GET ${TRAINER}`] = () => Response.json({ trainerMode: false, trainer: null });
    routes[`POST ${TRAINER}/preview`] = () => Response.json({ trainerName: "Олена" });
    routes[`POST ${TRAINER}`] = () => Response.json({ trainer: { trainerName: "Олена", connectedAt: "2043-06-10T10:00:00.000Z" } }, { status: 201 });
    render(<ProfileTrainer locale="uk" />);

    await user.type(await screen.findByLabelText("Код від тренера"), "ABCDE-FGHJK");
    await user.click(screen.getByRole("button", { name: "Перевірити код" }));
    expect(await screen.findByText("Олена")).toBeTruthy();
    for (const item of TRAINER_CONSENT_TEXT.uk.shares) expect(screen.getByText(item)).toBeTruthy();
    expect(screen.getByText(TRAINER_CONSENT_TEXT.uk.hidden)).toBeTruthy();

    const connect = screen.getByRole<HTMLButtonElement>("button", { name: "Підключити тренера" });
    expect(connect.disabled).toBe(true);
    await user.click(screen.getByLabelText(TRAINER_CONSENT_TEXT.uk.checkbox));
    await user.click(connect);
    expect(await screen.findByRole("button", { name: "Відключити тренера" })).toBeTruthy();
    expect(sent(`POST ${TRAINER}`)).toEqual([{ key: `POST ${TRAINER}`, body: { code: "ABCDE-FGHJK", consentAccepted: true, consentVersion: TRAINER_CONSENT_VERSION } }]);
  });

  it("explains a code that does not work", async () => {
    const user = userEvent.setup();
    routes[`GET ${TRAINER}`] = () => Response.json({ trainerMode: false, trainer: null });
    routes[`POST ${TRAINER}/preview`] = () => Response.json({ error: "invalid_code" }, { status: 404 });
    render(<ProfileTrainer locale="uk" />);
    await user.type(await screen.findByLabelText("Код від тренера"), "WRONG");
    await user.click(screen.getByRole("button", { name: "Перевірити код" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/Код не підходить/);
    expect(screen.queryByRole("button", { name: "Підключити тренера" })).toBeNull();
  });

  it("asks before disconnecting and keeps the trainer when the person says no", async () => {
    const user = userEvent.setup();
    routes[`GET ${TRAINER}`] = () => Response.json({ trainerMode: false, trainer: { trainerName: "Олена", connectedAt: "2043-06-10T10:00:00.000Z" } });
    routes[`DELETE ${TRAINER}`] = () => Response.json({ disconnected: true });
    render(<ProfileTrainer locale="uk" />);
    confirm.mockReturnValueOnce(false);
    await user.click(await screen.findByRole("button", { name: "Відключити тренера" }));
    expect(sent(`DELETE ${TRAINER}`)).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "Відключити тренера" }));
    expect(await screen.findByLabelText("Код від тренера")).toBeTruthy();
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it("shows the menu item as soon as the trainer mode is on, and hides it when off", async () => {
    const user = userEvent.setup();
    routes[`GET ${TRAINER}`] = () => Response.json({ trainerMode: false, trainer: null });
    routes[`PATCH ${TRAINER}`] = () => Response.json({ ok: true });
    render(<><AppNav active="profile" /><ProfileTrainer locale="uk" /></>);
    const toggle = await screen.findByRole("checkbox", { name: "Я тренер" });
    await waitFor(() => expect(toggle.closest("fieldset")!.disabled).toBe(false));
    expect(screen.queryByRole("link", { name: "Підопічні" })).toBeNull();
    await user.click(toggle);
    expect((await screen.findByRole("link", { name: "Підопічні" })).getAttribute("href")).toBe("/trainer");
    await user.click(toggle);
    await waitFor(() => expect(screen.queryByRole("link", { name: "Підопічні" })).toBeNull());
    expect(sent(`PATCH ${TRAINER}`).map((call) => call.body)).toEqual([{ trainerMode: true }, { trainerMode: false }]);
  });
});

describe("trainees page", () => {
  const card = {
    linkId: "link-1", name: "Андрій", connectedAt: "2043-06-01T10:00:00.000Z",
    training: { enabled: true, lastDate: "2043-06-10", workoutsLastDays: 3 },
    nutrition: { enabled: true, averageKcal: 1450, targetKcal: 1900, daysWithData: 6 },
  };

  it("summarises each trainee and says when there is no data instead of a zero", async () => {
    routes["GET /api/v1/trainer/trainees"] = () => Response.json({ trainees: [card, { ...card, linkId: "link-2", name: "Ірина", training: { enabled: false, lastDate: null, workoutsLastDays: 0 }, nutrition: { enabled: true, averageKcal: null, targetKcal: null, daysWithData: 0 } }] });
    routes["GET /api/v1/trainer/invites"] = () => Response.json({ invites: [] });
    render(<TrainerClient />);
    const first = await screen.findByRole("link", { name: /Андрій/ });
    expect(first.getAttribute("href")).toBe("/trainer/link-1");
    expect(first.textContent).toMatch(/вчора3 тренування за 7 днів/);
    expect(first.textContent).toMatch(/1\s?450 ккалціль 1\s?900 · записано 6 з 7 днів/);
    const second = screen.getByRole("link", { name: /Ірина/ });
    expect(second.textContent).toMatch(/вимкнено в підопічного/);
    expect(second.textContent).toMatch(/немає даних/);
  });

  it("shows a new code once and cancels an unused one only after a yes", async () => {
    const user = userEvent.setup();
    const old = { id: "old", createdAt: "2043-06-09T10:00:00.000Z", expiresAt: "2043-06-16T10:00:00.000Z" };
    const fresh = { id: "new", createdAt: "2043-06-11T10:00:00.000Z", expiresAt: "2043-06-18T10:00:00.000Z" };
    let open = [old];
    routes["GET /api/v1/trainer/trainees"] = () => Response.json({ trainees: [] });
    routes["GET /api/v1/trainer/invites"] = () => Response.json({ invites: open });
    routes["POST /api/v1/trainer/invites"] = () => { open = [fresh, old]; return Response.json({ invite: { ...fresh, code: "ABCDE-FGHJK" } }, { status: 201 }); };
    routes["DELETE /api/v1/trainer/invites/old"] = () => { open = [fresh]; return Response.json({ cancelled: true }); };
    render(<TrainerClient />);
    await user.click(await screen.findByRole("button", { name: "+ Запросити" }));
    expect((await screen.findByText("ABCDE-FGHJK")).tagName).toBe("OUTPUT");
    const waiting = within((await screen.findByRole("heading", { name: "Невикористані коди" })).closest("section")!);
    await waitFor(() => expect(waiting.getAllByRole("listitem")).toHaveLength(1));
    confirm.mockReturnValueOnce(false);
    await user.click(waiting.getByRole("button", { name: "Скасувати" }));
    expect(sent("DELETE /api/v1/trainer/invites/old")).toHaveLength(0);
    await user.click(waiting.getByRole("button", { name: "Скасувати" }));
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Невикористані коди" })).toBeNull());
  });

  it("points a person without the trainer mode to the profile", async () => {
    routes["GET /api/v1/trainer/trainees"] = () => Response.json({ error: "not_a_trainer" }, { status: 403 });
    routes["GET /api/v1/trainer/invites"] = () => Response.json({ error: "not_a_trainer" }, { status: 403 });
    render(<TrainerClient />);
    expect((await screen.findByRole("link", { name: "Відкрити профіль" })).getAttribute("href")).toBe("/settings/profile?tab=trainer");
    expect(screen.queryByRole("button", { name: "+ Запросити" })).toBeNull();
  });
});

describe("one trainee", () => {
  const BASE = "/api/v1/trainer/trainees/link-1";
  const trainee = { linkId: "link-1", name: "Андрій", connectedAt: "2043-06-01T10:00:00.000Z", trainingEnabled: true, nutritionEnabled: true };
  const set = { setNumber: 1, reps: 5, rir: 2, comment: null, weightKg: 80, bandResistanceKg: null, additionalLoadKg: null, assistanceKg: null };
  const exercise = { id: 1, stableKey: null, name: "Присідання", resistanceType: "EXTERNAL_WEIGHT", plannedSets: 3, plannedRepsMin: 5, plannedRepsMax: 8, plannedRir: null, sets: [set, { ...set, setNumber: 2, weightKg: null, rir: null, comment: "важко" }] };

  it("lists the month's workouts with every set, filters by day, and moves to another month", async () => {
    const user = userEvent.setup();
    const urls: string[] = [];
    routes[`GET ${BASE}`] = () => Response.json(trainee);
    routes[`GET ${BASE}/training`] = (_init, url) => {
      urls.push(url);
      return Response.json(url.includes("from=2043-06-01") ? {
        sessions: [{ id: 7, date: "2043-06-05", startAt: "2043-06-05T16:00:00.000Z", durationMinutes: 60, programName: "Ноги", exercises: [exercise] }],
        steppers: [{ id: 3, date: "2043-06-07", startAt: null, durationMinutes: 30, steps: 2100 }],
      } : { sessions: [], steppers: [] });
    };
    render(<TraineeClient linkId="link-1" tab="training" />);
    expect(await screen.findByRole("heading", { name: "2 тренування" })).toBeTruthy();
    const list = screen.getByRole("region", { name: "Тренування" });
    expect(list.textContent).toMatch(/1 вправа · 2 підходи · 60 хв/);
    expect(list.textContent).toMatch(/план 3 × 5–8/);
    expect(list.textContent).toMatch(/5 × 80 кг RIR 2/);
    expect(list.textContent).toMatch(/5 × вага не записанаважко/);
    expect(list.textContent).toMatch(/30 хв · 2\s?100 кроків/);

    await user.click(screen.getByRole("button", { name: /^7 червня: степер/ }));
    expect(screen.queryByText("Присідання")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Попередній місяць" }));
    expect(await screen.findByText("Цього місяця тренувань не записано.")).toBeTruthy();
    expect(urls.map((url) => url.split("?")[1])).toEqual(["from=2043-06-01&to=2043-06-30", "from=2043-05-01&to=2043-05-31"]);
  });

  it("shows a phone day as a sum, a diary day with dishes, and an empty day as no data", async () => {
    const user = userEvent.setup();
    const none = { totals: null, source: null, entries: [] };
    routes[`GET ${BASE}`] = () => Response.json(trainee);
    routes[`GET ${BASE}/nutrition`] = () => Response.json({
      from: "2043-06-08", to: "2043-06-14", targets: { caloriesKcal: 2000, proteinG: 100, fatG: null, carbsG: null },
      days: [
        { date: "2043-06-08", totals: { caloriesKcal: 1900, proteinG: null, fatG: 60, carbsG: 220 }, source: "phone", entries: [] },
        { date: "2043-06-09", ...none },
        { date: "2043-06-10", totals: { caloriesKcal: 150, proteinG: 6, fatG: 6, carbsG: 18 }, source: "diary", entries: [{ id: 1, name: "Борщ", brand: null, mealSlot: "lunch", amount: 300, unit: "g", quick: false, portionLabel: null, portionCount: null, caloriesKcal: 150, proteinG: 6, fatG: 6, carbsG: 18 }] },
        { date: "2043-06-11", totals: { caloriesKcal: 9000, proteinG: 1, fatG: 1, carbsG: 1 }, source: "diary", entries: [] },
        ...["2043-06-12", "2043-06-13", "2043-06-14"].map((date) => ({ date, ...none })),
      ],
    });
    render(<TraineeClient linkId="link-1" tab="nutrition" />);
    const week = await screen.findByRole("region", { name: "Тиждень" });
    await waitFor(() => expect(week.textContent).toMatch(/В середньому 1\s?025 ккал за 2 завершені дні, ціль 2\s?000/));
    await user.click(within(week).getByRole("button", { name: /10.*150 ккал/ }));
    const diary = screen.getByRole("region", { name: "10 червня" });
    expect(diary.textContent).toMatch(/Обід/);
    expect(diary.textContent).toMatch(/Борщ300 г150 ккал/);
    await user.click(within(week).getByRole("button", { name: /1\s?900 ккал/ }));
    const phone = screen.getByRole("region", { name: "8 червня" });
    expect(phone.textContent).toMatch(/лише сума за день, без страв/);
    expect(phone.textContent).toMatch(/Білки—/);
    await user.click(within(week).getByRole("button", { name: /9.*немає даних/ }));
    expect(screen.getByText("Немає даних про їжу за цей день.")).toBeTruthy();
    expect(within(week).getByRole<HTMLButtonElement>("button", { name: "Наступний тиждень" }).disabled).toBe(true);
  });

  it("does not read a section the trainee switched off", async () => {
    routes[`GET ${BASE}`] = () => Response.json({ ...trainee, nutritionEnabled: false });
    render(<TraineeClient linkId="link-1" tab="nutrition" />);
    expect(await screen.findByText(/Підопічний вимкнув цей розділ/)).toBeTruthy();
    expect(sent(`GET ${BASE}/nutrition`)).toHaveLength(0);
  });

  it("says there is no access after the trainee left, and disconnects only after a yes", async () => {
    const user = userEvent.setup();
    routes[`GET ${BASE}`] = () => Response.json({ error: "not_found" }, { status: 404 });
    const { unmount } = render(<TraineeClient linkId="link-1" tab="training" />);
    expect(await screen.findByRole("heading", { name: "Доступу немає" })).toBeTruthy();
    unmount();

    routes[`GET ${BASE}`] = () => Response.json(trainee);
    routes[`GET ${BASE}/training`] = () => Response.json({ sessions: [], steppers: [] });
    routes[`DELETE ${BASE}`] = () => Response.json({ disconnected: true });
    render(<TraineeClient linkId="link-1" tab="training" />);
    confirm.mockReturnValueOnce(false);
    await user.click(await screen.findByRole("button", { name: "Відключити" }));
    expect(sent(`DELETE ${BASE}`)).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "Відключити" }));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/trainer"));
  });

  it("words every kind of load", () => {
    const load = (resistanceType: string, values: object) => setLoadText({ ...exercise, resistanceType } as never, { ...set, weightKg: null, ...values } as never, true);
    expect(load("BODYWEIGHT", {})).toBe("власна вага");
    expect(load("BODYWEIGHT", { additionalLoadKg: 10 })).toBe("власна вага +10 кг");
    expect(load("ASSISTANCE", { assistanceKg: 20 })).toBe("допомога 20 кг");
    expect(load("ASSISTANCE", {})).toBe("допомога не записана");
    expect(load("RESISTANCE_BAND", {})).toBe("опір не записано");
    expect(load("RESISTANCE_BAND", { bandResistanceKg: 15 })).toMatch(/15/);
  });
});

describe("trainer text helpers", () => {
  it("names recent days and finds the Monday of a week", () => {
    expect(["2043-06-11", "2043-06-10", "2043-06-08", "2043-05-01"].map((date) => relativeDay(date, "2043-06-11", true))).toEqual(["сьогодні", "вчора", "3 дні тому", "1 травня"]);
    expect(weekStart("2043-06-14")).toBe("2043-06-08");
    expect(weekStart("2043-06-08")).toBe("2043-06-08");
    expect([1, 2, 5, 21].map((count) => workoutsWord(count, true))).toEqual(["тренування", "тренування", "тренувань", "тренування"]);
  });
});
