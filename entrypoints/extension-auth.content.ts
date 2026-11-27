import { browser } from "wxt/browser";
import { defineContentScript } from "wxt/utils/define-content-script";
import { SITE_ORIGIN } from "@/lib/config";
import type { AuthCallbackResponse } from "@/lib/auth/types";

const EXT_TOKENS_MESSAGE = "INSTARCHIVER_EXT_AUTH_TOKENS";
const EXT_ACK_MESSAGE = "INSTARCHIVER_EXT_AUTH_ACK";

export default defineContentScript({
  // Overridden per mode in wxt.config.ts (entrypoints:resolved).
  matches: ["https://instarchiver.net/extensions/chrome/auth"],
  runAt: "document_start",
  main() {
    window.addEventListener("message", async (event: MessageEvent) => {
      if (event.source !== window || event.origin !== SITE_ORIGIN) return;

      const data = event.data as
        | { type?: unknown; state?: unknown; tokens?: unknown }
        | undefined;
      if (data?.type !== EXT_TOKENS_MESSAGE) return;

      let response: AuthCallbackResponse;
      try {
        response = (await browser.runtime.sendMessage({
          type: "AUTH_CALLBACK",
          state: data.state,
          tokens: data.tokens,
        })) as AuthCallbackResponse;
      } catch {
        response = {
          ok: false,
          error: "Extension was reloaded. Please reopen sign-in from the extension.",
        };
      }

      window.postMessage(
        {
          type: EXT_ACK_MESSAGE,
          state: data.state,
          ...response,
        },
        window.location.origin
      );
    });
  },
});
