/**
 * The models a pre-review runs on, from Paseo's list of Claude's models: so a new model shows up as
 * Paseo learns of it, with no change to the plugin, and a model Paseo calls legacy drops out.
 *
 * - Only Claude's own models, as `claude-<family>-<version>`, such as `claude-opus-5-6`. Variants
 *   in brackets, such as a 1M context, and the model of the user's settings (`opus`) are left out.
 * - Fable is left out for now, by the user's word (2026-12-22); taking it out of KEPT_OUT offers it.
 * - Opus comes first, as the default; then Sonnet and Haiku; then any family Paseo adds later.
 * - Each model takes the thinking options Paseo lists for it, as far as the plugin offers them.
 *
 * This module only reads `../shared/contracts`, so the daemon and the screen share it.
 */
import { PREREVIEW_EFFORTS, type PrereviewEffort, type PrereviewModel } from "./contracts";

/** A model as Paseo lists it for a provider, as far as a pre-review reads it. */
export type ListedModel = {
  id: string;
  label?: string;
  legacy?: boolean;
  thinkingOptions?: readonly { id: string }[] | null;
};

const MODEL_ID = /^claude-([a-z]+)-(\d+(?:-\d+)*)$/;
const FAMILY_ORDER = ["opus", "sonnet", "haiku"];
const KEPT_OUT = new Set(["fable"]);
const EFFORT_IDS: ReadonlySet<string> = new Set(PREREVIEW_EFFORTS.map((effort) => effort.id));

/**
 * What a pre-review runs on when Paseo's list cannot be read: the newest models of 2026-12-22, with
 * the thinking options Paseo listed for them then.
 */
export const FALLBACK_PREREVIEW_MODELS: readonly PrereviewModel[] = [
  { provider: "claude/claude-opus-5-6", label: "Opus 5.6", efforts: ["low", "medium", "high", "xhigh", "max"] },
  { provider: "claude/claude-sonnet-5-6", label: "Sonnet 5.6", efforts: ["low", "medium", "high", "xhigh", "max"] },
  { provider: "claude/claude-haiku-5-5", label: "Haiku 5.5", efforts: ["off", "low", "medium", "high", "xhigh", "max"] },
];

const capitalized = (word: string) => word.slice(0, 1).toUpperCase() + word.slice(1);

/** A model's name from its id, as Paseo writes one: `claude/claude-opus-5-6` is Opus 5.6. */
export function modelLabel(provider: string | null | undefined): string {
  if (!provider) return "";
  const match = MODEL_ID.exec(provider.replace(/^claude\//, ""));
  return match ? `${capitalized(match[1])} ${match[2].replace(/-/g, ".")}` : provider;
}

/** The models a pre-review can run on, from what Paseo lists for Claude, the default first. */
export function pickPrereviewModels(listed: readonly ListedModel[]): PrereviewModel[] {
  const rank = (family: string) => {
    const at = FAMILY_ORDER.indexOf(family);
    return at < 0 ? FAMILY_ORDER.length : at;
  };
  return listed
    .flatMap((model, index) => {
      const match = MODEL_ID.exec(model.id);
      if (!match || model.legacy === true || KEPT_OUT.has(match[1])) return [];
      const provider = `claude/${model.id}`;
      const efforts = (model.thinkingOptions ?? []).map((option) => option.id).filter((id): id is PrereviewEffort => EFFORT_IDS.has(id));
      return [{ family: match[1], index, model: { provider, label: model.label?.trim() || modelLabel(provider), efforts } }];
    })
    .sort((a, b) => rank(a.family) - rank(b.family) || a.index - b.index)
    .map((entry) => entry.model);
}

/** The families among `models`, in order, each with the model to use for it: the first Paseo lists. */
export function modelFamilies(models: readonly PrereviewModel[]): { family: string; label: string; model: PrereviewModel }[] {
  const families = new Map<string, PrereviewModel>();
  for (const model of models) {
    const family = MODEL_ID.exec(model.provider.replace(/^claude\//, ""))?.[1];
    if (family && !families.has(family)) families.set(family, model);
  }
  return [...families].map(([family, model]) => ({ family, label: capitalized(family), model }));
}

/** The model of `provider` among `models`, if it is one. */
export const modelOf = (models: readonly PrereviewModel[], provider: string | null | undefined): PrereviewModel | undefined =>
  models.find((model) => model.provider === provider);

/** Whether an agent can start on the model with the effort. No effort, the provider's default, always can. */
export function effortFits(model: PrereviewModel | undefined, effort: string | null | undefined): boolean {
  return !effort || (model?.efforts.some((id) => id === effort) ?? false);
}
