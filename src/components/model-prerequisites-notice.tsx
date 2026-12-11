import { describeMissingForFirstModel } from "@/modules/model-episodes/model-prerequisites-copy";

export type ModelPrerequisitesView = { missingProfileFields: string[]; weighInCount: number };

/**
 * What a first model still needs: the missing profile fields and weigh-ins,
 * the next step, and that no history is required. Rendered by every page that
 * can end up without a model, with that page's own CSS classes.
 */
export function ModelPrerequisitesNotice({ prerequisites, uk, classNames = {} }: {
  prerequisites: ModelPrerequisitesView;
  uk: boolean;
  classNames?: { root?: string; list?: string; text?: string };
}) {
  const needs = describeMissingForFirstModel(prerequisites, uk);
  return <div className={classNames.root} data-kind="model-prerequisites">
    <ul className={classNames.list}>{needs.problems.map((problem) => <li key={problem}>{problem}</li>)}</ul>
    <p className={classNames.text}>{needs.fixes.join(" ")}</p>
    <p className={classNames.text}>{needs.note}</p>
  </div>;
}

/** True when the lookup found something the person can fix: a profile field or the first weigh-in. */
export function hasMissingModelPrerequisites(value: ModelPrerequisitesView | null | undefined): value is ModelPrerequisitesView {
  return Boolean(value) && (value!.missingProfileFields.length > 0 || value!.weighInCount === 0);
}
