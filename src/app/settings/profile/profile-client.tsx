"use client";

import { FormEvent, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AppNav } from "@/components/app-nav";
import { useI18n, type Locale } from "@/i18n/i18n-provider";
import type { ProfileDto } from "@/modules/profile/profile.types";
import {
  HEALTH_SYNC_PREFERENCE_DEFAULTS,
  HEALTH_SYNC_PREFERENCE_KEYS,
  type HealthSyncPreferenceKey,
  type HealthSyncPreferences,
} from "@/modules/profile/profile.preferences";
import { ProfileApiKeys } from "./profile-api-keys";
import { ProfileBodyCompositionReference } from "./profile-body-composition-reference";
import styles from "./profile.module.css";

type ProfileField = "locale" | "sex" | "dateOfBirth" | "heightCm" | "autoAdvanceExercises";
type FormValues = Record<ProfileField, string>;
type FieldErrors = Partial<Record<ProfileField, string>>;

const emptyForm: FormValues = {
  locale: "uk",
  sex: "",
  dateOfBirth: "",
  heightCm: "",
  autoAdvanceExercises: "false",
};

const healthSyncPreferenceLabels: Record<HealthSyncPreferenceKey, readonly [string, string]> = {
  weight: ["Вага", "Weight"],
  bodyFatPercent: ["Відсоток жиру", "Body fat percentage"],
  calories: ["Калорії", "Calories"],
  protein: ["Білки", "Protein"],
  fat: ["Жири", "Fat"],
  carbs: ["Вуглеводи", "Carbohydrates"],
  steps: ["Кроки", "Steps"],
  walkingSpeed: ["Швидкість ходьби", "Walking speed"],
  walkingDistance: ["Дистанція ходьби", "Walking distance"],
  trainingMinutes: ["Тривалість тренування", "Training duration"],
  sleepDuration: ["Тривалість сну", "Sleep duration"],
  restingHeartRate: ["Пульс у спокої", "Resting heart rate"],
  watchForStrengthTraining: ["Силові тренування з годинника", "Strength training from watch"],
};

function formFromProfile(profile: ProfileDto): FormValues {
  return {
    locale: profile.locale,
    sex: profile.sex ?? "",
    dateOfBirth: profile.dateOfBirth ?? "",
    heightCm: profile.heightCm === null ? "" : String(profile.heightCm),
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
  const [referenceProfile, setReferenceProfile] = useState<{
    heightCm: number | null;
    sex: string | null;
    dateOfBirth: string | null;
  } | null>(null);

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
          setReferenceProfile(body.profile ? {
            heightCm: body.profile.heightCm,
            sex: body.profile.sex,
            dateOfBirth: body.profile.dateOfBirth,
          } : null);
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
      setReferenceProfile({
        heightCm: body.profile.heightCm,
        sex: body.profile.sex,
        dateOfBirth: body.profile.dateOfBirth,
      });
      setSaved(true);
      if (onboarding) router.replace("/dashboard");
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : uk ? "Не вдалося зберегти профіль" : "Unable to save profile");
    } finally {
      setSaving(false);
    }
  }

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

      {!onboarding && accountEmail && (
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
      {!onboarding && !loading && profileReady && (
        <section className={`${styles.card} ${styles.preferencesCard}`} aria-labelledby="health-sync-preferences-title">
          <div className={styles.cardHeading}>
            <div>
              <p className={styles.eyebrow}>HealthSync</p>
              <h2 id="health-sync-preferences-title">{uk ? "Збережені вподобання" : "Saved preferences"}</h2>
            </div>
            <p>{uk ? "Ці перемикачі поки не змінюють імпорт або відображення даних." : "These switches do not yet change data imports or display."}</p>
          </div>
          <p className={styles.preferencesNote}>
            {uk
              ? "Вподобання зберігаються у вашому профілі для майбутніх налаштувань HealthSync. Зараз вони не впливають на імпорт, Dashboard, History чи розрахунки."
              : "Preferences are saved to your profile for future HealthSync settings. They currently do not affect imports, Dashboard, History, or calculations."}
          </p>
          <div className={styles.preferencesGrid}>
            {HEALTH_SYNC_PREFERENCE_KEYS.map((key) => {
              const label = healthSyncPreferenceLabels[key];
              return (
                <label className={styles.preferenceRow} key={key}>
                  <span>{label[uk ? 0 : 1]}</span>
                  <input
                    type="checkbox"
                    role="switch"
                    checked={healthSyncPreferences[key]}
                    disabled={savingPreference !== null}
                    onChange={(event) => void updateHealthSyncPreference(key, event.currentTarget.checked)}
                    aria-label={label[uk ? 0 : 1]}
                  />
                </label>
              );
            })}
          </div>
          <div className={styles.preferenceStatus} aria-live="polite">
            {savingPreference && <p role="status">{uk ? "Збереження вподобання…" : "Saving preference…"}</p>}
            {preferenceSaved && !savingPreference && <p className={styles.success} role="status">{uk ? "Вподобання збережено." : "Preference saved."}</p>}
            {preferenceError && <p className={styles.error} role="alert">{preferenceError}</p>}
          </div>
        </section>
      )}
      {!onboarding && !loading && profileReady && <ProfileBodyCompositionReference locale={locale} profile={referenceProfile} />}
      {!onboarding && <ProfileApiKeys />}
    </main>
  );
}
