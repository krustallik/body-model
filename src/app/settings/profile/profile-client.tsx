"use client";

import { FormEvent, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AppNav } from "@/components/app-nav";
import { useI18n, type Locale } from "@/i18n/i18n-provider";
import { publishHealthSyncPreferences } from "@/components/use-health-sync-preferences";
import type { ProfileDto } from "@/modules/profile/profile.types";
import { resolveFeatureAvailability, SWITCH_PREREQUISITES } from "@/modules/profile/feature-availability";
import {
  HEALTH_SYNC_PREFERENCE_DEFAULTS,
  HEALTH_SYNC_PREFERENCE_KEYS,
  type HealthSyncPreferenceKey,
  type HealthSyncPreferences,
} from "@/modules/profile/profile.preferences";
import { ProfileApiKeys } from "./profile-api-keys";
import { ProfileBodyCompositionReference } from "./profile-body-composition-reference";
import { ProfileCalorieSource } from "./profile-calorie-source";
import { ProfileFibre } from "./profile-fibre";
import { ProfileNutritionGoals } from "./profile-nutrition-goals";
import { AgentKeysPanel } from "@/app/calorie-diary/diary-agent-keys";
import { clearRecentFoodsCache } from "@/app/calorie-diary/diary-shared";
import styles from "./profile.module.css";
import { ProfileTabs } from "./profile-tabs";

type ProfileField = "locale" | "sex" | "dateOfBirth" | "heightCm" | "stepLengthCm" | "autoAdvanceExercises";
type FormValues = Record<ProfileField, string>;
type FieldErrors = Partial<Record<ProfileField, string>>;
type ProfileTab = "profile" | "nutrition" | "inbody" | "sync" | "account";

const emptyForm: FormValues = {
  locale: "uk",
  sex: "",
  dateOfBirth: "",
  heightCm: "",
  stepLengthCm: "",
  autoAdvanceExercises: "false",
};

const healthSyncPreferenceLabels: Record<HealthSyncPreferenceKey, readonly [string, string]> = {
  healthSyncEnabled: ["Синхронізація з телефоном", "Phone sync"],
  weightTracking: ["Вага: прогноз і ціль", "Weight: forecast and goal"],
  stepsTracking: ["Кроки, швидкість і відстань", "Steps, speed and distance"],
  nutritionTracking: ["Харчування", "Nutrition"],
  trainingTracking: ["Тренування і карта тіла", "Training and body map"],
  watchForStrengthTraining: ["Силові тренування з годинника", "Strength training from watch"],
  stepperSync: ["Степер із синхронізації", "Stepper from sync"],
  heartRate: ["Пульс", "Heart rate"],
  restingHeartRate: ["Пульс у спокої", "Resting heart rate"],
  sleepDuration: ["Тривалість сну", "Sleep duration"],
  sleepPhases: ["Фази сну", "Sleep phases"],
  walkingDistance: ["Дистанція ходьби", "Walking distance"],
};

const healthSyncPreferenceHints: Record<HealthSyncPreferenceKey, readonly [string, string]> = {
  healthSyncEnabled: [
    "Вимкнено: телефон більше не дає кроки, сон, пульс, годинник і степер. Вага, харчування й тренування лишаються ручними. Збережені дані не видаляються.",
    "Off: the phone no longer provides steps, sleep, heart rate, watch or stepper. Weight, nutrition and training stay manual. Saved data is kept.",
  ],
  weightTracking: [
    "Вимкнено: вкладки «Прогноз» і «Ціль» приховані. Введені ваги лишаються в Історії. Без синхронізації зважуйтеся хоча б раз на 2 тижні: інакше прогноз не рахується, а вправи з вагою тіла не завершаться.",
    "Off: the Forecast and Goal tabs are hidden. Weights you entered stay in History. Without sync, weigh yourself at least every 2 weeks: otherwise the forecast is not calculated and bodyweight exercises cannot be finished.",
  ],
  stepsTracking: [
    "Вимкнено: кроки, швидкість ходьби й відстань приховані на Огляді та в Історії. Дані не видаляються.",
    "Off: steps, walking speed and distance are hidden on the Overview and in History. Data is kept.",
  ],
  nutritionTracking: [
    "Вимкнено: вкладка «Харчування» прихована. Записи щоденника лишаються.",
    "Off: the Nutrition tab is hidden. Diary entries are kept.",
  ],
  trainingTracking: [
    "Вимкнено: вкладки «Тренування» і «Карта тіла» приховані, годинник і степер не синхронізуються. Записи лишаються.",
    "Off: the Training and Body Map tabs are hidden, and the watch and stepper are not synced. Entries are kept.",
  ],
  watchForStrengthTraining: [
    "Вимкнено: без зіставлення з годинником, без пульсу тренування й історії Garmin.",
    "Off: no watch matching, no workout heart rate and no Garmin history.",
  ],
  stepperSync: [
    "Вимкнено: степер не синхронізується, його можна лише додати вручну.",
    "Off: the stepper is not synced and can only be added by hand.",
  ],
  heartRate: [
    "Вимкнено: пульс за день і під час тренувань не імпортується й не показується; модель рахує енергію тренувань без пульсу, трохи менш точно. Пульс у спокої теж вимикається.",
    "Off: daily and workout heart rate is not imported or shown; the model estimates workout energy without it, a little less precisely. Resting heart rate is switched off too.",
  ],
  restingHeartRate: [
    "Потрібен пульс. Вимкнено: не імпортується, не показується і не впливає на модель.",
    "Needs heart rate. Off: not imported, not shown and not used by the model.",
  ],
  sleepDuration: [
    "Вимкнено: сон не імпортується, не показується і не впливає на модель.",
    "Off: sleep is not imported, not shown and not used by the model.",
  ],
  sleepPhases: [
    "Потрібна тривалість сну. Вимкнено: показуємо лише тривалість.",
    "Needs sleep duration. Off: only the duration is shown.",
  ],
  walkingDistance: [
    "Вимкнено: відстань із телефона ігнорується, її рахуємо за кроками й довжиною кроку.",
    "Off: the phone distance is ignored and we estimate it from steps and step length.",
  ],
};

function formFromProfile(profile: ProfileDto): FormValues {
  return {
    locale: profile.locale,
    sex: profile.sex ?? "",
    dateOfBirth: profile.dateOfBirth ?? "",
    heightCm: profile.heightCm === null ? "" : String(profile.heightCm),
    stepLengthCm: profile.stepLengthCm === null || profile.stepLengthCm === undefined ? "" : String(profile.stepLengthCm),
    autoAdvanceExercises: String(profile.autoAdvanceExercises),
  };
}

async function readError(response: Response, uk = false): Promise<{ message: string; fields: FieldErrors }> {
  const fallback = uk ? `Помилка запиту (${response.status})` : `Request failed (${response.status})`;
  try {
    const body = await response.json() as {
      error?: string;
      details?: Array<{ path?: Array<string | number>; message?: string }>;
    };
    const fields: FieldErrors = {};
    for (const detail of body.details ?? []) {
      const field = detail.path?.[0];
      if (typeof field === "string" && field in emptyForm && detail.message) {
        fields[field as ProfileField] = uk ? "Перевірте значення цього поля." : detail.message;
      }
    }
    return { message: uk && body.details?.length ? "Перевірте дані профілю." : body.details?.[0]?.message ?? body.error ?? fallback, fields };
  } catch {
    return { message: fallback, fields: {} };
  }
}

export function ProfileClient({ onboarding = false, accountEmail }: { onboarding?: boolean; accountEmail?: string }) {
  const router = useRouter();
  const { locale, setLocale } = useI18n();
  const uk = locale === "uk";
  const [values, setValues] = useState<FormValues>(emptyForm);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [saved, setSaved] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const [healthSyncPreferences, setHealthSyncPreferences] = useState<HealthSyncPreferences>({ ...HEALTH_SYNC_PREFERENCE_DEFAULTS });
  const [savingPreference, setSavingPreference] = useState<HealthSyncPreferenceKey | null>(null);
  const [preferenceError, setPreferenceError] = useState<string | null>(null);
  const [preferenceSaved, setPreferenceSaved] = useState(false);
  const [profileReady, setProfileReady] = useState(false);
  const [tab, setTab] = useState<ProfileTab>("profile");

  async function signOut() {
    setSigningOut(true);
    setSignOutError(null);
    try {
      const response = await fetch("/api/auth/sign-out", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
        credentials: "same-origin",
        cache: "no-store",
      });
      if (!response.ok) throw new Error(uk ? "Не вдалося завершити сеанс. Спробуйте ще раз." : "Could not sign out. Please try again.");
      clearRecentFoodsCache();
      router.replace("/login");
      router.refresh();
    } catch (caught) {
      setSignOutError(caught instanceof Error ? caught.message : (uk ? "Не вдалося завершити сеанс." : "Could not sign out."));
    } finally {
      setSigningOut(false);
    }
  }

  useEffect(() => {
    let active = true;
    fetch("/api/v1/profile", { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error((await readError(response, document.documentElement.lang === "uk")).message);
        return response.json() as Promise<{ profile: ProfileDto | null }>;
      })
      .then((body) => {
        if (active) {
          setProfileReady(body.profile !== null);
          setValues(body.profile ? formFromProfile(body.profile) : emptyForm);
          setHealthSyncPreferences(body.profile?.healthSyncPreferences ?? { ...HEALTH_SYNC_PREFERENCE_DEFAULTS });
        }
      })
      .catch((loadError: unknown) => {
        if (active) setError(loadError instanceof Error ? loadError.message : "Unable to load profile");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  function updateField(field: ProfileField, value: string) {
    setValues((current) => ({ ...current, [field]: value }));
    if (field === "locale") setLocale(value as Locale);
    setFieldErrors((current) => ({ ...current, [field]: undefined }));
    setError(null);
    setSaved(false);
  }

  async function updateHealthSyncPreference(key: HealthSyncPreferenceKey, value: boolean) {
    const previous = healthSyncPreferences;
    setHealthSyncPreferences({ ...previous, [key]: value });
    setSavingPreference(key);
    setPreferenceError(null);
    setPreferenceSaved(false);
    try {
      const response = await fetch("/api/v1/profile", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ healthSyncPreferences: { [key]: value } }),
        cache: "no-store",
      });
      if (!response.ok) throw new Error((await readError(response, uk)).message);
      const body = await response.json() as { profile: ProfileDto };
      setHealthSyncPreferences(body.profile.healthSyncPreferences);
      publishHealthSyncPreferences(body.profile.healthSyncPreferences);
      setPreferenceSaved(true);
    } catch (caught) {
      setHealthSyncPreferences(previous);
      setPreferenceError(caught instanceof Error ? caught.message : (uk ? "Не вдалося зберегти вподобання." : "Could not save preferences."));
    } finally {
      setSavingPreference(null);
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    setFieldErrors({});
    setSaved(false);

    try {
      const response = await fetch("/api/v1/profile", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...values, autoAdvanceExercises: values.autoAdvanceExercises === "true" }),
      });
      if (!response.ok) {
        const issue = await readError(response, uk);
        setFieldErrors(issue.fields);
        throw new Error(issue.message);
      }
      const body = await response.json() as { profile: ProfileDto };
      setValues(formFromProfile(body.profile));
      setSaved(true);
      if (onboarding) router.replace("/dashboard");
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : uk ? "Не вдалося зберегти профіль" : "Unable to save profile");
    } finally {
      setSaving(false);
    }
  }

  const tabs: Array<{ key: ProfileTab; label: readonly [string, string] }> = [
    { key: "profile", label: ["Профіль", "Profile"] },
    { key: "nutrition", label: ["Харчування", "Nutrition"] },
    { key: "inbody", label: ["InBody", "InBody"] },
    { key: "sync", label: ["Синхронізація", "Sync"] },
    ...(accountEmail ? [{ key: "account" as const, label: ["Акаунт", "Account"] as const }] : []),
  ];

  return (
    <main className={styles.page}>
      <header className={styles.topbar}>
        <Link className={styles.brand} href="/dashboard">
          BodyCast
          <span>{uk ? "Простір здоров’я" : "Health workspace"}</span>
        </Link>
        {!onboarding && <AppNav active="profile" />}
      </header>

      <section className={styles.hero}>
        <p className={styles.eyebrow}>{onboarding ? (uk ? "Початкове налаштування" : "Getting started") : (uk ? "Налаштування" : "Settings")}</p>
        <h1>{onboarding ? (uk ? "Заповніть свій профіль." : "Set up your profile.") : (uk ? "Ваш профіль." : "Your profile.")}</h1>
        <p>{onboarding ? (uk ? "Вкажіть власні дані, щоб розрахунки працювали для вас." : "Add your own details so calculations are personalized to you.") : (uk ? "Збережіть основні персональні дані та мову інтерфейсу." : "Keep your basic personal details and interface language.")}</p>
      </section>

      {!onboarding && (
        <ProfileTabs
          items={tabs.map((item) => ({ key: item.key, label: item.label[uk ? 0 : 1] }))}
          active={tab}
          onSelect={(key) => setTab(key as ProfileTab)}
          label={uk ? "Розділи налаштувань" : "Settings sections"}
          moreLabel={uk ? { before: "Попередні розділи", after: "Інші розділи" } : { before: "Previous sections", after: "More sections" }}
        />
      )}

      {!onboarding && tab === "account" && accountEmail && (
        <section className={styles.securityCard} aria-labelledby="account-security-title">
          <div className={styles.securityIntro}>
            <div>
              <p className={styles.eyebrow}>{uk ? "Обліковий запис" : "Account"}</p>
              <h2 id="account-security-title">{uk ? "Акаунт і безпека" : "Account and security"}</h2>
            </div>
            <p>{uk ? "Керуйте входом і захистом акаунта." : "Manage how you sign in and protect your account."}</p>
          </div>
          <dl className={styles.securityDetails}>
            <div>
              <dt>{uk ? "Email" : "Email address"}</dt>
              <dd>{accountEmail}</dd>
            </div>
            <div>
              <dt>{uk ? "Статус email" : "Email status"}</dt>
              <dd><span className={styles.verifiedMark} aria-hidden="true">✓</span>{uk ? "Підтверджено" : "Verified"}</dd>
            </div>
          </dl>
          <div className={styles.securityActions}>
            <Link className={styles.changePasswordAction} href="/settings/security">
              {uk ? "Змінити пароль" : "Change password"}
              <span>{uk ? "Підтвердіть зміну кодом з email" : "Confirm the change with an email code"}</span>
            </Link>
            <button className={styles.signOutAction} type="button" disabled={signingOut} onClick={() => void signOut()}>
              {signingOut ? (uk ? "Завершення сеансу…" : "Signing out…") : (uk ? "Вийти з акаунта" : "Sign out")}
              <span>{uk ? "Завершити цей сеанс на пристрої" : "End this session on this device"}</span>
            </button>
          </div>
          {signOutError && <p className={styles.error} role="alert">{signOutError}</p>}
        </section>
      )}

      {(onboarding || tab === "profile") && (
        <section className={styles.card} aria-labelledby="profile-form-title">
          <div className={styles.cardHeading}>
            <div>
              <p className={styles.eyebrow}>{uk ? "Персональні дані" : "Personal inputs"}</p>
              <h2 id="profile-form-title">{uk ? "Профіль" : "Profile"}</h2>
            </div>
            <p>{uk ? "Обов’язкові поля позначені *" : "Required fields are marked with *"}</p>
          </div>

          {loading ? (
            <div className={styles.loading}>{uk ? "Завантаження профілю…" : "Loading profile…"}</div>
          ) : (
            <form onSubmit={handleSubmit} noValidate>
              <div className={styles.formGrid}>
                <label className={styles.field}>
                  <span>{uk ? "Мова інтерфейсу *" : "Interface language *"}</span>
                  <select value={values.locale} onChange={(event) => updateField("locale", event.target.value)}>
                    <option value="uk">Українська</option>
                    <option value="en">English</option>
                  </select>
                </label>
                <label className={styles.field}>
                  <span>{uk ? "Стать *" : "Sex *"}</span>
                  <select
                    value={values.sex}
                    onChange={(event) => updateField("sex", event.target.value)}
                    aria-invalid={Boolean(fieldErrors.sex)}
                  >
                    <option value="">{uk ? "Оберіть" : "Select"}</option>
                    <option value="male">{uk ? "Чоловіча" : "Male"}</option>
                    <option value="female">{uk ? "Жіноча" : "Female"}</option>
                  </select>
                  {fieldErrors.sex && <small role="alert">{fieldErrors.sex}</small>}
                </label>

                <label className={styles.field}>
                  <span>{uk ? "Дата народження *" : "Date of birth *"}</span>
                  <input
                    type="date"
                    value={values.dateOfBirth}
                    onChange={(event) => updateField("dateOfBirth", event.target.value)}
                    aria-invalid={Boolean(fieldErrors.dateOfBirth)}
                  />
                  {fieldErrors.dateOfBirth && <small role="alert">{fieldErrors.dateOfBirth}</small>}
                </label>

                <label className={styles.field}>
                  <span>{uk ? "Зріст *" : "Height *"}</span>
                  <div className={styles.unitInput}>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={values.heightCm}
                      onChange={(event) => updateField("heightCm", event.target.value)}
                      placeholder="180"
                      aria-invalid={Boolean(fieldErrors.heightCm)}
                    />
                    <span>cm</span>
                  </div>
                  {fieldErrors.heightCm && <small role="alert">{fieldErrors.heightCm}</small>}
                </label>

                <label className={styles.field}>
                  <span>{uk ? "Довжина кроку" : "Step length"}</span>
                  <div className={styles.unitInput}>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={values.stepLengthCm}
                      onChange={(event) => updateField("stepLengthCm", event.target.value)}
                      placeholder="80"
                      aria-invalid={Boolean(fieldErrors.stepLengthCm)}
                    />
                    <span>cm</span>
                  </div>
                  {fieldErrors.stepLengthCm && <small role="alert">{fieldErrors.stepLengthCm}</small>}
                </label>

                <label className={styles.field}>
                  <span>{uk ? "Тренування" : "Training"}</span>
                  <span className={styles.checkboxRow}>
                    <input
                      type="checkbox"
                      checked={values.autoAdvanceExercises === "true"}
                      onChange={(event) => updateField("autoAdvanceExercises", String(event.target.checked))}
                    />
                    <span>{uk ? "Автоматично переходити до наступної вправи" : "Automatically go to the next exercise"}</span>
                  </span>
                </label>
              </div>

              <div className={styles.actions}>
                <button type="submit" disabled={saving}>{saving ? (uk ? "Збереження…" : "Saving…") : (uk ? "Зберегти" : "Save")}</button>
                {saved && <p className={styles.success} role="status">{uk ? "Профіль збережено." : "Profile saved."}</p>}
                {error && <p className={styles.error} role="alert">{error}</p>}
              </div>
            </form>
          )}
        </section>
      )}
      {!onboarding && tab === "sync" && !loading && profileReady && (
        <section className={`${styles.card} ${styles.preferencesCard}`} aria-labelledby="health-sync-preferences-title">
          <div className={styles.cardHeading}>
            <div>
              <p className={styles.eyebrow}>HealthSync</p>
              <h2 id="health-sync-preferences-title">{uk ? "Збережені вподобання" : "Saved preferences"}</h2>
            </div>
            <p>{uk ? "Телефон дає кроки, сон, пульс, годинник і степер. Вагу, харчування й тренування можна вести вручну." : "The phone provides steps, sleep, heart rate, watch and stepper. Weight, nutrition and training can be kept by hand."}</p>
          </div>
          <p className={styles.preferencesNote}>
            {uk
              ? "Вимкнене поле більше не приходить із синхронізації, не показується в Історії й на Огляді та не використовується моделлю. Уже збережені дані не видаляються: після ввімкнення вони повертаються."
              : "A switched-off field is no longer imported, shown in History or the Overview, and is not used by the model. Saved data is kept and comes back when you switch it on again."}
          </p>
          {(() => {
            const availability = resolveFeatureAvailability(healthSyncPreferences);
            const hiddenTabs = [
              !availability.tabs.calorieDiary && (uk ? "Харчування" : "Nutrition"),
              !availability.tabs.training && (uk ? "Тренування" : "Training"),
              !availability.tabs.bodyMap && (uk ? "Карта тіла" : "Body map"),
              !availability.tabs.forecast && (uk ? "Прогноз" : "Forecast"),
              !availability.tabs.goal && (uk ? "Ціль" : "Goal"),
            ].filter((name): name is string => typeof name === "string");
            return (
              <p className={styles.preferencesNote} data-testid="feature-consequences">
                {hiddenTabs.length === 0
                  ? (uk ? "Усі вкладки видимі." : "All tabs are visible.")
                  : `${uk ? "Приховані вкладки" : "Hidden tabs"}: ${hiddenTabs.join(", ")}.`}
              </p>
            );
          })()}
          {[
            { titles: ["Джерело", "Source"] as const, keys: ["healthSyncEnabled"] as HealthSyncPreferenceKey[] },
            { titles: ["Модулі", "Modules"] as const, keys: ["weightTracking", "stepsTracking", "nutritionTracking", "trainingTracking"] as HealthSyncPreferenceKey[] },
            { titles: ["Дані з синхронізації", "Synced data"] as const, keys: ["heartRate", "restingHeartRate", "sleepDuration", "sleepPhases", "walkingDistance", "watchForStrengthTraining", "stepperSync"] as HealthSyncPreferenceKey[] },
          ].map((group) => (
            <fieldset className={styles.preferenceGroup} key={group.titles[0]}>
              <legend className={styles.preferenceGroupTitle}>{group.titles[uk ? 0 : 1]}</legend>
              <div className={styles.preferencesGrid}>
              {group.keys.map((key) => {
                const label = healthSyncPreferenceLabels[key];
                const hint = healthSyncPreferenceHints[key];
                const prerequisites = SWITCH_PREREQUISITES[key];
                const blockedBy = prerequisites.filter((required) => !healthSyncPreferences[required]);
                return (
                  <label className={styles.preferenceRow} key={key}>
                    <span>
                      {label[uk ? 0 : 1]}
                      <small className={styles.preferenceHint}>{hint[uk ? 0 : 1]}</small>
                      {prerequisites.length > 0 && (
                        <small className={styles.preferenceHint}>
                          {uk ? "Потрібно: " : "Needs: "}
                          {prerequisites.map((required) => healthSyncPreferenceLabels[required][uk ? 0 : 1]).join(uk ? ", " : ", ")}
                          {blockedBy.length > 0 && (uk ? ". Зараз вимкнено." : ". Currently off.")}
                        </small>
                      )}
                    </span>
                    <input
                      type="checkbox"
                      role="switch"
                      checked={healthSyncPreferences[key]}
                      disabled={savingPreference !== null || blockedBy.length > 0}
                      onChange={(event) => void updateHealthSyncPreference(key, event.currentTarget.checked)}
                      aria-label={label[uk ? 0 : 1]}
                    />
                  </label>
                );
              })}
              </div>
            </fieldset>
          ))}
          <div className={styles.preferenceStatus} aria-live="polite">
            {savingPreference && <p role="status">{uk ? "Збереження вподобання…" : "Saving preference…"}</p>}
            {preferenceSaved && !savingPreference && <p className={styles.success} role="status">{uk ? "Вподобання збережено." : "Preference saved."}</p>}
            {preferenceError && <p className={styles.error} role="alert">{preferenceError}</p>}
          </div>
        </section>
      )}
      {!onboarding && tab === "inbody" && !loading && profileReady && <ProfileBodyCompositionReference locale={locale} />}
      {!onboarding && tab === "nutrition" && !loading && profileReady && <ProfileNutritionGoals locale={locale} />}
      {!onboarding && tab === "nutrition" && !loading && profileReady && <ProfileCalorieSource locale={locale} />}
      {!onboarding && tab === "nutrition" && !loading && profileReady && <ProfileFibre locale={locale} />}
      {!onboarding && tab === "nutrition" && <AgentKeysPanel uk={uk} />}
      {!onboarding && tab === "sync" && <ProfileApiKeys />}
    </main>
  );
}
