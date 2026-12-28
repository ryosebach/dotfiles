import { defineRpc, defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const modelName = z.string().max(128).regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/);
export const pictureSettings = defineSettings({
  id: "pictures", scope: "host", version: 1,
  schema: z.object({ shareText: z.boolean().default(true), model: modelName.nullable().default("gpt-6-luna") }),
});

export const pictureModels = defineRpc({
  name: "models",
  input: z.object({}),
  output: z.array(modelName),
});

export const readingInfo = z.object({ model: modelName.nullable(), elapsedMs: z.number().int().nonnegative() });
export type ReadingInfo = z.infer<typeof readingInfo>;
