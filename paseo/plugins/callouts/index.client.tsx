import type { PluginClientContext } from "@getpaseo/plugin/client";
import { CALLOUT_MESSAGE_KIND, CalloutMessage, calloutMessageSchema } from "./client/callout-message";
import { hasCallout } from "./client/parse";

/**
 * Claims an assistant reply only when it contains a callout; any other reply stays with Paseo's
 * built-in rendering. A reply that another plugin also wants to transform is likely drawn by only
 * one of them, so avoid pairing this with other assistant-reply renderers.
 */
export default function contribute(client: PluginClientContext) {
  const removeTransformer = client.addTimelineTransformer({
    id: "callouts",
    query: { itemType: "assistant_message" },
    transform({ item }) {
      if (!hasCallout(item.text)) return undefined;
      return {
        items: [{ type: "plugin", kind: CALLOUT_MESSAGE_KIND, version: 1, data: { text: item.text } }],
      };
    },
  });
  const removeRenderer = client.addTimelineRenderer({
    kind: CALLOUT_MESSAGE_KIND,
    version: 1,
    schema: calloutMessageSchema,
    Component: CalloutMessage,
  });
  return () => {
    removeTransformer();
    removeRenderer();
  };
}
