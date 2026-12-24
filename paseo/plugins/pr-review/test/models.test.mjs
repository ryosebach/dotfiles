// The models a pre-review runs on (shared/models.ts and server/prereview.ts): Paseo's Claude models
// of the day, without legacy ones, variants, the settings' model and Fable, Opus first; the plugin's
// own list when Paseo cannot say; and a start on any other model refused before anything is made.
import assert from "node:assert/strict";
import { test } from "node:test";
import { prereviewModels, startPrereview } from "../server/prereview.ts";
import { FALLBACK_PREREVIEW_MODELS, effortFits, modelFamilies, modelLabel, modelOf, pickPrereviewModels } from "../shared/models.ts";
import { LISTED_MODELS, fakeProviders } from "./helpers/paseo.mjs";

const ALL = ["low", "medium", "high", "xhigh", "max"];

test("Paseo's newest Claude models are offered, Opus first, each with the thinking options it lists", () => {
  assert.deepEqual(pickPrereviewModels(LISTED_MODELS), [
    { provider: "claude/claude-opus-5-6", label: "Opus 5.6", efforts: ALL },
    { provider: "claude/claude-sonnet-5-6", label: "Sonnet 5.6", efforts: ALL },
    { provider: "claude/claude-haiku-5-5", label: "Haiku 5.5", efforts: ["off", ...ALL] },
  ]);
});

test("a family Paseo adds comes after Haiku, two of a family keep Paseo's order, and only known options count", () => {
  const listed = [
    { id: "claude-poem-1", label: "Poem 1", thinkingOptions: [{ id: "low" }, { id: "ultracode" }] },
    { id: "claude-haiku-6", thinkingOptions: null },
    { id: "claude-opus-6", label: "Opus 6" },
    // A variant, as a 1M context, even one Paseo does not call legacy, and the settings' model.
    { id: "claude-opus-6[1m]", label: "Opus 6 1M" },
    { id: "opus", label: "opus" },
    { id: "claude-opus-5-6", label: "Opus 5.6", thinkingOptions: [{ id: "max" }] },
  ];
  assert.deepEqual(pickPrereviewModels(listed), [
    { provider: "claude/claude-opus-6", label: "Opus 6", efforts: [] },
    { provider: "claude/claude-opus-5-6", label: "Opus 5.6", efforts: ["max"] },
    { provider: "claude/claude-haiku-6", label: "Haiku 6", efforts: [] },
    { provider: "claude/claude-poem-1", label: "Poem 1", efforts: ["low"] },
  ]);
  assert.deepEqual(pickPrereviewModels([]), []);
});

test("each family goes by the first of its models Paseo lists, in the order the models are offered", () => {
  const offered = pickPrereviewModels([{ id: "claude-haiku-5-5" }, { id: "claude-opus-6" }, { id: "claude-opus-5-6" }]);
  assert.deepEqual(
    modelFamilies(offered).map(({ family, label, model }) => [family, label, model.provider]),
    [
      ["opus", "Opus", "claude/claude-opus-6"],
      ["haiku", "Haiku", "claude/claude-haiku-5-5"],
    ],
  );
  assert.deepEqual(modelFamilies([]), []);
});

test("a model's name comes from its id when Paseo no longer lists it, and an effort fits only a model that takes it", () => {
  assert.equal(modelLabel("claude/claude-opus-5-5"), "Opus 5.5");
  assert.equal(modelLabel("claude/claude-haiku-4-5"), "Haiku 4.5");
  assert.equal(modelLabel("codex/gpt-6"), "codex/gpt-6");
  assert.equal(modelLabel(null), "");
  const haiku = modelOf(FALLBACK_PREREVIEW_MODELS, "claude/claude-haiku-5-5");
  const opus = modelOf(FALLBACK_PREREVIEW_MODELS, "claude/claude-opus-5-6");
  assert.equal(effortFits(haiku, "off"), true);
  assert.equal(effortFits(opus, "off"), false);
  assert.equal(effortFits(opus, null), true);
  assert.equal(effortFits(undefined, "high"), false);
  assert.equal(effortFits(undefined, null), true);
});

test("the daemon keeps Paseo's list a while, and uses its own when Paseo cannot say", async () => {
  let asked = 0;
  const counting = { providers: { listModels: async (provider) => (asked += 1, fakeProviders().listModels(provider)) } };
  assert.deepEqual((await prereviewModels(counting)).map((model) => model.provider), ["claude/claude-opus-5-6", "claude/claude-sonnet-5-6", "claude/claude-haiku-5-5"]);
  await prereviewModels(counting);
  assert.equal(asked, 1, "read once, then kept");
  for (const paseo of [
    {},
    { providers: { listModels: async () => Promise.reject(new Error("offline")) } },
    { providers: { listModels: async () => ({ models: [], error: "not ready", fetchedAt: "" }) } },
    { providers: { listModels: async () => ({ models: LISTED_MODELS.filter((model) => model.legacy), fetchedAt: "" }) } },
  ]) {
    assert.deepEqual(await prereviewModels(paseo), FALLBACK_PREREVIEW_MODELS);
  }
});

test("a start on a model Paseo calls legacy, on Fable, or on one it does not list is refused before anything", async () => {
  const touched = [];
  const paseo = new Proxy({ providers: fakeProviders() }, {
    get(target, key) {
      if (key in target) return target[key];
      touched.push(String(key));
      throw new Error(`a refused start touched paseo.${String(key)}`);
    },
  });
  const ref = { owner: "example", repo: "app", number: 1 };
  for (const [provider, name] of [
    ["claude/claude-opus-5-5", "Opus 5.5"],
    ["claude/claude-fable-5-2", "Fable 5.2"],
    ["claude/claude-opus-9", "Opus 9"],
  ]) {
    await assert.rejects(startPrereview(paseo, ref, "a".repeat(40), provider), { message: `${name} は、今は事前レビューに使えません。モデルを選び直してください。` });
  }
  assert.deepEqual(touched, []);
});
