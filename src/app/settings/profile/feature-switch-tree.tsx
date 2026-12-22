"use client";

import { useId } from "react";
import { HelpTip } from "@/components/help-tip";
import { SWITCH_PREREQUISITES, type FeatureAvailability } from "@/modules/profile/feature-availability";
import type { HealthSyncPreferenceKey, HealthSyncPreferences } from "@/modules/profile/profile.preferences";
import { FeatureIcon, type FeatureIconName } from "./feature-icons";
import styles from "./feature-switch-tree.module.css";

type Text = readonly [string, string];
type Chip = { label: Text; isOn: (availability: FeatureAvailability) => boolean };
type SwitchNode = {
  key: HealthSyncPreferenceKey;
  icon?: FeatureIconName;
  label: Text;
  hint: Text;
  chips?: readonly Chip[];
  children?: readonly SwitchNode[];
};

const MODULES: readonly SwitchNode[] = [
  {
    key: "weightTracking",
    icon: "scale",
    label: ["Вага", "Weight"],
    hint: [
      "Вимкнено: вкладки «Прогноз», «Ціль» і «Діагностика» приховані. Введені ваги лишаються в Історії. Без синхронізації зважуйтеся хоча б раз на 2 тижні: інакше прогноз не рахується, а вправи з вагою тіла не завершаться.",
      "Off: the Forecast, Goal and Diagnostics tabs are hidden. Weights you entered stay in History. Without sync, weigh yourself at least every 2 weeks: otherwise the forecast is not calculated and bodyweight exercises cannot be finished.",
    ],
    chips: [
      { label: ["Прогноз", "Forecast"], isOn: (a) => a.tabs.forecast },
      { label: ["Ціль", "Goal"], isOn: (a) => a.tabs.goal },
      { label: ["Діагностика", "Diagnostics"], isOn: (a) => a.tabs.diagnostics },
    ],
    children: [
      {
        key: "bodyFatTracking",
        label: ["% жиру", "Body fat"],
        hint: [
          "Вимкнено: відсоток жиру прихований на Огляді та в Історії (показник, поле запису, графік). Введені значення й InBody лишаються.",
          "Off: body fat is hidden on the Overview and in History (reading, entry field, chart). Entered values and InBody reports are kept.",
        ],
      },
    ],
  },
  {
    key: "stepsTracking",
    icon: "walk",
    label: ["Кроки", "Steps"],
    hint: [
      "Вимкнено: кроки, швидкість ходьби й відстань приховані на Огляді та в Історії. Дані не видаляються.",
      "Off: steps, walking speed and distance are hidden on the Overview and in History. Data is kept.",
    ],
    children: [
      {
        key: "walkingSpeedSync",
        label: ["Швидкість ходьби", "Walking speed"],
        hint: [
          "Вимкнено: швидкість із телефона не приймається й не показується, а модель бере власне значення за замовчуванням або медіану останніх днів.",
          "Off: the phone speed is not accepted or shown, and the model uses its own default or the recent median.",
        ],
      },
      {
        key: "walkingDistance",
        label: ["Відстань", "Walking distance"],
        hint: [
          "Вимкнено: відстань із телефона ігнорується, її рахуємо за кроками й довжиною кроку.",
          "Off: the phone distance is ignored and we estimate it from steps and step length.",
        ],
      },
    ],
  },
  {
    key: "sleepDuration",
    icon: "moon",
    label: ["Сон", "Sleep duration"],
    hint: [
      "Вимкнено: сон не імпортується, не показується і не впливає на модель.",
      "Off: sleep is not imported, not shown and not used by the model.",
    ],
    children: [
      {
        key: "sleepPhases",
        label: ["Фази сну", "Sleep phases"],
        hint: ["Вимкнено: показуємо лише тривалість сну.", "Off: only the sleep duration is shown."],
      },
    ],
  },
  {
    key: "heartRate",
    icon: "heart",
    label: ["Пульс", "Heart rate"],
    hint: [
      "Вимкнено: пульс за день і під час тренувань не імпортується й не показується; модель рахує енергію тренувань без пульсу, трохи менш точно.",
      "Off: daily and workout heart rate is not imported or shown; the model estimates workout energy without it, a little less precisely.",
    ],
    children: [
      {
        key: "restingHeartRate",
        label: ["Пульс спокою", "Resting heart rate"],
        hint: [
          "Вимкнено: не імпортується, не показується і не впливає на модель.",
          "Off: not imported, not shown and not used by the model.",
        ],
      },
    ],
  },
  {
    key: "nutritionTracking",
    icon: "food",
    label: ["Харчування", "Nutrition"],
    hint: [
      "Вимкнено: вкладка «Харчування» прихована. Записи щоденника лишаються.",
      "Off: the Nutrition tab is hidden. Diary entries are kept.",
    ],
    chips: [
      { label: ["Щоденник", "Diary"], isOn: (a) => a.tabs.calorieDiary },
      { label: ["Цілі", "Goals"], isOn: (a) => a.nutrition },
    ],
  },
  {
    key: "trainingTracking",
    icon: "barbell",
    label: ["Тренування", "Training"],
    hint: [
      "Вимкнено: вкладки «Тренування» і «Карта тіла» приховані, годинник і степер не синхронізуються. Записи лишаються.",
      "Off: the Training and Body Map tabs are hidden, and the watch and stepper are not synced. Entries are kept.",
    ],
    chips: [
      { label: ["Тренування", "Training"], isOn: (a) => a.tabs.training },
      { label: ["Карта тіла", "Body map"], isOn: (a) => a.tabs.bodyMap },
    ],
    children: [
      {
        key: "watchForStrengthTraining",
        label: ["Силові з годинника", "Strength training from watch"],
        hint: [
          "Вимкнено: без зіставлення з годинником, без пульсу тренування й історії Garmin.",
          "Off: no watch matching, no workout heart rate and no Garmin history.",
        ],
      },
      {
        key: "stepperSync",
        label: ["Степер", "Stepper from sync"],
        hint: [
          "Вимкнено: степер не синхронізується, його можна лише додати вручну.",
          "Off: the stepper is not synced and can only be added by hand.",
        ],
      },
    ],
  },
  {
    key: "workTracking",
    icon: "work",
    label: ["Робота", "Work"],
    hint: [
      "Ручний облік робочих проміжків — не залежить від синхронізації з телефоном чи кроків. Якщо кроків або відстані немає, витрата енергії оцінюється за категорією роботи. Вимкнено: блок роботи прихований на Огляді та в Історії, збережені записи лишаються.",
      "Manual log of work intervals, independent of phone sync or steps. Without steps or distance, work energy is estimated from the work category alone. Off: work is hidden on Overview and in History, and saved intervals are kept.",
    ],
  },
];

const SYNC_HINT: Text = [
  "Вимкнено: телефон більше не дає кроки, сон, пульс, годинник і степер. Вага, харчування, тренування й робота лишаються ручними. Збережені дані не видаляються.",
  "Off: the phone no longer provides steps, sleep, heart rate, watch or stepper. Weight, nutrition, training and work stay manual. Saved data is kept.",
];

const SYNC_LABEL: Text = ["Синхронізація з телефоном", "Phone sync"];

/** The icon that stands for the switch a locked row is waiting for. */
const BLOCKER_ICON: Partial<Record<HealthSyncPreferenceKey, FeatureIconName>> = {
  healthSyncEnabled: "phone",
  stepsTracking: "walk",
  trainingTracking: "barbell",
  heartRate: "heart",
  sleepDuration: "moon",
};

const NODE_LABELS = new Map<HealthSyncPreferenceKey, Text>([
  ["healthSyncEnabled", SYNC_LABEL],
  ...MODULES.flatMap((module) => [module, ...(module.children ?? [])].map((node) => [node.key, node.label] as const)),
]);

type TreeProps = {
  uk: boolean;
  preferences: HealthSyncPreferences;
  availability: FeatureAvailability;
  disabled: boolean;
  onChange: (key: HealthSyncPreferenceKey, value: boolean) => void;
};

/**
 * The preference switches as a dependency tree: the phone sync on top, one card per
 * module, dependent switches nested under their module. A row that cannot work shows a
 * lock with the icon of what it waits for, and a tab that will disappear is struck out,
 * so the consequences read at a glance instead of in sentences.
 */
export function FeatureSwitchTree({ uk, preferences, availability, disabled, onChange }: TreeProps) {
  const idPrefix = useId();
  const language = uk ? 0 : 1;

  function renderRow(node: Pick<SwitchNode, "key" | "icon" | "label" | "hint">, options: { master?: boolean }) {
    const prerequisites = SWITCH_PREREQUISITES[node.key] as readonly HealthSyncPreferenceKey[];
    const blocker = prerequisites.find((required) => !preferences[required]);
    const locked = blocker !== undefined;
    const checked = preferences[node.key];
    const fromPhone = prerequisites.includes("healthSyncEnabled");
    const inputId = `${idPrefix}-${node.key}`;
    const label = node.label[language];
    const lockLabel = blocker === undefined
      ? ""
      : `${uk ? "Потрібно" : "Needs"}: ${NODE_LABELS.get(blocker)?.[language] ?? blocker}`;
    return (
      <div className={`${styles.row} ${checked ? "" : styles.rowOff}`}>
        {node.icon && <span className={styles.icon}><FeatureIcon name={node.icon} /></span>}
        <label className={`${styles.name} ${options.master ? styles.masterName : ""}`} htmlFor={inputId}>{label}</label>
        {fromPhone && !locked && (
          <span className={styles.phone} role="img" aria-label={uk ? "Дані з телефона" : "Data from the phone"}>
            <FeatureIcon name="phone" size={16} />
          </span>
        )}
        <HelpTip label={`${label}: ${uk ? "пояснення" : "explanation"}`}>{node.hint[language]}</HelpTip>
        {locked && blocker !== undefined && (
          <span className={styles.lock} role="img" aria-label={lockLabel} title={lockLabel}>
            <FeatureIcon name="lock" size={14} />
            {BLOCKER_ICON[blocker] && <FeatureIcon name={BLOCKER_ICON[blocker]} size={14} />}
          </span>
        )}
        <input
          id={inputId}
          className={styles.switch}
          type="checkbox"
          role="switch"
          checked={checked}
          disabled={disabled || locked}
          onChange={(event) => onChange(node.key, event.currentTarget.checked)}
        />
      </div>
    );
  }

  return (
    <>
      <div className={styles.tree} data-testid="feature-tree">
        <div className={`${styles.module} ${styles.master} ${preferences.healthSyncEnabled ? "" : styles.masterOff}`}>
          {renderRow({ key: "healthSyncEnabled", icon: "phone", label: SYNC_LABEL, hint: SYNC_HINT }, { master: true })}
        </div>
        {MODULES.map((module) => (
          <section className={styles.module} key={module.key} aria-label={module.label[language]}>
            {renderRow(module, {})}
            {module.chips && (
              <ul className={styles.chips} aria-label={uk ? "Що від цього залежить" : "What depends on it"}>
                {module.chips.map((chip) => {
                  const on = chip.isOn(availability);
                  return (
                    <li className={`${styles.chip} ${on ? "" : styles.chipOff}`} key={chip.label[0]}>
                      {chip.label[language]}
                      {!on && <span className={styles.srOnly}>{uk ? " (зникне)" : " (hidden)"}</span>}
                    </li>
                  );
                })}
              </ul>
            )}
            {module.children && (
              <ul className={styles.kids}>
                {module.children.map((child) => (
                  <li key={child.key}>{renderRow(child, {})}</li>
                ))}
              </ul>
            )}
          </section>
        ))}
      </div>
      <p className={styles.legend} data-testid="feature-legend">
        <span className={styles.legendItem}><span className={styles.phone}><FeatureIcon name="phone" size={14} /></span>{uk ? "дані з телефона" : "data from the phone"}</span>
        <span className={styles.legendItem}><FeatureIcon name="lock" size={14} />{uk ? "вимкнено вище" : "switched off above"}</span>
        <span className={styles.legendItem}><span className={`${styles.chip} ${styles.chipOff}`}>{uk ? "Вкладка" : "Tab"}</span>{uk ? "зникне" : "will be hidden"}</span>
      </p>
    </>
  );
}
