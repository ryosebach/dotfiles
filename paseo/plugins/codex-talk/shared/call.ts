import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { readingInfo } from "./models";
import { reviewPart } from "./review";
import { frame } from "./context";

export const jpeg = z.string().max(900000).regex(/^\/9j\/[A-Za-z0-9+/]+={0,2}$/);
const base = z.object({ agentId: z.union([z.string().uuid(), z.literal("pr-review")]), session: z.string().uuid() });
export const call = defineRpc({
  name: "call",
  input: z.discriminatedUnion("action", [
    base.extend({ action: z.literal("start"), offer: z.string().min(1).max(40000) }),
    base.extend({ action: z.literal("review"), value: reviewPart }),
    base.extend({ action: z.literal("update"), value: frame.nullable() }),
    base.extend({ action: z.literal("capture"), token: z.string().uuid() }),
    base.extend({ action: z.literal("picture"), data: jpeg, override: z.literal("astra").optional() }),
    base.extend({ action: z.literal("cancelPicture") }),
    base.extend({ action: z.literal("chats"), query: z.string().max(100) }),
    base.extend({ action: z.literal("feedback"), target: z.string().uuid(), body: z.string().trim().min(1).max(4000) }),
    base.extend({ action: z.literal("check") }),
    base.extend({ action: z.literal("stop") }),
  ]),
  output: z.object({ chats: z.array(z.object({ id: z.string().uuid(), title: z.string() })).optional(), shareText: z.boolean().optional(), reading: readingInfo.optional(), image: jpeg.optional(), description: z.string().max(1800).optional(), answer: z.string().optional() }),
});
