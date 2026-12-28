import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { frame } from "./context";

const base = z.object({ agentId: z.string().uuid(), session: z.string().uuid() });
export const call = defineRpc({
  name: "call",
  input: z.discriminatedUnion("action", [
    base.extend({ action: z.literal("start"), offer: z.string().min(1).max(40000) }),
    base.extend({ action: z.literal("update"), value: frame.nullable() }),
    base.extend({ action: z.literal("check") }),
    base.extend({ action: z.literal("stop") }),
  ]),
  output: z.object({ answer: z.string().optional() }),
});
